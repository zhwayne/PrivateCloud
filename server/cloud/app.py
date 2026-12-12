import errno
import json
import logging
import time
from contextlib import asynccontextmanager, contextmanager
from logging.handlers import RotatingFileHandler
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse
from starlette.exceptions import HTTPException
from starlette.staticfiles import StaticFiles

from . import auth, backup, drive, media, photos, transfers
from .database import BASE, locked_engine
from .storage import Storage, StorageError, TargetConflict

log = logging.getLogger("privatecloud")


def error(request, status, *, details=None, reason=None):
    code, message = {
        401: ("unauthorized", "身份验证失败"),
        403: ("forbidden", "禁止访问"),
        429: ("rate_limited", "请稍后重试"),
        409: ("conflict", "状态冲突"),
        410: ("expired", "上传已过期"),
        412: ("stale", "版本已变化"),
        413: ("too_large", "请求过大"),
        415: ("unsupported_media", "不支持的媒体类型"),
        416: ("invalid_range", "范围无效"),
        507: ("no_space", "空间不足"),
        404: ("not_found", "资源不存在"),
        405: ("method_not_allowed", "方法不支持"),
        422: ("invalid_request", "参数错误"),
        500: ("internal_error", "服务内部错误"),
    }.get(status, ("request_failed", "请求失败"))
    return JSONResponse(
        {
            "error": {
                "code": reason or code,
                "message": message,
                "details": details or {},
                "request_id": request.state.id,
            }
        },
        status_code=status,
    )


def bind_upload(s, row):
    # 目标由服务端创建，客户端不能把设备槽改成网盘路径。
    target = json.loads(row["target"])
    if "slot" in target:
        return backup.bind_resource(s, row, target["slot"])
    return drive.bind(s, row)


@contextmanager
def service_logs(cfg):
    # 在根身份校验和加锁之后才允许创建日志，避免掉盘时写入错误位置。
    if cfg.env != "lan":
        yield
        return
    path = cfg.root / "service.log"
    if path.is_symlink() or (
        path.exists() and (not path.is_file() or path.stat().st_nlink != 1)
    ):
        raise RuntimeError("日志路径异常")
    handler = RotatingFileHandler(path, maxBytes=2 * 1024**2, backupCount=4)
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
    log.addHandler(handler)
    propagate = log.propagate
    log.propagate = False
    try:
        yield
    finally:
        log.removeHandler(handler)
        handler.close()
        log.propagate = propagate


def create_app(cfg):
    @asynccontextmanager
    async def lifespan(app):
        with locked_engine(cfg) as engine, service_logs(cfg):
            app.state.engine = engine
            app.state.storage = Storage(cfg.root, engine, bind_upload)
            # 只有对账结束才接受请求，避免客户端从未校验的临时前缀续传。
            app.state.issues = app.state.storage.reconcile()
            if app.state.issues:
                log.warning("对账异常数 %d", len(app.state.issues))
            app.state.gate = auth.LoginGate()
            app.state.origin = cfg.origin
            app.state.previews = media.Previews(app.state.storage)
            try:
                yield
            finally:
                app.state.previews.worker.shutdown(wait=True)

    app = FastAPI(
        title="PrivateCloud",
        version="1.0.0",
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
    )

    app.include_router(auth.router)
    app.include_router(backup.router)
    app.include_router(photos.router)
    app.include_router(drive.router)
    app.include_router(transfers.router)
    app.include_router(media.router)

    @app.exception_handler(StorageError)
    async def storage_error(request, exc):
        status = {
            "not_found": 404,
            "expired": 410,
            "size": 413,
            "checksum": 422,
            "incomplete": 422,
            "invalid_request": 422,
        }.get(exc.code, 409)
        response = error(
            request,
            status,
            reason=exc.code,
            details={"offset": exc.offset} if exc.offset is not None else {},
        )
        if exc.offset is not None:
            response.headers["Upload-Offset"] = str(exc.offset)
        return response

    @app.exception_handler(TargetConflict)
    async def conflict(request, exc):
        return error(request, 409)

    @app.exception_handler(OSError)
    async def io_error(request, exc):
        log.error("id=%s errno=%s", request.state.id, exc.errno)
        return error(request, 507 if exc.errno == errno.ENOSPC else 500)

    @app.middleware("http")
    async def trace(request: Request, call_next):
        start = time.monotonic()
        request.state.id = uuid4().hex
        try:
            # JSON 在进入路由前由框架解析。先限制请求大小，二进制分块另有逐段校验。
            length = request.headers.get("content-length")
            if request.method in ("POST", "PATCH", "PUT") and length is None:
                response = error(request, 411)
            elif length is not None and (
                not length.isdecimal() or len(length) > 10 or int(length) > 4 * 1024**2
            ):
                response = error(request, 413)
            else:
                response = await call_next(request)
        except Exception as exc:  # noqa: BLE001 - HTTP 边界仅记录类型，避免泄露输入
            log.error("id=%s failure=%s", request.state.id, type(exc).__name__)
            response = error(request, 500)
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'"
        )
        response.headers["X-Request-ID"] = request.state.id
        # 只记录匹配的路由模板，原始路径、查询和凭证不得进入访问日志。
        log.info(
            "id=%s route=%s status=%d ms=%.1f",
            request.state.id,
            getattr(request.scope.get("route"), "path", "-"),
            response.status_code,
            (time.monotonic() - start) * 1000,
        )
        return response

    @app.exception_handler(HTTPException)
    @app.exception_handler(RequestValidationError)
    async def rejected(request, exc):
        response = error(request, getattr(exc, "status_code", 422))
        if getattr(exc, "headers", None):
            response.headers.update(exc.headers)
        return response

    @app.get("/api/v1/openapi.json", include_in_schema=False)
    def contract(user: auth.User):
        return app.openapi()

    @app.get("/api/v1/health")
    def health():
        return {"status": "ok"}

    # Web 独立构建。只有存在完整入口才挂载，API 与静态资源共用浏览器来源。
    dist = BASE.parent / "web/dist"
    if (dist / "index.html").is_file():
        app.mount("/assets", StaticFiles(directory=dist / "assets"), name="web")

        @app.get("/", include_in_schema=False)
        def index():
            return FileResponse(dist / "index.html")

    return app
