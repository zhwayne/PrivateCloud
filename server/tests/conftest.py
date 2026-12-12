from uuid import uuid4

import pytest
from alembic import command
from alembic.config import Config

from cloud.database import BASE, Settings, initialize


def upgrade(target="head"):
    command.upgrade(Config(BASE / "alembic.ini"), target)


@pytest.fixture
def volume(tmp_path, monkeypatch):
    cfg = Settings(root=tmp_path.resolve() / "cloud", env="test", identity=uuid4())
    initialize(cfg)
    for name, val in cfg.model_dump().items():
        monkeypatch.setenv("PC_" + name.upper(), str(val))
    return cfg


@pytest.fixture
def ready(volume):
    upgrade()
    return volume
