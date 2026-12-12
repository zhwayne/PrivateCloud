import json
import unicodedata
from datetime import UTC, datetime
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Header, HTTPException, Query, Request
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import text

from .auth import User, digest
from .database import transaction
from .storage import TargetConflict

router = APIRouter(prefix="/api/v1")
Match = Annotated[int, Header(alias="If-Match", ge=1)]
Key = Annotated[str, Header(alias="Idempotency-Key", min_length=1, max_length=128)]


def folded(value):
    return unicodedata.normalize("NFC", value).casefold()


def check_name(value):
    if value is not None and (
        not value.strip()
        or value in (".", "..")
        or len(value.encode()) > 255
        or any(c in "/\\" or unicodedata.category(c) == "Cc" for c in value)
    ):
        raise ValueError("名称无效")
    return value


class Destination(BaseModel):
    parent_id: str = Field(max_length=64)
    name: str
    _validate = field_validator("name")(check_name)


class Edit(BaseModel):
    parent_id: str | None = None
    name: str | None = None
    _validate = field_validator("name")(check_name)


def once(s, user, scope, key, body, work):
    # 幂等键按主体、设备和操作分区。调用者负责让结果和变更共用事务。
    params = {
        "owner": user.owner,
        "scope": f"{user.device or 'web'}:{scope}",
        "key": key,
        "fingerprint": digest(json.dumps(body, sort_keys=True)),
    }
    row = s.execute(
        text(
            "SELECT fingerprint,result FROM replay WHERE owner=:owner AND scope=:scope AND key=:key"
        ),
        params,
    ).first()
    if row:
        if row.fingerprint != params["fingerprint"]:
            raise HTTPException(409)
        return json.loads(row.result)
    result = work()
    s.execute(
        text("INSERT INTO replay VALUES(:owner,:scope,:key,:fingerprint,:result)"),
        {**params, "result": json.dumps(result)},
    )
    return result


SELECT = """SELECT n.*,b.size,b.digest,b.state FROM node n LEFT JOIN blob b ON n.blob=b.id """


def lookup(s, owner, key):
    row = (
        s.execute(
            text(SELECT + "WHERE n.id=:id AND n.owner=:owner"),
            {"owner": owner, "id": key},
        )
        .mappings()
        .first()
    )
    if row is None:
        raise HTTPException(404)
    return row


def visible(s, owner, key, *, avoid=None, folder=False):
    row = lookup(s, owner, key)
    if folder and row["blob"]:
        raise HTTPException(409)
    current = row
    # 只标记回收子树顶点，因此详情、下载和移动都必须检查整条父链。
    while True:
        if current["trashed"] is not None:
            raise HTTPException(404)
        if current["id"] == avoid:
            raise HTTPException(409)
        if current["parent"] is None:
            return row
        current = lookup(s, owner, current["parent"])


def info(row):
    return {
        "id": row["id"],
        "parent_id": row["parent"],
        "name": row["name"],
        "kind": "file" if row["blob"] else "folder",
        "size": row["size"],
        "sha256": row["digest"],
        "revision": row["revision"],
        "available": row["state"] in (None, "ready"),
        "created_at": datetime.fromtimestamp(row["created"], UTC).isoformat(),
        "trashed_at": datetime.fromtimestamp(row["trashed"], UTC).isoformat()
        if row["trashed"]
        else None,
    }


def available(s, owner, parent, name, exclude=""):
    if s.scalar(
        text(
            "SELECT 1 FROM node WHERE owner=:owner AND parent=:parent AND name_key=:name AND trashed IS NULL AND id<>:exclude"
        ),
        {"owner": owner, "parent": parent, "name": folded(name), "exclude": exclude},
    ):
        raise HTTPException(409)


def insert(s, owner, parent, name, blob=None):
    available(s, owner, parent, name)
    key = uuid4().hex
    s.execute(
        text("""INSERT INTO node(id,owner,parent,name,name_key,blob,created)
        VALUES(:id,:owner,:parent,:name,:key,:blob,unixepoch())"""),
        {
            "id": key,
            "owner": owner,
            "parent": parent,
            "name": name,
            "key": folded(name),
            "blob": blob,
        },
    )
    return key


def bind(s, row):
    # 沿用存储传入的事务。发布前重新检查父目录，上传期间它可能已被回收。
    target = Destination.model_validate_json(row["target"])
    try:
        visible(s, row["owner"], target.parent_id, folder=True)
        return insert(s, row["owner"], target.parent_id, target.name, row["id"])
    except HTTPException as exc:
        raise TargetConflict from exc


def checked(s, owner, key, version, *, trash=False):
    row = lookup(s, owner, key) if trash else visible(s, owner, key)
    if row["parent"] is None or trash != bool(row["trashed"]):
        raise HTTPException(409)
    if row["revision"] != version:
        raise HTTPException(412)
    return row


