"""设备来源变更。每个已发布清单保留为历史差异，只以显式操作更新成员。"""

import json
import time
from datetime import UTC
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from sqlalchemy import text

from .auth import Principal, User
from .database import transaction
from .drive import Key, once
from .transfers import Checksum, public

router = APIRouter(prefix="/api/v1")
Identifier = Annotated[str, Field(min_length=1, max_length=512)]


class Strict(BaseModel):
    # 不能静默丢弃新版设备提交的未知变更。
    model_config = ConfigDict(extra="forbid")


class Resource(Strict):
    key: Identifier
    role: Identifier
    name: Identifier
    media_type: Identifier
    size: int = Field(gt=0, le=2**63 - 1)
    sha256: Checksum


class Asset(Strict):
    local_id: Identifier
    kind: Literal["photo", "video", "live", "raw"]
    version: int = Field(ge=1, le=2**31 - 1)
    resources: list[Resource] = Field(max_length=64)
    taken: AwareDatetime | None = None
    metadata: dict = Field(default_factory=dict)
    removed: bool = False


class Collection(Strict):
    local_id: Identifier
    kind: Literal["folder", "album"]
    title: Identifier
    parent: Identifier | None = None
    position: int = Field(default=0, ge=0, le=2**31 - 1)
    removed: bool = False


class Member(Strict):
    album: Identifier
    asset: Identifier
    position: int = Field(default=0, ge=0, le=2**31 - 1)
    removed: bool = False


class Manifest(Strict):
    batch_id: Identifier
    epoch: Identifier
    base_sequence: int = Field(ge=0)
    access: Literal["full", "limited"]
    enumerated: bool
    assets_enumerated: bool
    final_page: bool
    unread: int = Field(ge=0)
    failures: int = Field(ge=0)
    assets: list[Asset] = Field(default_factory=list, max_length=500)
    collections: list[Collection] = Field(default_factory=list, max_length=500)
    members: list[Member] = Field(default_factory=list, max_length=5000)

    @property
    def covered(self):
        return (
            self.access == "full"
            and self.assets_enumerated
            and self.final_page
            and self.enumerated
            and not self.unread
            and not self.failures
        )


def device_only(user: User):
    if not user.device:
        raise HTTPException(403)
    return user


Device = Annotated[Principal, Depends(device_only)]


def source(user, epoch):
    return user.device + ":" + epoch


def sequence(s, user, epoch):
    return s.scalar(
        text(
            "SELECT coalesce(max(sequence),0) FROM batch WHERE device=:d AND epoch=:e AND owner=:o"
        ),
        {"d": user.device, "e": epoch, "o": user.owner},
    )


def find(s, user, batch):
    row = (
        s.execute(
            text("SELECT * FROM batch WHERE owner=:o AND device=:d AND id=:id"),
            {"o": user.owner, "d": user.device, "id": batch},
        )
        .mappings()
        .first()
    )
    if not row:
        raise HTTPException(404)
    return row


def report(s, row):
    body = Manifest.model_validate_json(row["manifest"])
    slots = s.execute(
        text(
            """SELECT id,local_id,resource_key,upload FROM resource WHERE batch=:id AND blob IS NULL ORDER BY local_id,position"""
        ),
        {"id": row["id"]},
    ).mappings()
    return {
        "id": row["id"],
        "batch_id": body.batch_id,
        "sequence": row["sequence"],
        "slots": [dict(r) for r in slots],
        "access": body.access,
        "unread": body.unread,
        "failures": body.failures,
        "completed": row["completed"],
        "coverage_complete": row["sequence"] is not None and body.covered,
    }


def unique(values):
    if len(values) != len(set(values)):
        raise HTTPException(422)


def existing(s, src, item):
    return (
        s.execute(
            text("SELECT * FROM asset WHERE source=:src AND local_id=:local"),
            {"src": src, "local": item.local_id},
        )
        .mappings()
        .first()
    )


