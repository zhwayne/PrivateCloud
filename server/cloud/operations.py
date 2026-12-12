"""离线维护：源根始终独占，新副本和恢复根均采用排他创建。"""

import hashlib
import json
import os
import re
import secrets
import shutil
import sqlite3
from contextlib import closing
from datetime import UTC, datetime
from uuid import uuid4

from sqlalchemy import text

from .app import bind_upload
from .auth import digest as token_digest
from .database import BASE, FOLDERS, HEAD, Settings, locked_engine, transaction
from .storage import Storage, regular, sync_dir, verify


def require(condition):
    if not condition:
        raise RuntimeError("快照或数据一致性检查未通过")


def checksum(path):
    with regular(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def copy(source, destination):
    with regular(source, "rb") as src, regular(destination, "xb") as dst:
        shutil.copyfileobj(src, dst, length=1024**2)
        dst.flush()
        os.fsync(dst.fileno())


def write(path, data):
    with regular(path, "xb") as out:
        out.write(data)
        out.flush()
        os.fsync(out.fileno())


def audit(db):
    require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)])
    require(not db.execute("PRAGMA foreign_key_check").fetchone())
    require(
        db.execute("SELECT version_num FROM alembic_version").fetchall() == [(HEAD,)]
    )
    for check in (
        "SELECT 1 FROM blob WHERE state!='ready'",
        "SELECT 1 FROM upload WHERE state IN ('publishing','corrupt')",
        "SELECT 1 FROM asset a WHERE NOT EXISTS (SELECT 1 FROM resource r WHERE r.asset=a.id AND r.version=a.version)",
        "SELECT 1 FROM resource r JOIN blob b ON b.id=r.blob WHERE r.size<>b.size OR r.digest<>b.digest",
        "SELECT 1 FROM resource WHERE asset IS NOT NULL AND blob IS NULL",
        "SELECT 1 FROM node n JOIN upload u ON n.blob=u.id WHERE n.owner<>u.owner",
        "SELECT 1 FROM node n JOIN node p ON n.parent=p.id WHERE n.owner<>p.owner OR p.blob IS NOT NULL",
        "SELECT 1 FROM member m JOIN asset a ON a.id=m.asset JOIN collection c ON c.id=m.album WHERE c.owner<>a.owner OR c.kind!='album'",
        "SELECT 1 FROM resource r JOIN asset a ON a.id=r.asset JOIN upload u ON u.id=r.blob WHERE a.owner<>u.owner",
    ):
        require(not db.execute(check + " LIMIT 1").fetchone())


def records(db):
    # 文件集合由数据库推导，绝不把清单中的任意字符串拼成目标路径。
    audit(db)
    for key, size, digest, kind in db.execute("""
        SELECT id,size,digest,'object' FROM blob
        UNION ALL SELECT id,size,digest,'object' FROM upload WHERE state='conflict'
        UNION ALL SELECT id,offset,NULL,'stage' FROM upload WHERE state='open'
        ORDER BY 1"""):
        require(re.fullmatch("[0-9a-f]{32}", key))
        yield {"key": key, "size": size, "digest": digest, "kind": kind}


def check_stage(db, path, item):
    with regular(path, "rb") as f:
        for offset, length, sha in db.execute(
            "SELECT start,length,digest FROM chunk WHERE upload_id=? ORDER BY start",
            (item["key"],),
        ):
            require(offset == f.tell() and 0 < length <= 4194304)
            block = f.read(length)
            require(len(block) == length and hashlib.sha256(block).hexdigest() == sha)
        require(f.tell() == item["size"] and not f.read(1))


def safe_location(path):
    require(
        path.is_absolute()
        and path.resolve() == path
        and not path.is_relative_to(BASE.parent)
    )


def readonly(path):
    return closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True))


def verify_backup(folder, *, complete=True):
    safe_location(folder)
    manifest = folder / "manifest.json"
    if complete:
        with regular(folder / "COMPLETE", "rb") as marker:
            require(marker.read(65) == checksum(manifest).encode())
    with regular(manifest, "rb") as f:
        doc = json.load(f)
    snapshot = folder / "snapshot.sqlite"
    require(
        doc["schema"] == HEAD
        and doc["format"] == 1
        and checksum(snapshot) == doc["database"]
    )
    with readonly(snapshot) as db:
        require(
            db.execute("SELECT signature FROM volume").fetchall()
            == [(doc["signature"],)]
        )
        entries = list(records(db))
        require(len(entries) == len(doc["files"]))
        for item, saved in zip(entries, doc["files"], strict=True):
            path = folder / item["key"]
            if item["kind"] == "stage":
                check_stage(db, path, item)
                item["digest"] = checksum(path)
            require(item == saved)
            verify(path, item["size"], item["digest"])
    return doc


