"""内部存储接口。owner 为鉴权层传入的主体，target 为业务层授权后的不透明标识。"""

import errno
import hashlib
import os
import re
import shutil
import stat
import time
from pathlib import Path
from threading import RLock
from uuid import uuid4

from sqlalchemy import text

from .database import transaction

MAX_CHUNK = 4 * 1024 * 1024
RESERVE = 64 * 1024 * 1024


class StorageError(Exception):
    def __init__(self, code, offset=None):
        super().__init__(code)
        self.code = code
        self.offset = offset


class TargetConflict(Exception):
    """绑定操作遇到可通过更换目标解决的冲突。"""


def sync_dir(path):
    fd = os.open(path, os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def regular(path, mode):
    flags = {
        "rb": os.O_RDONLY,
        "r+b": os.O_RDWR,
        "xb": os.O_WRONLY | os.O_CREAT | os.O_EXCL,
    }
    fd = os.open(path, flags[mode] | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600)
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode) or (mode != "rb" and info.st_nlink != 1):
        os.close(fd)
        raise StorageError("invalid_object")
    return os.fdopen(fd, mode)


def verify(path, size, digest):
    with regular(path, "rb") as file:
        if (
            os.fstat(file.fileno()).st_size != size
            or hashlib.file_digest(file, "sha256").hexdigest() != digest
        ):
            raise StorageError("checksum")