def plan(s, batch, src, item):
    previous = existing(s, src, item)
    version = previous["version"] if previous else 0
    if item.version not in (version, version + 1):
        raise HTTPException(409)
    if not item.resources:
        if item.version != version or item.kind != previous["kind"]:
            raise HTTPException(422)
        return
    unique([r.key for r in item.resources])
    roles = {r.role for r in item.resources}
    if item.kind == "live" and not {"photo", "pairedVideo"} <= roles:
        raise HTTPException(422)
    # 仅复用同一来源、同一资产中明确匹配的资源，不能按摘要合并不同照片。
    old = {}
    if previous:
        old = {
            r["resource_key"]: r
            for r in s.execute(
                text("""SELECT r.*,b.state FROM resource r JOIN blob b ON b.id=r.blob
            WHERE r.asset=:id AND r.version=:version"""),
                previous,
            ).mappings()
        }
    if version == item.version and (
        len(old) != len(item.resources) or previous["kind"] != item.kind
    ):
        raise HTTPException(409)
    for index, res in enumerate(item.resources):
        prior = old.get(res.key)
        same = (
            prior
            and prior["state"] == "ready"
            and prior["digest"] == res.sha256
            and prior["size"] == res.size
        )
        if version == item.version:
            if not same or (
                prior["role"],
                prior["name"],
                prior["media_type"],
                prior["position"],
            ) != (res.role, res.name, res.media_type, index):
                raise HTTPException(409)
            continue
        s.execute(
            text("""INSERT INTO resource(id,batch,local_id,version,resource_key,role,name,media_type,position,size,digest,blob)
          VALUES(:id,:batch,:local,:version,:key,:role,:name,:media_type,:position,:size,:sha256,:blob)"""),
            {
                **res.model_dump(),
                "id": uuid4().hex,
                "batch": batch,
                "local": item.local_id,
                "version": item.version,
                "position": index,
                "blob": prior["blob"] if same else None,
            },
        )


@router.post("/backup-batches")
def start(request: Request, user: Device, body: Manifest):
    unique([a.local_id for a in body.assets])
    unique([(c.kind, c.local_id) for c in body.collections])
    unique([(m.album, m.asset) for m in body.members])
    if not body.covered and any(
        item.removed
        for group in (body.assets, body.collections, body.members)
        for item in group
    ):
        raise HTTPException(422)
    data = {
        "device": user.device,
        "epoch": body.epoch,
        "client_id": body.batch_id,
        "owner": user.owner,
    }
    manifest = json.dumps(body.model_dump(mode="json"), sort_keys=True, allow_nan=False)
    with transaction(request.app.state.engine, write=True) as s:
        prior = (
            s.execute(
                text(
                    "SELECT * FROM batch WHERE device=:device AND epoch=:epoch AND client_id=:client_id AND owner=:owner"
                ),
                data,
            )
            .mappings()
            .first()
        )
        if prior:
            if prior["manifest"] != manifest:
                raise HTTPException(409)
            return report(s, prior)
        if body.base_sequence != sequence(s, user, body.epoch):
            raise HTTPException(409)
        batch = uuid4().hex
        s.execute(
            text(
                "INSERT INTO batch(id,owner,device,epoch,client_id,manifest) VALUES(:id,:owner,:device,:epoch,:client_id,:manifest)"
            ),
            {**data, "id": batch, "manifest": manifest},
        )
        for item in body.assets:
            plan(s, batch, source(user, body.epoch), item)
        return report(s, find(s, user, batch))


@router.get("/backup-batches/{batch}")
def get(request: Request, user: Device, batch: str):
    with transaction(request.app.state.engine) as s:
        row = find(s, user, batch)
        return {**report(s, row), "manifest": json.loads(row["manifest"])}


@router.post("/backup-batches/{batch}/slots/{slot}")
def open_slot(request: Request, user: Device, batch: str, slot: str, key: Key):
    store = request.app.state.storage
    with transaction(store.engine, write=True) as s:
        row = find(s, user, batch)

        def create():
            r = (
                s.execute(
                    text("""SELECT r.*,u.state,u.expires FROM resource r LEFT JOIN upload u ON u.id=r.upload
             WHERE r.id=:id AND r.batch=:batch AND r.blob IS NULL"""),
                    {"id": slot, "batch": batch},
                )
                .mappings()
                .first()
            )
            if not r or row["sequence"] is not None:
                raise HTTPException(409)
            if r["state"] in ("open", "publishing") and (
                r["state"] == "publishing" or r["expires"] > time.time()
            ):
                return r["upload"]
            target = json.dumps(
                {
                    "device": user.device,
                    "slot": slot,
                    "name": r["name"],
                    "parent_id": batch,
                }
            )
            upload = store.create(user.owner, target, r["size"], r["digest"], session=s)
            s.execute(
                text("UPDATE resource SET upload=:upload WHERE id=:slot"),
                {"upload": upload, "slot": slot},
            )
            return upload

        upload = once(s, user, "slot", key, [batch, slot], create)
    return public(store.status(user.owner, upload))


def bind_resource(s, row, slot):
    # 资源绑定后仍隐藏。整批发布成功才写入 asset 外键。
    result = s.execute(
        text("""UPDATE resource SET blob=:id WHERE id=:slot AND upload=:id AND digest=:digest
     AND size=:size AND blob IS NULL"""),
        {**row, "slot": slot},
    )
    if not result.rowcount:
        raise HTTPException(409)
    return slot


def mapped(s, src, kind, local):
    if local is None:
        return None
    key = s.scalar(
        text(
            "SELECT id FROM collection WHERE source=:src AND kind=:kind AND local_id=:local"
        ),
        {"src": src, "kind": kind, "local": local},
    )
    if not key:
        raise HTTPException(409)
    return key