def backup(cfg, folder):
    safe_location(folder)
    require(not folder.is_relative_to(cfg.root))
    with locked_engine(cfg) as engine:
        store = Storage(cfg.root, engine, bind_upload)
        issues = store.reconcile()
        require(all(code in ("conflict", "expired", "unclaimed") for _, code in issues))
        folder.mkdir(mode=0o700)
        snapshot = folder / "snapshot.sqlite"
        snapshot.touch(mode=0o600, exist_ok=False)
        with (
            closing(
                sqlite3.connect(cfg.database.as_uri() + "?mode=ro", uri=True)
            ) as src,
            closing(sqlite3.connect(snapshot)) as dest,
        ):
            src.backup(dest)
        doc = {
            "format": 1,
            "schema": HEAD,
            "app": "0.1.0",
            "signature": cfg.signature,
            "time": datetime.now(UTC).isoformat(),
            "database": checksum(snapshot),
            "files": [],
            "issues": len(issues),
        }
        with readonly(snapshot) as db:
            for item in records(db):
                key = item["key"]
                src = store.stage(key) if item["kind"] == "stage" else store.final(key)
                copy(src, folder / key)
                if item["kind"] == "stage":
                    item["digest"] = checksum(folder / key)
                doc["files"].append(item)
        manifest = folder / "manifest.json"
        write(manifest, json.dumps(doc, sort_keys=True).encode())
        sync_dir(folder)
        verify_backup(folder, complete=False)
        # 只有重新读回所有字节后才能标记完成。失败目录不得覆盖上一代。
        write(folder / "COMPLETE", checksum(manifest).encode())
        sync_dir(folder)
        sync_dir(folder.parent)
        # 不以卷号不同推断介质独立，只呈现本次验证可观测到的事实。
        with transaction(engine, write=True) as s:
            s.execute(
                text("INSERT INTO backup_record VALUES(:instant,:files,:same,:issues)"),
                {
                    "instant": doc["time"],
                    "files": len(doc["files"]),
                    "same": folder.stat().st_dev == cfg.root.stat().st_dev,
                    "issues": len(issues),
                },
            )
        return doc


def restore(folder, new_root, env):
    doc = verify_backup(folder)
    require(
        doc["signature"].split(":")[0] == env and not new_root.is_relative_to(folder)
    )
    # 恢复本身不监听网络，但 lan 根仍须匹配离线配置的证书路径。
    cfg = Settings(
        root=new_root,
        identity=uuid4(),
        env=env,
        cert=os.environ.get("PC_CERT") if env == "lan" else None,
        key=os.environ.get("PC_KEY") if env == "lan" else None,
    )
    cfg.root.mkdir(mode=0o700)
    for name in FOLDERS:
        (cfg.root / name).mkdir(mode=0o700)
    copy(folder / "snapshot.sqlite", cfg.database)
    require(checksum(cfg.database) == doc["database"])
    with closing(sqlite3.connect(cfg.database)) as db:
        with db:
            # 使用新根身份，回退的快照不得让已经失效的登录凭证重新生效。
            db.execute("UPDATE volume SET signature=?", (cfg.signature,))
            db.execute(
                "UPDATE login SET revoked=unixepoch() WHERE revoked IS NULL AND device IS NULL"
            )
            db.execute(
                "UPDATE login SET expires=0,refresh=NULL,refresh_until=0 WHERE device IS NOT NULL"
            )
            db.execute("DELETE FROM backup_record")
            db.execute("UPDATE preview SET state='pending',attempts=0")
        audit(db)
        for item in doc["files"]:
            key = item["key"]
            if item["kind"] == "stage":
                dest = cfg.root / "staging" / key
            else:
                parent = cfg.root / "objects" / key[:2]
                parent.mkdir(mode=0o700, exist_ok=True)
                dest = parent / key
            copy(folder / key, dest)
            verify(dest, item["size"], item["digest"])
            sync_dir(dest.parent)
    for name in FOLDERS:
        sync_dir(cfg.root / name)
    # 最后写入根标记。不完整的恢复结果无法被服务启动。
    write(cfg.marker, cfg.signature.encode())
    sync_dir(cfg.root)
    sync_dir(cfg.root.parent)
    return cfg


def inspect(cfg):
    with locked_engine(cfg) as engine:
        store = Storage(cfg.root, engine, bind_upload)
        issues = store.reconcile()
        with closing(
            sqlite3.connect(cfg.database.as_uri() + "?mode=ro", uri=True)
        ) as db:
            audit(db)
        return issues


def relink(cfg, device):
    """离线管理员签发一次性刷新凭证，保留设备来源与未完成上传的身份。"""
    raw = secrets.token_urlsafe(48)
    with locked_engine(cfg) as engine, transaction(engine, write=True) as s:
        result = s.execute(
            text("""UPDATE login SET expires=0,refresh=:digest,refresh_until=unixepoch()+300
            WHERE device=:device AND revoked IS NULL"""),
            {"device": device, "digest": token_digest(raw)},
        )
        if not result.rowcount:
            raise RuntimeError("未登记或已撤销的设备")
    return raw
