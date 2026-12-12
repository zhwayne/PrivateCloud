import hashlib
import os
import subprocess
import sys
import tracemalloc
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import bind, referenced, sha
from sqlalchemy import text

from cloud.database import Settings, locked_engine, transaction
from cloud.storage import Storage


def kill(point):
    cfg = Settings.load()
    with locked_engine(cfg) as engine:
        with engine.begin() as conn:
            conn.exec_driver_sql(
                "CREATE TABLE refs(name TEXT PRIMARY KEY,blob TEXT REFERENCES blob(id))"
            )
        service = Storage(cfg.root, engine, bind)
        key = service.create("a", "x", 1, sha(b"x"))

        def stop(*args, **kwargs):
            os._exit(77)

        if point == "write":
            original = os.fsync

            def flush(fd):
                original(fd)
                stop()

            os.fsync = flush
        service.append("a", key, 0, b"x", sha(b"x"))
        if point == "intent":
            os.link = stop
        if point == "linked":
            original_link = os.link

            def link(*args, **kwargs):
                original_link(*args, **kwargs)
                stop()

            os.link = link
        if point == "published":
            service.bind = stop
        service.complete("a", key)
        if point == "committed":
            stop()
        service.change(key, "DELETE FROM refs WHERE blob=:id")
        if point == "deleting":
            service.finish_delete = stop
        if point == "unlinked":
            service.change = stop
        service.collect("a", key, referenced)


@pytest.mark.parametrize(
    "point",
    ["write", "intent", "linked", "published", "committed", "deleting", "unlinked"],
)
def test_crash(ready, point):
    proc = subprocess.run(
        [
            sys.executable,
            "-c",
            f"import sys; sys.path.insert(0,'tests'); from test_recovery import kill; kill('{point}')",
        ],
        check=False,
        timeout=10,
    )
    assert proc.returncode == 77
    with locked_engine(ready) as engine:
        service = Storage(ready.root, engine, bind)
        assert service.reconcile() == []
        assert service.reconcile() == []
        with transaction(engine) as session:
            key = session.scalar(text("SELECT id FROM upload"))
            count = referenced(session, key)
            assert session.execute(text("PRAGMA foreign_key_check")).all() == []
        if point == "write":
            assert not count and service.stage(key).stat().st_size == 0
            service.append("a", key, 0, b"x", sha(b"x"))
        elif point in ("deleting", "unlinked"):
            assert not count and not service.final(key).exists()
            return
        else:
            assert count == 1
        assert service.complete("a", key) == "x"
        with service.read("a", key) as file:
            assert file.read(1) == b"x"


def test_memory(store):
    def upload(index):
        block = bytes([index]) * 1024**2
        digest = hashlib.sha256()
        key = store.create("a", str(index), 32 * len(block))
        for n in range(32):
            digest.update(block)
            store.append("a", key, n * len(block), block, sha(block))
        store.complete("a", key, digest.hexdigest())
        with store.read("a", key) as file:
            assert hashlib.file_digest(file, "sha256").digest() == digest.digest()

    tracemalloc.start()
    try:
        with ThreadPoolExecutor(2) as pool:
            list(pool.map(upload, [1, 2]))
        peak = tracemalloc.get_traced_memory()[1]
        print("peak", peak)
        assert peak < 16 * 1024**2
    finally:
        tracemalloc.stop()
