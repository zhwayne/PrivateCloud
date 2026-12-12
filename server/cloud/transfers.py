import json
import re
import shutil
from datetime import UTC, datetime
from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import text
from starlette.background import BackgroundTask

from .auth import User
from .database import transaction
from .drive import Destination, Key, once, visible
from .storage import MAX_CHUNK, StorageError

router = APIRouter(prefix="/api/v1")
Checksum = Annotated[str, Field(pattern="^[a-f0-9]{64}$")]


class Upload(Destination):
    size: int = Field(ge=0, le=2**63 - 1)
    sha256: Checksum | None = None


class Complete(BaseModel):
    sha256: Checksum | None = None


def encode(body, user):
    return json.dumps(
        {"parent_id": body.parent_id, "name": body.name, "device": user.device}
    )


def public(row):
    return {
        "id": row["id"],
        "size": row["size"],
        "offset": row["offset"],
        "max_chunk_size": MAX_CHUNK,
        "expires_at": datetime.fromtimestamp(row["expires"], UTC).isoformat(),
        "state": row["state"],
        "sha256": row["digest"],
        "node_id": row["result"],
        **Destination.model_validate_json(row["target"]).model_dump(),
    }


def authorized(request: Request, user: User, upload: str):
    store = request.app.state.storage
    # 同账户不同设备的上传槽不可互用。过期检查会写状态，必须与完成操作互斥。
    with store.lock(upload):
        row = store.status(user.owner, upload)
        target = json.loads(row["target"])
        if target["device"] != user.device:
            raise HTTPException(404)
        store.check_expiry(row)
        if row["state"] == "expired":
            raise HTTPException(410)
        return row


Row = Annotated[dict, Depends(authorized)]


@router.get("/status")
def status(request: Request, user: User):
    store = request.app.state.storage
    disk = shutil.disk_usage(store.root)
    with transaction(store.engine) as s:
        last = (
            s.execute(
                text("SELECT * FROM backup_record ORDER BY snapshot DESC LIMIT 1")
            )
            .mappings()
            .first()
        )
        scans = (
            s.execute(
                text("""SELECT device,epoch,sequence,completed,json_extract(manifest,'$.access') AS access,
            json_extract(manifest,'$.failures') AS failures,json_extract(manifest,'$.unread') AS unread
            FROM batch b WHERE owner=:owner AND sequence=(SELECT max(sequence) FROM batch x WHERE x.device=b.device AND x.epoch=b.epoch)"""),
                {"owner": user.owner},
            )
            .mappings()
            .all()
        )
    return {
        "free": disk.free,
        "total": disk.total,
        "storage_issues": len(request.app.state.issues),
        "backup": dict(last) if last else None,
        "scans": [dict(r) for r in scans],
        "low_space": disk.free < 1024**3,
    }


@router.post("/uploads")
def create(request: Request, user: User, body: Upload, key: Key):
    store = request.app.state.storage
    with transaction(store.engine, write=True) as s:

        def new():
            visible(s, user.owner, body.parent_id, folder=True)
            return store.create(
                user.owner, encode(body, user), body.size, body.sha256, session=s
            )

        upload = once(s, user, "upload", key, body.model_dump(), new)
    return public(store.status(user.owner, upload))


@router.get("/uploads")
def uploads(request: Request, user: User):
    with transaction(request.app.state.engine) as s:
        rows = s.execute(
            text("""SELECT * FROM upload WHERE owner=:owner AND json_extract(target,'$.device') IS :device
            AND (expires>unixepoch() OR state IN ('publishing','corrupt')) AND state IN ('open','publishing','conflict','corrupt') ORDER BY expires DESC"""),
            {"owner": user.owner, "device": user.device},
        ).mappings()
        return {"items": [public(row) for row in rows]}


@router.get("/uploads/{upload}")
def get(row: Row):
    return public(row)


