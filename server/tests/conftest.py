import hashlib
from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config
from sqlalchemy import text

from cloud.database import BASE, Settings, initialize, locked_engine
from cloud.storage import Storage, TargetConflict


def upgrade(target="head"):
    command.upgrade(Config(BASE / "alembic.ini"), target)


@pytest.fixture
def volume(tmp_path, monkeypatch):
    cfg = Settings(root=tmp_path.resolve() / "cloud", env="test", identity=uuid4())
    initialize(cfg)
    for name, val in cfg.model_dump().items():
        if val is not None:
            monkeypatch.setenv("PC_" + name.upper(), str(val))
        else:
            monkeypatch.delenv("PC_" + name.upper(), raising=False)
    return cfg


@pytest.fixture
def ready(volume):
    upgrade()
    return volume


def sha(data):
    return hashlib.sha256(data).hexdigest()


def bind(session, row):
    if row["target"] == "taken":
        raise TargetConflict
    session.execute(text("INSERT INTO refs VALUES(:target,:id)"), row)
    return row["target"]


def referenced(session, key):
    return session.scalar(text("SELECT count(*) FROM refs WHERE blob=:id"), {"id": key})


@pytest.fixture
def store(ready):
    with locked_engine(ready) as engine:
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "CREATE TABLE refs(name TEXT PRIMARY KEY,blob TEXT REFERENCES blob(id))"
            )
        yield Storage(ready.root, engine, bind)