class Storage:
    def __init__(self, root: Path, engine, bind):
        self.root = root
        self.engine = engine
        self.bind = bind
        # 固定数量的锁避免为历史会话永久保留锁。对账重入 complete 需要可重入锁。
        self.locks = [RLock() for _ in range(128)]

    def lock(self, key):
        if not re.fullmatch("[0-9a-f]{32}", key):
            raise StorageError("not_found")
        return self.locks[int(key[:4], 16) % len(self.locks)]

    def directory(self, path):
        if self.root.resolve() != self.root:
            raise StorageError("invalid_directory")
        if (
            not stat.S_ISDIR(path.lstat().st_mode)
            or path.stat().st_dev != self.root.lstat().st_dev
        ):
            raise StorageError("invalid_directory")
        return path

    def stage(self, key):
        self.lock(key)
        return self.directory(self.root / "staging") / key

    def final(self, key, *, create=False):
        self.lock(key)
        objects = self.directory(self.root / "objects")
        parent = objects / key[:2]
        if create:
            parent.mkdir(mode=0o700, exist_ok=True)
            sync_dir(objects)
        return self.directory(parent) / key

    def status(self, owner, key):
        with transaction(self.engine) as session:
            row = (
                session.execute(
                    text("SELECT * FROM upload WHERE id=:id AND owner=:owner"),
                    {"id": key, "owner": owner},
                )
                .mappings()
                .first()
            )
            if not row:
                raise StorageError("not_found")
            return dict(row)

    def change(self, key, sql, **params):
        with transaction(self.engine, write=True) as session:
            session.execute(text(sql), {"id": key, **params})

    def create(self, owner, target, size, digest=None, *, session=None):
        if size < 0 or (
            digest is not None and not re.fullmatch("[a-f0-9]{64}", digest)
        ):
            raise StorageError("invalid_request")
        if size + RESERVE > shutil.disk_usage(self.root).free:
            raise OSError(errno.ENOSPC, "空间不足")
        key = uuid4().hex
        path = self.stage(key)
        with regular(path, "xb") as file:
            os.fsync(file.fileno())
        sync_dir(path.parent)
        sql = "INSERT INTO upload(id,owner,target,size,digest,expires) VALUES(:id,:owner,:target,:size,:digest,:expires)"
        params = {
            "owner": owner,
            "target": target,
            "size": size,
            "digest": digest,
            "expires": int(time.time()) + 86400,
        }
        if session is None:
            self.change(key, sql, **params)
        else:
            session.execute(text(sql), {"id": key, **params})
        return key

    def check_expiry(self, row):
        if row["expires"] <= time.time() and row["state"] in ("open", "conflict"):
            self.change(row["id"], "UPDATE upload SET state='expired' WHERE id=:id")
            raise StorageError("expired")

    def active(self, row):
        self.check_expiry(row)
        if row["state"] not in ("open", "publishing"):
            raise StorageError(row["state"])

    def append(self, owner, key, offset, data, digest):
        with self.lock(key):
            row = self.status(owner, key)
            self.active(row)
            if row["state"] != "open" or offset != row["offset"]:
                raise StorageError("offset_conflict", row["offset"])
            length = len(data)
            if not 0 < length <= MAX_CHUNK or offset + length > row["size"]:
                raise StorageError("size")
            if hashlib.sha256(data).hexdigest() != digest:
                raise StorageError("checksum")
            if shutil.disk_usage(self.root).free < length + RESERVE:
                raise OSError(errno.ENOSPC, "空间不足")
            with regular(self.stage(key), "r+b") as file:
                if file.seek(0, 2) < offset:
                    raise StorageError("short_prefix")
                file.seek(offset)
                # 游标以数据库为准。上次同步后若记账失败，先丢弃未确认尾部。
                file.truncate()
                file.write(data)
                # 先同步字节，再同事务记录块摘要和偏移，防止重启后游标领先于文件。
                file.flush()
                os.fsync(file.fileno())
            with transaction(self.engine, write=True) as session:
                params = {
                    "id": key,
                    "start": offset,
                    "length": length,
                    "digest": digest,
                }
                session.execute(
                    text("INSERT INTO chunk VALUES(:id,:start,:length,:digest)"), params
                )
                session.execute(
                    text("UPDATE upload SET offset=offset+:length WHERE id=:id"), params
                )
            return offset + length

    def complete(self, owner, key, digest=None):
        with self.lock(key):
            row = self.status(owner, key)
            if digest and row["digest"] and digest != row["digest"]:
                raise StorageError("checksum")
            digest = digest or row["digest"]
            if row["state"] == "completed":
                return row["result"]
            self.active(row)
            if not digest or row["offset"] != row["size"]:
                raise StorageError("incomplete")
            stage = self.stage(key)
            dest = self.final(key, create=True)
            if row["state"] == "open":
                verify(stage, row["size"], digest)
                self.change(
                    key,
                    "UPDATE upload SET state='publishing',digest=:digest WHERE id=:id",
                    digest=digest,
                )
                row.update(digest=digest, state="publishing")
            elif not dest.exists():
                verify(stage, row["size"], digest)
            # 发布意图已提交。link 不覆盖现存目标，崩溃留下双名时仅接受同一文件。
            if not os.path.lexists(dest):
                os.link(stage, dest, follow_symlinks=False)
            else:
                verify(dest, row["size"], digest)
                if os.path.lexists(stage) and (
                    stage.is_symlink() or not stage.samefile(dest)
                ):
                    raise StorageError("collision")
            sync_dir(dest.parent)
            stage.unlink(missing_ok=True)
            sync_dir(stage.parent)
            try:
                with transaction(self.engine, write=True) as session:
                    session.execute(
                        text("INSERT INTO blob VALUES(:id,:size,:digest,'ready')"), row
                    )
                    # 业务绑定失败需连同 Blob 一起回滚，保留 publishing 供重试。
                    result = self.bind(session, row)
                    session.execute(
                        text(
                            "UPDATE upload SET state='completed',result=:result WHERE id=:id"
                        ),
                        {"id": key, "result": result},
                    )
            except TargetConflict:
                self.change(key, "UPDATE upload SET state='conflict' WHERE id=:id")
                raise
            return result

    def retarget(self, owner, key, target):
        with self.lock(key):
            row = self.status(owner, key)
            if row["state"] != "conflict" or row["expires"] <= time.time():
                raise StorageError("invalid_state")
            self.change(
                key,
                "UPDATE upload SET target=:target,state='publishing' WHERE id=:id",
                target=target,
            )

    def cancel(self, owner, key):
        with self.lock(key):
            if self.status(owner, key)["state"] not in (
                "open",
                "conflict",
                "cancelled",
                "corrupt",
            ):
                raise StorageError("invalid_state")
            self.change(key, "UPDATE upload SET state='cancelled' WHERE id=:id")

    def read(self, owner, key):
        with self.lock(key):
            self.status(owner, key)
            with transaction(self.engine) as session:
                state = session.scalar(
                    text("SELECT state FROM blob WHERE id=:id"), {"id": key}
                )
            if state != "ready":
                raise StorageError("unavailable")
            return regular(self.final(key), "rb")

    def check_prefix(self, row):
        key = row["id"]
        with regular(self.stage(key), "r+b") as file:
            if file.seek(0, 2) < row["offset"]:
                raise StorageError("short_prefix")
            # 仅核对长度不能发现等长损坏，恢复前按已提交块逐一验证。
            file.truncate(row["offset"])
            file.seek(0)
            with transaction(self.engine) as session:
                for start, length, digest in session.execute(
                    text(
                        "SELECT start,length,digest FROM chunk WHERE upload_id=:id ORDER BY start"
                    ),
                    {"id": key},
                ):
                    if (
                        start != file.tell()
                        or not 0 < length <= MAX_CHUNK
                        or hashlib.sha256(file.read(length)).hexdigest() != digest
                    ):
                        raise StorageError("corrupt")
            if file.tell() != row["offset"]:
                raise StorageError("corrupt")

    def collect(self, owner, key, referenced):
        """仅供明确永久删除后的回收使用。引用检查必须包含回收站与暂存版本。"""
        with self.lock(key):
            self.status(owner, key)
            with transaction(self.engine, write=True) as session:
                if referenced(session, key):
                    return False
                changed = session.execute(
                    text(
                        "UPDATE blob SET state='deleting' WHERE id=:id AND state IN ('ready','deleting')"
                    ),
                    {"id": key},
                )
                if not changed.rowcount:
                    return False
            # 先提交 deleting 阻止新增引用，物理删除中断后由重启对账继续。
            self.finish_delete(key)
            return True

    def finish_delete(self, key):
        dest = self.final(key)
        (self.directory(self.root / "cache") / key).unlink(missing_ok=True)
        dest.unlink(missing_ok=True)
        sync_dir(dest.parent)
        self.change(key, "DELETE FROM blob WHERE id=:id AND state='deleting'")

    def reconcile(self):
        """独占维护窗口运行。异常物只列入清单，禁止凭目录差异自动删除。"""
        issues = []
        with transaction(self.engine) as session:
            rows = (
                session.execute(
                    text(
                        "SELECT u.*,b.state AS physical FROM upload u LEFT JOIN blob b ON b.id=u.id"
                    )
                )
                .mappings()
                .all()
            )
        expected = set()
        for row in rows:
            key, state = row["id"], row["state"]
            with self.lock(key):
                try:
                    if row["physical"] == "deleting":
                        self.finish_delete(key)
                    elif row["physical"]:
                        expected.add(("objects", key))
                        verify(self.final(key), row["size"], row["digest"])
                        if row["physical"] == "missing":
                            issues.append((key, "manual_restore"))
                    elif state in ("open", "conflict"):
                        self.check_expiry(row)
                        if state == "open":
                            expected.add(("staging", key))
                            self.check_prefix(row)
                        else:
                            expected.add(("objects", key))
                            verify(self.final(key), row["size"], row["digest"])
                            issues.append((key, "conflict"))
                    elif state == "publishing":
                        self.complete(row["owner"], key, row["digest"])
                        expected.add(("objects", key))
                    elif state == "corrupt":
                        issues.append((key, "corrupt"))
                except TargetConflict:
                    expected.add(("objects", key))
                    issues.append((key, "conflict"))
                except (StorageError, FileNotFoundError) as exc:
                    if row["physical"] == "deleting":
                        raise
                    if row["physical"]:
                        self.change(key, "UPDATE blob SET state='missing' WHERE id=:id")
                    elif not isinstance(exc, StorageError) or exc.code != "expired":
                        self.change(
                            key, "UPDATE upload SET state='corrupt' WHERE id=:id"
                        )
                    issues.append((key, getattr(exc, "code", "missing")))
        for path in self.directory(self.root / "staging").iterdir():
            if ("staging", path.name) not in expected:
                issues.append((path.name, "unclaimed"))
        for folder in self.directory(self.root / "objects").iterdir():
            for path in self.directory(folder).iterdir():
                if (
                    folder.name != path.name[:2]
                    or ("objects", path.name) not in expected
                ):
                    issues.append((path.name, "unclaimed"))
        return issues

    @staticmethod
    def mark_unreferenced(session, keys):
        """仅在业务删除事务内调用。暂存和历史版本的资源也必须参与引用检查。"""
        deleting = []
        for key in keys:
            result = session.execute(
                text("""UPDATE blob SET state='deleting'
                WHERE id=:id AND state='ready' AND NOT EXISTS(SELECT 1 FROM node WHERE blob=:id) AND NOT EXISTS(SELECT 1 FROM resource WHERE blob=:id)"""),
                {"id": key},
            )
            if result.rowcount:
                deleting.append(key)
        return deleting