@router.patch(
    "/uploads/{upload}",
    status_code=204,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/octet-stream": {
                    "schema": {"type": "string", "format": "binary"}
                }
            },
        }
    },
)
async def append(
    request: Request,
    row: Row,
    upload_offset: Annotated[int, Header(ge=0)],
    upload_checksum: Annotated[Checksum, Header()],
    content_length: Annotated[int, Header(ge=1)],
):
    if request.headers.get("content-type") != "application/octet-stream":
        raise HTTPException(415)
    if content_length > MAX_CHUNK:
        raise HTTPException(413)
    # 内存最多容纳一个协议块。实际流量仍逐段核对，等待网络时不持有写锁。
    data = bytearray()
    async for part in request.stream():
        if len(data) + len(part) > content_length:
            raise HTTPException(413)
        data.extend(part)
    if len(data) != content_length:
        raise HTTPException(422)
    offset = await run_in_threadpool(
        request.app.state.storage.append,
        row["owner"],
        row["id"],
        upload_offset,
        data,
        upload_checksum,
    )
    return Response(status_code=204, headers={"Upload-Offset": str(offset)})


@router.post("/uploads/{upload}/complete")
def complete(request: Request, user: User, row: Row, body: Complete, key: Key):
    store = request.app.state.storage
    with transaction(store.engine, write=True) as s:
        # 此处仅保留请求指纹。权威结果由存储与业务引用原子提交，重试按上传 ID 查询。
        once(s, user, "complete", key, [row["id"], body.sha256], lambda: row["id"])
    result = store.complete(user.owner, row["id"], body.sha256)
    current = store.status(user.owner, row["id"])
    return {
        "resource_id" if "slot" in json.loads(row["target"]) else "node_id": result,
        "size": current["size"],
        "sha256": current["digest"],
    }


@router.post("/uploads/{upload}/retarget")
def retarget(request: Request, user: User, row: Row, body: Destination):
    with transaction(request.app.state.engine) as s:
        visible(s, user.owner, body.parent_id, folder=True)
    request.app.state.storage.retarget(user.owner, row["id"], encode(body, user))
    return {"state": "publishing"}


@router.delete("/uploads/{upload}", status_code=204)
def cancel(request: Request, row: Row):
    request.app.state.storage.cancel(row["owner"], row["id"])


def interval(value, size):
    match = re.fullmatch(r"bytes=(\d{0,19})-(\d{0,19})", value)
    if match and size:
        first, last = match.groups()
        if first:
            start = int(first)
            end = min(int(last) + 1, size) if last else size
            if start < end:
                return start, end
        elif last and int(last) > 0:
            return max(0, size - int(last)), size
    raise HTTPException(416, headers={"Content-Range": f"bytes */{size}"})


@router.get("/nodes/{node}/content")
def download(request: Request, user: User, node: str):
    store = request.app.state.storage
    with transaction(store.engine) as s:
        row = visible(s, user.owner, node)
        if not row["blob"]:
            raise HTTPException(404)
    return stream_original(request, user, row)


def stream_original(request, user, row):
    store = request.app.state.storage
    size = row["size"]
    etag = '"' + row["digest"] + '"'
    headers = {
        "ETag": etag,
        "Accept-Ranges": "bytes",
        "X-Content-Type-Options": "nosniff",
        "Content-Disposition": "attachment; filename*=UTF-8''"
        + quote(row["name"], safe=""),
    }
    start, end = 0, size
    status = 200
    # If-Range 不匹配时返回完整内容，避免客户端把不同版本拼在一起。
    if "range" in request.headers and request.headers.get("if-range", etag) == etag:
        start, end = interval(request.headers["range"], size)
        headers["Content-Range"] = f"bytes {start}-{end - 1}/{size}"
        status = 206
    headers["Content-Length"] = str(end - start)
    file = store.read(user.owner, row["blob"])

    def chunks():
        with file:
            file.seek(start)
            remaining = end - start
            while remaining:
                data = file.read(min(remaining, 256 * 1024))
                if not data:
                    raise StorageError("short_read")
                remaining -= len(data)
                yield data

    return StreamingResponse(
        chunks(),
        status_code=status,
        headers=headers,
        media_type="application/octet-stream",
        background=BackgroundTask(file.close),
    )
