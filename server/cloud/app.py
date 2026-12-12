import logging
import time
from contextlib import asynccontextmanager
from uuid import uuid4

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from . import auth, drive
from .database import locked_engine

log = logging.getLogger("privatecloud")


def error(request, status):
    code, message = {
        401: ("unauthorized", "身份验证失败"),
        403: ("forbidden", "禁止访问"),
        429: ("rate_limited", "请稍后重试"),
        404: ("not_found", "资源不存在"),
        405: ("method_not_allowed", "方法不支持"),
        422: ("invalid_request", "参数错误"),
        500: ("internal_error", "服务内部错误"),
    }.get(status, ("request_failed", "请求失败"))
    return JSONResponse(
        {
            "error": {
                "code": code,
                "message": message,
                "details": {},
                "request_id": request.state.id,
            }
        },
        status_code=status,
    )


def create_app(cfg):
    @asynccontextmanager
    async def lifespan(app):
        with locked_engine(cfg) as engine:
            app.state.engine = engine
            app.state.gate = auth.LoginGate()
            host = "[::1]" if cfg.host == "::1" else cfg.host
            app.state.origin = f"http://{host}" + (
                f":{cfg.port}" if cfg.port != 80 else ""
            )
            yield

    app = FastAPI(
        lifespan=lifespan,
        docs_url=None,
        redoc_url=None,
        openapi_url=None,
        redirect_slashes=False,
    )

    app.include_router(auth.router)
    app.include_router(drive.router)

    @app.middleware("http")
    async def trace(request: Request, call_next):
        start = time.monotonic()
        request.state.id = uuid4().hex
        try:
            response = await call_next(request)
        except Exception as exc:  # noqa: BLE001 - HTTP 边界仅记录类型，避免泄露输入
            log.error("id=%s failure=%s", request.state.id, type(exc).__name__)
            response = error(request, 500)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Request-ID"] = request.state.id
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

    @app.get("/api/v1/health")
    def health():
        return {"status": "ok"}

    return app
