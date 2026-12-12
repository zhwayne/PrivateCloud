import fcntl
import os
import sqlite3
import stat
from contextlib import contextmanager
from ipaddress import ip_address, ip_network
from pathlib import Path
from typing import Literal
from uuid import UUID, uuid4

from alembic.migration import MigrationContext
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import create_engine, event
from sqlalchemy.pool import NullPool

BASE = Path(__file__).resolve().parents[1]
HEAD = "0007"
FOLDERS = ("db", "objects", "staging", "cache")


class Settings(BaseModel, hide_input_in_errors=True, frozen=True):
    root: Path
    env: Literal["dev", "test", "lan"]
    identity: UUID
    host: str = "127.0.0.1"
    cert: Path | None = None
    key: Path | None = None
    port: int = Field(default=8000, ge=1, le=65535)

    @model_validator(mode="after")
    def validate_listener(self):
        ip = ip_address(self.host)
        # 只接受显式的回环或私网单播地址，禁止通配监听和无证书的局域网模式。
        private = any(
            ip in ip_network(block)
            for block in ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")
        )
        if not ip.is_loopback and not (private and self.env == "lan"):
            raise ValueError("监听地址无效")
        if bool(self.cert) != bool(self.key) or (self.env == "lan" and not self.key):
            raise ValueError("必须同时配置证书与私钥")
        for path in (self.cert, self.key):
            if path is not None and (
                path.resolve() != path
                or not path.is_file()
                or path.is_relative_to(BASE.parent)
                or path.is_relative_to(self.root)
            ):
                raise ValueError("证书和私钥必须为仓库与数据根外的普通文件")
        if self.key and (
            self.key.stat().st_mode & 0o077 or self.key.stat().st_uid != os.getuid()
        ):
            raise ValueError("私钥权限错误")
        return self

    @property
    def origin(self):
        host = f"[{self.host}]" if ":" in self.host else self.host
        scheme = "https" if self.cert else "http"
        default = 443 if self.cert else 80
        return f"{scheme}://{host}" + (f":{self.port}" if self.port != default else "")

    @field_validator("root")
    @classmethod
    def validate_root(cls, path):
        if (
            not path.is_absolute()
            or path.resolve() != path
            or path.is_relative_to(BASE.parent)
        ):
            raise ValueError("需要仓库外规范绝对路径")
        return path

    @classmethod
    def load(cls, *, init=False):
        values = {
            k: os.environ["PC_" + k.upper()]
            for k in cls.model_fields
            if "PC_" + k.upper() in os.environ
        }
        if init:
            values["identity"] = uuid4()
        return cls(**values)

    @property
    def database(self):
        return self.root / "db/cloud.sqlite"

    @property
    def marker(self):
        return self.root / ".privatecloud"

    @property
    def signature(self):
        return f"{self.env}:{self.identity}"


def initialize(cfg):
    cfg.root.mkdir(mode=0o700)
    for folder in FOLDERS:
        (cfg.root / folder).mkdir(mode=0o700)
    cfg.database.touch(mode=0o600, exist_ok=False)
    with sqlite3.connect(cfg.database, autocommit=False) as db:
        db.execute("CREATE TABLE volume(signature TEXT PRIMARY KEY NOT NULL)")
        db.execute("INSERT INTO volume VALUES (?)", (cfg.signature,))
    db.close()
    cfg.marker.touch(mode=0o600, exist_ok=False)
    cfg.marker.write_text(cfg.signature)


def check_layout(cfg):
    device = cfg.root.lstat().st_dev
    for path in [cfg.root, *(cfg.root / f for f in FOLDERS), cfg.marker, cfg.database]:
        info = path.lstat()
        file = path in (cfg.marker, cfg.database)
        valid = (
            stat.S_ISREG(info.st_mode) and info.st_nlink == 1
            if file
            else stat.S_ISDIR(info.st_mode)
        )
        if (
            not valid
            or info.st_dev != device
            or info.st_uid != os.getuid()
            or stat.S_IMODE(info.st_mode) != (0o600 if file else 0o700)
        ):
            raise RuntimeError("数据根布局或权限错误")


@contextmanager
def locked_engine(cfg, *, migrating=False):
    # 迁移和服务先检查同一份布局。缺失的卷或库不能由 SQLite 自动补建。
    check_layout(cfg)
    with cfg.marker.open("r") as marker:
        # 锁的生命周期覆盖整个 yield，离线维护与运行实例互斥。
        fcntl.flock(marker, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if marker.read() != cfg.signature:
            raise RuntimeError("根身份不匹配")
        engine = create_engine(
            "sqlite://",
            poolclass=NullPool,
            creator=lambda: sqlite3.connect(
                cfg.database.as_uri() + "?mode=rw", uri=True, timeout=5
            ),
        )

        @event.listens_for(engine, "connect")
        def configure(db, _):
            # 关闭驱动隐式事务，由下方 begin 统一选择读写模式。
            db.isolation_level = None
            db.execute("PRAGMA foreign_keys=ON")
            if db.execute("SELECT signature FROM volume").fetchall() != [
                (cfg.signature,)
            ]:
                raise RuntimeError("数据库身份不匹配")

        @event.listens_for(engine, "begin")
        def begin(conn):
            conn.exec_driver_sql(
                "BEGIN IMMEDIATE"
                if conn.get_execution_options().get("write")
                else "BEGIN"
            )

        try:
            with engine.connect() as conn:
                if (
                    not migrating
                    and MigrationContext.configure(conn).get_current_revision() != HEAD
                ):
                    raise RuntimeError("数据库版本不匹配")
            yield engine
        finally:
            engine.dispose()


@contextmanager
def transaction(engine, *, write=False):
    from sqlalchemy.orm import Session

    with Session(engine, expire_on_commit=False) as session, session.begin():
        # 写操作必须在读取祖先或引用数之前拿到写锁，避免依据过期状态提交。
        session.connection(execution_options={"write": write})
        yield session
