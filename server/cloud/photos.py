"""来源集合由设备批次维护，云端集合只引用资产，不取得原件所有权。"""

import json
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, HTTPException, Query, Request, Response
from pydantic import Field
from sqlalchemy import text

from .auth import User
from .backup import Identifier, Strict, change_member, check_tree
from .database import transaction
from .drive import Key, Match, once, visible
from .media import preview_type, serve_preview
from .transfers import stream_original

router = APIRouter(prefix="/api/v1")


def asset_row(s, user, key):
    row = (
        s.execute(
            text("SELECT * FROM asset WHERE owner=:owner AND id=:id"),
            {"owner": user.owner, "id": key},
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(404)
    return row


def asset_info(row):
    return {**row, "metadata": json.loads(row["metadata"])}


def collection(s, user, key, kind=None, *, edit=False):
    row = (
        s.execute(
            text("SELECT * FROM collection WHERE id=:id AND owner=:owner"),
            {"id": key, "owner": user.owner},
        )
        .mappings()
        .first()
    )
    if not row or (kind and row["kind"] != kind):
        raise HTTPException(404)
    if edit and row["source"] != "cloud:" + user.owner:
        raise HTTPException(403)
    return row


@router.get("/assets")
def timeline(
    request: Request,
    user: User,
    album: str | None = None,
    cursor: str | None = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
):
    with transaction(request.app.state.engine) as s:
        params = {
            "owner": user.owner,
            "album": album,
            "limit": limit + 1,
            "cursor": cursor,
        }
        if album:
            collection(s, user, album, "album")
        query = "FROM asset a "
        if album:
            query += "JOIN member m ON m.asset=a.id AND m.album=:album "
        query += "WHERE a.owner=:owner"
        # 负序号让相册按自定义位置正序，而时间轴按拍摄时间倒序。
        order = "-m.position" if album else "coalesce(a.taken,'')"
        if cursor:
            last = s.execute(
                text(f"SELECT {order} {query} AND a.id=:cursor"), params
            ).first()
            if not last:
                raise HTTPException(409)
            params["last"] = last[0]
            query += f" AND ({order},a.id)<(:last,:cursor)"
        rows = (
            s.execute(
                text(
                    f"SELECT a.* {query} ORDER BY {order} DESC,a.id DESC LIMIT :limit"
                ),
                params,
            )
            .mappings()
            .all()
        )
        return {
            "items": [asset_info(row) for row in rows[:limit]],
            "next_cursor": rows[limit - 1]["id"] if len(rows) > limit else None,
        }


@router.get("/assets/{asset}")
def details(request: Request, user: User, asset: str):
    with transaction(request.app.state.engine) as s:
        row = asset_row(s, user, asset)
        resources = s.execute(
            text("""SELECT r.id,r.version,r.resource_key,r.name,r.role,r.size,r.digest AS sha256,r.media_type,r.position,b.state
          FROM resource r JOIN blob b ON b.id=r.blob WHERE r.asset=:id ORDER BY r.version DESC,r.position"""),
            {"id": asset},
        ).mappings()
        albums = s.scalars(
            text("SELECT album FROM member WHERE asset=:id"), {"id": asset}
        ).all()
        return {
            **asset_info(row),
            "resources": [dict(r) for r in resources],
            "albums": albums,
        }


@router.get("/asset-resources/{resource}/content")
def download(request: Request, user: User, resource: str):
    with transaction(request.app.state.engine) as s:
        # 内连接已发布资产，知道暂存槽 ID 也不能提前读取。
        row = (
            s.execute(
                text(
                    """SELECT r.* FROM resource r JOIN asset a ON a.id=r.asset WHERE a.owner=:owner AND r.id=:id"""
                ),
                {"owner": user.owner, "id": resource},
            )
            .mappings()
            .first()
        )
        if not row:
            raise HTTPException(404)
    return stream_original(request, user, row)


@router.get("/assets/{asset}/preview")
def preview(request: Request, user: User, asset: str):
    with transaction(request.app.state.engine) as s:
        row = asset_row(s, user, asset)
        key = s.scalar(
            text("""SELECT r.blob FROM resource r JOIN blob b ON b.id=r.blob WHERE r.asset=:id AND r.version=:version AND b.state='ready'
         ORDER BY CASE WHEN role='photo' THEN 0 WHEN media_type LIKE 'image/%' THEN 1 ELSE 2 END,position LIMIT 1"""),
            row,
        )
        if not key:
            raise HTTPException(404)
    return serve_preview(request, user, key)


class Edit(Strict):
    title: Identifier
    parent: str | None = None
    position: int = Field(default=0, ge=0, le=2**31 - 1)


class Order(Strict):
    position: int = Field(ge=0, le=2**31 - 1)


class Favorite(Strict):
    favorite: bool


def revision(row, version):
    if row["revision"] != version:
        raise HTTPException(412)


@router.patch("/assets/{asset}")
def favorite(request: Request, user: User, asset: str, body: Favorite, version: Match):
    with transaction(request.app.state.engine, write=True) as s:
        revision(asset_row(s, user, asset), version)
        s.execute(
            text("UPDATE asset SET favorite=:value,revision=revision+1 WHERE id=:id"),
            {"value": body.favorite, "id": asset},
        )
        return asset_info(asset_row(s, user, asset))


def kind_for(request):
    return "album" if request.url.path.split("/")[3] == "albums" else "folder"


@router.get("/album-folders")
@router.get("/albums")
def collections(request: Request, user: User):
    with transaction(request.app.state.engine) as s:
        rows = s.execute(
            text(
                """SELECT * FROM collection WHERE owner=:owner AND kind=:kind ORDER BY position,id"""
            ),
            {"owner": user.owner, "kind": kind_for(request)},
        ).mappings()
        return {"items": [dict(row) for row in rows]}


@router.post("/album-folders")
@router.post("/albums")
def create(request: Request, user: User, body: Edit, key: Key):
    kind = kind_for(request)
    with transaction(request.app.state.engine, write=True) as s:

        def work():
            if body.parent is not None:
                collection(s, user, body.parent, "folder", edit=True)
            new = uuid4().hex
            s.execute(
                text("""INSERT INTO collection(id,owner,source,local_id,kind,parent,title,position)
                VALUES(:id,:owner,:source,:id,:kind,:parent,:title,:position)"""),
                {
                    **body.model_dump(),
                    "id": new,
                    "owner": user.owner,
                    "source": "cloud:" + user.owner,
                    "kind": kind,
                },
            )
            return dict(collection(s, user, new))

        return once(s, user, "create-" + kind, key, body.model_dump(), work)


@router.patch("/album-folders/{key}")
@router.patch("/albums/{key}")
def edit(request: Request, user: User, key: str, body: Edit, version: Match):
    with transaction(request.app.state.engine, write=True) as s:
        row = collection(s, user, key, kind_for(request), edit=True)
        revision(row, version)
        if body.parent is not None:
            collection(s, user, body.parent, "folder", edit=True)
        s.execute(
            text(
                "UPDATE collection SET title=:title,parent=:parent,position=:position,revision=revision+1 WHERE id=:id"
            ),
            {**body.model_dump(), "id": key},
        )
        check_tree(s, row["source"])
        return dict(collection(s, user, key))


@router.delete("/album-folders/{key}", status_code=204)
@router.delete("/albums/{key}", status_code=204)
def delete(request: Request, user: User, key: str, version: Match):
    with transaction(request.app.state.engine, write=True) as s:
        revision(collection(s, user, key, kind_for(request), edit=True), version)
        if s.scalar(text("SELECT 1 FROM collection WHERE parent=:id"), {"id": key}):
            raise HTTPException(409)
        s.execute(text("DELETE FROM collection WHERE id=:id"), {"id": key})


def update_member(request, user, album, asset, version, position, remove):
    with transaction(request.app.state.engine, write=True) as s:
        revision(collection(s, user, album, "album", edit=True), version)
        asset_row(s, user, asset)
        change_member(s, album, asset, position, remove)
        s.execute(
            text("UPDATE collection SET revision=revision+1 WHERE id=:id"),
            {"id": album},
        )
        return dict(collection(s, user, album))


@router.put("/albums/{album}/assets/{asset}")
def join(
    request: Request, user: User, album: str, asset: str, version: Match, body: Order
):
    return update_member(request, user, album, asset, version, body.position, False)


@router.delete("/albums/{album}/assets/{asset}")
def leave(request: Request, user: User, album: str, asset: str, version: Match):
    return update_member(request, user, album, asset, version, 0, True)


@router.get("/asset-resources/{resource}/preview")
def resource_preview(request: Request, user: User, resource: str):
    with transaction(request.app.state.engine) as s:
        key = s.scalar(
            text("""SELECT r.blob FROM resource r JOIN asset a ON a.id=r.asset JOIN blob b ON b.id=r.blob
            WHERE r.id=:id AND a.owner=:owner AND b.state='ready'"""),
            {"id": resource, "owner": user.owner},
        )
        if not key:
            raise HTTPException(404)
    return serve_preview(request, user, key)


@router.post("/nodes/{node}/import")
def import_node(request: Request, user: User, node: str, key: Key, version: Match):
    """仅用户明确选择且成功解码的网盘原件可以加入时间轴。"""
    with transaction(request.app.state.engine) as s:
        row = visible(s, user.owner, node)
        revision(row, version)
        if row["state"] != "ready":
            raise HTTPException(409)
    file = request.app.state.previews.request(user.owner, row["blob"])
    if file is None:
        return Response(status_code=202, headers={"Retry-After": "1"})
    with file:
        video = preview_type(file) == "video/mp4"
    with transaction(request.app.state.engine, write=True) as s:

        def create_asset():
            # 解码后重新读取权限和版本，避免引用已被回收的节点。
            fresh = visible(s, user.owner, node)
            revision(fresh, version)
            if fresh["state"] != "ready" or fresh["blob"] != row["blob"]:
                raise HTTPException(409)
            params = {
                **fresh,
                "asset": uuid4().hex,
                "source": "cloud:" + user.owner,
                "kind": "video" if video else "photo",
                "resource": uuid4().hex,
            }
            s.execute(
                text("""INSERT INTO asset(id,owner,source,local_id,kind,version,metadata)
                VALUES(:asset,:owner,:source,:asset,:kind,1,'{}')"""),
                params,
            )
            s.execute(
                text("""INSERT INTO resource(id,asset,local_id,version,resource_key,role,name,media_type,position,size,digest,blob)
                VALUES(:resource,:asset,:asset,1,'original',:kind,:name,'application/octet-stream',0,:size,:digest,:blob)"""),
                params,
            )
            return {"id": params["asset"]}

        return once(s, user, "import", key, [node, version], create_asset)