def check_tree(s, src):
    parents = dict(
        s.execute(
            text("SELECT id,parent FROM collection WHERE source=:src"), {"src": src}
        ).all()
    )
    done = set()
    for key in parents:
        chain = set()
        while key and key not in done:
            if key in chain:
                raise HTTPException(409)
            chain.add(key)
            key = parents[key]
        done.update(chain)


def publish(s, user, batch, body):
    src = source(user, body.epoch)
    for item in body.assets:
        old = existing(s, src, item)
        key = old["id"] if old else uuid4().hex
        metadata = json.loads(old["metadata"]) if old else {}
        metadata.update({k: v for k, v in item.metadata.items() if v is not None})
        if item.taken:
            metadata["original_time"] = item.taken.isoformat()
        s.execute(
            text("""INSERT INTO asset(id,owner,source,local_id,kind,version,metadata,taken,removed)
         VALUES(:id,:owner,:src,:local_id,:kind,:version,:metadata,:taken,:removed)
         ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,version=excluded.version,metadata=excluded.metadata,
         taken=coalesce(excluded.taken,asset.taken),removed=excluded.removed,revision=asset.revision+1"""),
            {
                **item.model_dump(),
                "id": key,
                "owner": user.owner,
                "src": src,
                "metadata": json.dumps(metadata),
                "taken": item.taken.astimezone(UTC).isoformat() if item.taken else None,
            },
        )
        s.execute(
            text(
                "UPDATE resource SET asset=:id WHERE batch=:batch AND local_id=:local"
            ),
            {"id": key, "batch": batch, "local": item.local_id},
        )
    # 先分配映射，再连接父级，允许清单任意顺序并在提交前统一检查环。
    for c in body.collections:
        s.execute(
            text("""INSERT INTO collection(id,owner,source,local_id,kind,title,position,removed)
          VALUES(:id,:owner,:src,:local_id,:kind,:title,:position,:removed)
          ON CONFLICT(source,kind,local_id) DO UPDATE SET title=excluded.title,position=excluded.position,
          removed=excluded.removed,revision=collection.revision+1"""),
            {**c.model_dump(), "id": uuid4().hex, "owner": user.owner, "src": src},
        )
    for c in body.collections:
        s.execute(
            text("UPDATE collection SET parent=:parent WHERE id=:id"),
            {
                "parent": mapped(s, src, "folder", c.parent),
                "id": mapped(s, src, c.kind, c.local_id),
            },
        )
    check_tree(s, src)
    for member in body.members:
        album = mapped(s, src, "album", member.album)
        asset = s.scalar(
            text("SELECT id FROM asset WHERE source=:src AND local_id=:local"),
            {"src": src, "local": member.asset},
        )
        if not asset:
            raise HTTPException(409)
        change_member(s, album, asset, member.position, member.removed)


def change_member(s, album, asset, position, removed):
    sql = (
        "DELETE FROM member WHERE album=:album AND asset=:asset"
        if removed
        else """INSERT INTO member VALUES(:album,:asset,:position)
        ON CONFLICT(album,asset) DO UPDATE SET position=excluded.position"""
    )
    s.execute(text(sql), {"album": album, "asset": asset, "position": position})


@router.post("/backup-batches/{batch}/complete")
def complete(request: Request, user: Device, batch: str):
    with transaction(request.app.state.engine, write=True) as s:
        row = find(s, user, batch)
        if row["sequence"] is None:
            body = Manifest.model_validate_json(row["manifest"])
            if sequence(s, user, body.epoch) != body.base_sequence:
                raise HTTPException(409)
            if s.scalar(
                text("""SELECT 1 FROM resource r LEFT JOIN blob b ON b.id=r.blob
             WHERE r.batch=:id AND (b.id IS NULL OR b.state!='ready') LIMIT 1"""),
                row,
            ):
                raise HTTPException(409)
            publish(s, user, batch, body)
            s.execute(
                text(
                    "UPDATE batch SET sequence=:seq,completed=unixepoch() WHERE id=:id"
                ),
                {"seq": body.base_sequence + 1, "id": batch},
            )
        return report(s, find(s, user, batch))


@router.get("/backup-state")
def state(request: Request, user: Device, epoch: Identifier):
    with transaction(request.app.state.engine) as s:
        seq = sequence(s, user, epoch)
        row = (
            s.execute(
                text(
                    "SELECT * FROM batch WHERE device=:d AND epoch=:e AND sequence=:seq"
                ),
                {"d": user.device, "e": epoch, "seq": seq},
            )
            .mappings()
            .first()
        )
        return report(s, row) if row else {"sequence": 0, "coverage_complete": False}