@router.post("/nodes")
def mkdir(request: Request, user: User, body: Destination, key: Key):
    with transaction(request.app.state.engine, write=True) as s:

        def create():
            visible(s, user.owner, body.parent_id, folder=True)
            return info(
                lookup(s, user.owner, insert(s, user.owner, body.parent_id, body.name))
            )

        return once(s, user, "mkdir", key, body.model_dump(), create)


@router.get("/nodes/{node}")
def detail(request: Request, user: User, node: str):
    with transaction(request.app.state.engine) as s:
        return info(visible(s, user.owner, node))


@router.patch("/nodes/{node}")
def edit(request: Request, user: User, node: str, body: Edit, version: Match):
    with transaction(request.app.state.engine, write=True) as s:
        return apply_edit(s, user, node, body, version)


def apply_edit(s, user, node, body, version):
    row = checked(s, user.owner, node, version)
    parent = body.parent_id if body.parent_id is not None else row["parent"]
    name = body.name or row["name"]
    visible(s, user.owner, parent, avoid=node, folder=True)
    available(s, user.owner, parent, name, node)
    s.execute(
        text(
            "UPDATE node SET parent=:parent,name=:name,name_key=:key,revision=revision+1 WHERE id=:id"
        ),
        {"parent": parent, "name": name, "key": folded(name), "id": node},
    )
    return info(lookup(s, user.owner, node))


@router.delete("/nodes/{node}")
def trash(request: Request, user: User, node: str, version: Match):
    with transaction(request.app.state.engine, write=True) as s:
        return apply_trash(s, user, node, version)


def apply_trash(s, user, node, version):
    checked(s, user.owner, node, version)
    s.execute(
        text("UPDATE node SET trashed=unixepoch(),revision=revision+1 WHERE id=:id"),
        {"id": node},
    )
    return info(lookup(s, user.owner, node))


@router.post("/trash/{node}/restore")
def restore(request: Request, user: User, node: str, version: Match):
    with transaction(request.app.state.engine, write=True) as s:
        return apply_restore(s, user, node, version)


def apply_restore(s, user, node, version):
    row = checked(s, user.owner, node, version, trash=True)
    visible(s, user.owner, row["parent"], folder=True)
    available(s, user.owner, row["parent"], row["name"])
    s.execute(
        text("UPDATE node SET trashed=NULL,revision=revision+1 WHERE id=:id"),
        {"id": node},
    )
    return info(lookup(s, user.owner, node))


@router.post("/nodes/{node}/copies")
def copy_node(
    request: Request, user: User, node: str, body: Destination, version: Match, key: Key
):
    with transaction(request.app.state.engine, write=True) as s:
        return once(
            s,
            user,
            "copy",
            key,
            [node, version, body.model_dump()],
            lambda: apply_copy_node(s, user, node, body, version),
        )


def apply_copy_node(s, user, node, body, version):
    row = checked(s, user.owner, node, version)
    visible(s, user.owner, body.parent_id, avoid=node, folder=True)
    # 复制只新建逻辑节点，共享的原件要等最后一个引用消失才能回收。
    queue = [(row, body.parent_id, body.name)]
    root = None
    while queue:
        source, parent, name = queue.pop()
        if source["blob"] and source["state"] != "ready":
            raise HTTPException(409)
        new = insert(s, user.owner, parent, name, source["blob"])
        root = root or new
        if not source["blob"]:
            children = s.execute(
                text(
                    SELECT
                    + "WHERE n.parent=:parent AND n.owner=:owner AND n.trashed IS NULL"
                ),
                {"parent": source["id"], "owner": user.owner},
            ).mappings()
            queue.extend((child, new, child["name"]) for child in children)
    return info(lookup(s, user.owner, root))


