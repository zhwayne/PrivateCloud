import logging
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import imageio_ffmpeg
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy import text
from starlette.background import BackgroundTask

from .auth import User
from .database import transaction
from .drive import visible
from .storage import StorageError, regular
from .transfers import interval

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
                # 子进程继承内核偏移，pread 避免 Python 缓冲预读改变视频起点。
                header = os.pread(src.fileno(), 16, 0)
                video = header[4:8] == b"ftyp" and header[8:12] not in (
                    b"heic",
                    b"heix",
                    b"mif1",
                    b"hevc",
                    b"avif",
                )
                if not video and src.seek(0, 2) > 64 * 1024**2:
                    return
                src.seek(0)
                if video:
                    # 输入仅允许传入的文件描述符，禁用外部引用和网络协议。限制派生片段，原件仍可完整下载。
                    command = [
                        imageio_ffmpeg.get_ffmpeg_exe(),
                        "-nostdin",
                        "-v",
                        "error",
                        "-xerror",
                        "-max_alloc",
                        "134217728",
                        "-protocol_whitelist",
                        "fd",
                        "-format_whitelist",
                        "mov",
                        "-f",
                        "mov",
                        "-enable_drefs",
                        "0",
                        "-threads",
                        "2",
                        "-fd",
                        "0",
                        "-i",
                        "fd:",
                        "-map",
                        "0:v:0",
                        "-map",
                        "0:a:0?",
                        "-map_metadata",
                        "-1",
                        "-map_chapters",
                        "-1",
                        "-t",
                        "60",
                        "-fs",
                        "33554432",
                        "-vf",
                        "scale=1280:720:force_original_aspect_ratio=decrease:force_divisible_by=2",
                        "-pix_fmt",
                        "yuv420p",
                        "-threads",
                        "2",
                        "-c:v",
                        "libx264",
                        "-preset",
                        "veryfast",
                        "-c:a",
                        "aac",
                        "-movflags",
                        "frag_keyframe+empty_moov",
                        "-f",
                        "mp4",
                        "pipe:1",
                    ]
                else:
                    command = [
                        sys.executable,
                        "-I",
                        str(Path(__file__).with_name("thumbnail.py")),
                    ]
                subprocess.run(
                    command,
                    stdin=src,
                    stdout=out,
                    stderr=subprocess.DEVNULL,
                    env={},
                    timeout=45 if video else 12,
                    check=True,
                )
                if not out.tell():
                    return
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
    return serve_preview(request, user, row["blob"])


def serve_preview(request, user, key):
    file = request.app.state.previews.request(user.owner, key)
    if file is None:
        return Response(status_code=202, headers={"Retry-After": "1"})

    return stream_preview(request, file)


def preview_type(file):
    file.seek(0)
    header = file.read(12)
    file.seek(0)
    if header[4:8] == b"ftyp":
        return "video/mp4"
    if header.startswith(b"\xff\xd8"):
        return "image/jpeg"
    raise HTTPException(415)


def stream_preview(request, file):
    try:
        media_type = preview_type(file)
        size = file.seek(0, 2)
        start, end = 0, size
        status = 200
        headers = {"X-Content-Type-Options": "nosniff", "Accept-Ranges": "bytes"}
        if "range" in request.headers:
            start, end = interval(request.headers["range"], size)
            headers["Content-Range"] = f"bytes {start}-{end - 1}/{size}"
            status = 206
        file.seek(start)
    except HTTPException:
        file.close()
        raise
    headers["Content-Length"] = str(end - start)

    def chunks():
        with file:
            left = end - start
            while left:
                data = file.read(min(left, 65536))
                if not data:
                    raise StorageError("short_read")
                left -= len(data)
                yield data

    return StreamingResponse(
        chunks(),
        status_code=status,
        media_type=media_type,
        headers=headers,
        background=BackgroundTask(file.close),
    )
