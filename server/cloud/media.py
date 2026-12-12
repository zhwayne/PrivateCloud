import logging
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import text
from starlette.background import BackgroundTask

from .auth import User
from .database import transaction
from .drive import visible
from .storage import StorageError, regular

router = APIRouter(prefix="/api/v1")
log = logging.getLogger("privatecloud")


class Previews:
    def __init__(self, store):
        self.store = store
        self.worker = ThreadPoolExecutor(max_workers=1)
        with transaction(store.engine, write=True) as s:
            # 上次进程可能在输出后、提交前退出。按需重建，连续崩溃也只允许两次。
            s.execute(
                text(
                    """UPDATE preview SET state=CASE WHEN attempts>=2 THEN 'failed' ELSE 'pending' END WHERE state='running'"""
                )
            )

    def request(self, owner, key):
        cache = self.store.directory(self.store.root / "cache") / key
        with transaction(self.store.engine, write=True) as s:
            state = s.scalar(
                text("SELECT state FROM preview WHERE blob=:id"), {"id": key}
            )
            if state == "ready":
                try:
                    return regular(cache, "rb")
                except FileNotFoundError:
                    s.execute(
                        text("UPDATE preview SET attempts=0 WHERE blob=:id"),
                        {"id": key},
                    )
            elif state == "running":
                return None
            elif state != "pending":
                raise HTTPException(415)
            s.execute(
                text(
                    "UPDATE preview SET state='running',attempts=attempts+1 WHERE blob=:id"
                ),
                {"id": key},
            )
        job = self.worker.submit(self.generate, owner, key, cache)
        job.add_done_callback(self.report_failure)
        return None

    @staticmethod
    def report_failure(job):
        # 后台异常不会穿过 HTTP 中间件，必须单独报告记账或清理失败。
        if failure := job.exception():
            log.error("preview worker failure=%s", type(failure).__name__)

    def generate(self, owner, key, cache):
        temp = cache.with_name(uuid4().hex + ".tmp")
        state = "failed"
        try:
            with self.store.read(owner, key) as src, regular(temp, "xb") as out:
                # 限定输入字节数，避免超大元数据或非图片无限占用解码器。
                if src.seek(0, 2) > 64 * 1024**2:
                    return
                src.seek(0)
                subprocess.run(
                    [
                        sys.executable,
                        "-I",
                        str(Path(__file__).with_name("thumbnail.py")),
                    ],
                    stdin=src,
                    stdout=out,
                    stderr=subprocess.DEVNULL,
                    env={},
                    timeout=12,
                    check=True,
                )
            with self.store.lock(key):
                # 原件在解码时可能已被永久删除，禁止重新发布它的缓存。
                with self.store.read(owner, key):
                    temp.replace(cache)
                    state = "ready"
        except (OSError, StorageError, subprocess.SubprocessError) as exc:
            log.warning("preview failure=%s", type(exc).__name__)
        finally:
            try:
                temp.unlink(missing_ok=True)
            finally:
                with transaction(self.store.engine, write=True) as s:
                    s.execute(
                        text("UPDATE preview SET state=:state WHERE blob=:id"),
                        {"id": key, "state": state},
                    )


@router.get("/nodes/{node}/preview")
def preview(request: Request, user: User, node: str):
    with transaction(request.app.state.engine) as s:
        row = visible(s, user.owner, node)
        if not row["blob"] or row["state"] != "ready":
            raise HTTPException(404)
    file = request.app.state.previews.request(user.owner, row["blob"])
    if file is None:
        return Response(status_code=202, headers={"Retry-After": "1"})

    def chunks():
        with file:
            while data := file.read(65536):
                yield data

    return StreamingResponse(
        chunks(),
        media_type="image/jpeg",
        headers={"X-Content-Type-Options": "nosniff"},
        background=BackgroundTask(file.close),
    )
