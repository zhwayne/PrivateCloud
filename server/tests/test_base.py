import logging
import subprocess
import sys
from uuid import uuid4

import pytest
from conftest import upgrade
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from cloud.app import create_app
from cloud.database import Settings, initialize, locked_engine, transaction


def test_health(ready, caplog):
    app = create_app(ready)

    @app.get("/error")
    def crash():
        raise ValueError("SENTINEL")

    @app.get("/type")
    def typed(x: int):
        return x

    caplog.set_level(logging.INFO, logger="privatecloud")
    for _ in range(2):
        with TestClient(app) as client:
            assert client.get("/api/v1/health").json() == {"status": "ok"}
            for path, status in [
                ("/SENTINEL?q=SENTINEL", 404),
                ("/type?x=SENTINEL", 422),
                ("/error", 500),
            ]:
                res = client.get(path, headers={"Authorization": "SENTINEL"})
                assert res.status_code == status
                assert res.json()["error"]["request_id"] == res.headers["X-Request-ID"]
                assert "SENTINEL" not in res.text
    assert all(
        "SENTINEL" not in rec.message
        for rec in caplog.records
        if rec.name == "privatecloud"
    )


def test_migration(volume):
    with pytest.raises(RuntimeError, match="版本"), locked_engine(volume):
        pass
    upgrade()
    upgrade()
    with locked_engine(volume) as engine:
        with engine.begin() as conn:
            conn.exec_driver_sql("CREATE TABLE parent(id INTEGER PRIMARY KEY)")
            conn.exec_driver_sql("CREATE TABLE child(p INTEGER REFERENCES parent(id))")
        for _ in range(2):
            with pytest.raises(IntegrityError), transaction(engine, write=True) as s:
                s.execute(text("INSERT INTO parent VALUES (1)"))
                s.execute(text("INSERT INTO child VALUES (2)"))
            with transaction(engine) as s:
                assert s.scalar(text("SELECT count(*) FROM parent")) == 0
    with pytest.raises(FileExistsError):
        initialize(volume)


def test_lock(ready):
    with locked_engine(ready):
        for args in [("cloud", "serve"), ("alembic", "upgrade", "head")]:
            result = subprocess.run(
                [sys.executable, "-m", *args],
                check=False,
                capture_output=True,
                timeout=10,
            )
            assert result.returncode and b"BlockingIOError" in result.stderr


@pytest.mark.parametrize(
    "fault", ["missing", "marker", "swap", "database", "env", "id", "mode", "link"]
)
def test_refuse(volume, monkeypatch, fault):
    root = volume.root
    if fault == "missing":
        monkeypatch.setenv("PC_ROOT", str(root / "absent"))
    elif fault == "marker":
        volume.marker.unlink()
    elif fault == "swap":
        other = volume.model_copy(
            update={"root": root.parent / "other", "identity": uuid4()}
        )
        initialize(other)
        other.database.replace(volume.database)
    elif fault == "database":
        volume.database.unlink()
    elif fault == "env":
        monkeypatch.setenv("PC_ENV", "dev")
    elif fault == "id":
        monkeypatch.setenv("PC_IDENTITY", str(uuid4()))
    elif fault == "mode":
        root.chmod(0o755)
    else:
        (root / "objects").rmdir()
        (root / "objects").symlink_to(root / "cache")
    before = set(root.rglob("*"))
    with pytest.raises((OSError, RuntimeError)):
        upgrade()
    with pytest.raises((OSError, RuntimeError)), locked_engine(Settings.load()):
        pass
    assert set(root.rglob("*")) == before


@pytest.mark.parametrize(
    "env,host",
    [
        ("lan", "192.168.1.42"),
        ("test", "192.168.1.42"),
        ("lan", "0.0.0.0"),
        ("dev", "8.8.8.8"),
    ],
)
def test_listener_rejects_unsafe_config(volume, env, host):
    with pytest.raises(ValueError):
        Settings.model_validate({**volume.model_dump(), "env": env, "host": host})


def test_logs_rotate_only_after_matching_identity(ready):
    from cloud.app import log, service_logs

    cfg = ready.model_copy(update={"env": "lan"})
    with pytest.raises(RuntimeError), TestClient(create_app(cfg)):
        pass
    assert not (ready.root / "service.log").exists()
    with service_logs(cfg):
        for i in range(8):
            log.warning("rotation %d", i)
            log.handlers[-1].doRollover()
    assert len(list(ready.root.glob("service.log*"))) == 5