@router.get("/nodes")
@router.get("/trash")
def listing(
    request: Request,
    user: User,
    parent_id: str | None = None,
    q: str | None = Query(None, max_length=255),
    sort: Literal["name", "created", "size"] = "name",
    limit: int = Query(50, ge=1, le=200),
    cursor: str | None = None,
):
    trash = request.url.path.endswith("/trash")
    parent = parent_id if parent_id is not None else user.owner
    with transaction(request.app.state.engine) as s:
        params = {
            "owner": user.owner,
            "parent": parent,
            "limit": limit + 1,
            "q": folded(q or ""),
        }
        where = "n.owner=:owner AND "
        if trash:
            where += "n.trashed IS NOT NULL"
        elif q:
            where += """n.id IN (WITH RECURSIVE live(id) AS (
            SELECT :owner UNION ALL SELECT node.id FROM node JOIN live ON node.parent=live.id
            WHERE owner=:owner AND trashed IS NULL) SELECT id FROM live)
            AND n.parent IS NOT NULL AND instr(n.name_key,:q)>0"""
        else:
            visible(s, user.owner, parent, folder=True)
            where += "n.parent=:parent AND n.trashed IS NULL"
        order = {
            "name": "n.name_key",
            "created": "n.created",
            "size": "coalesce(b.size,-1)",
        }[sort]
        context = digest(json.dumps([user.owner, trash, parent, q, sort]))
        if cursor:
            if not cursor.startswith(context + "."):
                raise HTTPException(409)
            params["cursor"] = cursor[65:]
            last = s.execute(
                text(
                    f"SELECT {order} FROM node n LEFT JOIN blob b ON b.id=n.blob WHERE {where} AND n.id=:cursor"
                ),
                params,
            ).first()
            if not last:
                raise HTTPException(409)
            params["value"] = last[0]
            where += f" AND ({order},n.id)>(:value,:cursor)"
        rows = (
            s.execute(
                text(SELECT + f"WHERE {where} ORDER BY {order},n.id LIMIT :limit"),
                params,
            )
            .mappings()
            .all()
        )
        return {
            "items": [info(row) for row in rows[:limit]],
            "next_cursor": context + "." + rows[limit - 1]["id"]
            if len(rows) > limit
            else None,
            "root_id": user.owner,
        }


class Action(BaseModel):
    node: str = Field(min_length=1, max_length=64)
    revision: int = Field(ge=1)
    action: Literal["copy", "move", "trash", "restore"]
    destination: Destination | None = None


class Batch(BaseModel):
    items: list[Action] = Field(min_length=1, max_length=100)


def apply_item(s, user, item):
    if item.action == "trash":
        return apply_trash(s, user, item.node, item.revision)
    if item.action == "restore":
        return apply_restore(s, user, item.node, item.revision)
    if item.destination is None:
        raise HTTPException(422)
    operation = apply_copy_node if item.action == "copy" else apply_edit
    return operation(s, user, item.node, item.destination, item.revision)


@router.post("/node-actions")
def batch(request: Request, user: User, body: Batch, key: Key):
    # 先锁定整批请求的指纹，重放时序号才能稳定标识原来的子项。
    engine = request.app.state.engine
    with transaction(engine, write=True) as s:
        once(s, user, "batch", key, body.model_dump(), lambda: len(body.items))
    results = []
    for index, item in enumerate(body.items):
        # 每项独立提交。断电后重发整批只执行未成功项，不复制已完成的子树。
        try:
            with transaction(engine, write=True) as s:
                result = once(
                    s,
                    user,
                    f"item-{index}",
                    key,
                    item.model_dump(),
                    lambda item=item: apply_item(s, user, item),
                )
            results.append({"index": index, "status": 200, "node": result})
        except HTTPException as exc:
            results.append({"index": index, "status": exc.status_code})
    return {"items": results}


def deletion_scope(s, owner, node, version):
    checked(s, owner, node, version, trash=True)
    # 不把先前独立回收的子目录悄悄并入本次删除范围。
    rows = s.execute(
        text("""WITH RECURSIVE tree(id) AS (
        SELECT :node UNION ALL SELECT n.id FROM node n JOIN tree ON n.parent=tree.id WHERE n.owner=:owner)
        SELECT n.id,n.blob,n.revision,n.trashed FROM node n JOIN tree ON n.id=tree.id ORDER BY n.id"""),
        {"node": node, "owner": owner},
    ).all()
    if any(row.id != node and row.trashed is not None for row in rows):
        raise HTTPException(409)
    return rows, digest(json.dumps([tuple(row) for row in rows]))


@router.get("/trash/{node}/scope")
def scope(request: Request, user: User, node: str, version: Match):
    with transaction(request.app.state.engine) as s:
        rows, confirmation = deletion_scope(s, user.owner, node, version)
        return {"count": len(rows), "confirmation": confirmation}


@router.delete("/trash/{node}", status_code=204)
def purge(
    request: Request,
    user: User,
    node: str,
    version: Match,
    confirmation: Annotated[str, Header(alias="Confirm-Deletion")],
):
    store = request.app.state.storage
    with transaction(store.engine, write=True) as s:
        rows, expected = deletion_scope(s, user.owner, node, version)
        if confirmation != expected:
            raise HTTPException(412)
        s.execute(
            text("""WITH RECURSIVE tree(id) AS (
            SELECT :id UNION ALL SELECT n.id FROM node n JOIN tree ON n.parent=tree.id WHERE n.owner=:owner)
            DELETE FROM node WHERE id IN (SELECT id FROM tree)"""),
            {"id": node, "owner": user.owner},
        )
        # 与移除节点同事务登记零引用原件，避免崩溃留下无主文件。
        deleting = store.mark_unreferenced(s, {row.blob for row in rows if row.blob})
    for key in deleting:
        with store.lock(key):
            store.finish_delete(key)
