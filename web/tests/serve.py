"""仅启动全新、隔离的浏览器测试库。"""

import os
import tempfile
from pathlib import Path

import uvicorn
from alembic import command
from alembic.config import Config

from cloud.app import create_app
from cloud.auth import create_account
from cloud.database import Settings, initialize, locked_engine

with tempfile.TemporaryDirectory() as directory:
    os.environ.pop("PC_CERT", None)
    os.environ.pop("PC_KEY", None)
    os.environ.update(
        PC_ROOT=str(Path(directory).resolve() / "root"),
        PC_HOST="127.0.0.1",
        PC_ENV="test",
        PC_PORT="18763",
    )
    cfg = Settings.load(init=True)
    os.environ["PC_IDENTITY"] = str(cfg.identity)
    initialize(cfg)
    command.upgrade(Config("alembic.ini"), "head")
    with locked_engine(cfg) as engine:
        create_account(engine, "isolated_browser_fixture")
    uvicorn.run(create_app(cfg), host=cfg.host, port=cfg.port, access_log=False)
