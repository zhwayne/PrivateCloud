import errno
from concurrent.futures import ThreadPoolExecutor

import pytest
from conftest import bind, referenced, sha, upgrade
from sqlalchemy import text

from cloud.database import locked_engine, transaction
from cloud.storage import MAX_CHUNK, StorageError, TargetConflict


def test_upgrade(volume):
    upgrade("0001")
    upgrade()
    with locked_engine(volume) as engine, transaction(engine) as session:
        assert session.execute(text("PRAGMA foreign_key_check")).all() == []


def test_empty(store):
    key = store.create("a", "x", 0)
    with pytest.raises(StorageError, match="incomplete"):
        store.complete("a", key)
    assert store.complete("a", key, sha(b"")) == "x"
    assert store.complete("a", key, sha(b"")) == "x"
    with store.read("a", key) as file:
        assert file.read(1) == b""
    with pytest.raises(StorageError, match="not_found"):
        store.read("b", key)
    assert not store.collect("a", key, referenced)


def test_concurrent(store):
    key = store.create("a", "x", 4)

    def send(_):
        try:
            return store.append("a", key, 0, b"abc", sha(b"abc"))
        except StorageError as exc:
            return exc.code

    with ThreadPoolExecutor(2) as pool:
        assert set(pool.map(send, range(2))) == {3, "offset_conflict"}
    with pytest.raises(StorageError, match="checksum"):
        store.append("a", key, 3, b"d", sha(b"x"))
    assert store.status("a", key)["offset"] == 3
    store.append("a", key, 3, b"d", sha(b"d"))
    with pytest.raises(StorageError, match="checksum"):
        store.complete("a", key, sha(b"1234"))
    store.complete("a", key, sha(b"abcd"))
    assert store.reconcile() == []


def test_prefix(store):
    key = store.create("a", "x", 4)
    store.append("a", key, 0, b"abc", sha(b"abc"))
    path = store.stage(key)
    path.write_bytes(b"abcX")
    assert not store.reconcile()
    assert path.stat().st_size == 3
    path.write_bytes(b"xbc")
    assert (key, "corrupt") in store.reconcile()
    with pytest.raises(StorageError, match="corrupt"):
        store.append("a", key, 3, b"d", sha(b"d"))


def test_conflict(store):
    key = store.create("a", "taken", 0, sha(b""))
    with pytest.raises(TargetConflict):
        store.complete("a", key)
    assert store.reconcile() == [(key, "conflict")]
    store.retarget("a", key, "free")
    assert not store.reconcile()
    assert store.complete("a", key) == "free"


def test_rollback(store):
    key = store.create("a", "x", 0, sha(b""))

    def fail(session, row):
        bind(session, row)
        raise OSError(errno.ENOSPC, "full")

    store.bind = fail
    with pytest.raises(OSError):
        store.complete("a", key)
    with transaction(store.engine) as session:
        for table in ("refs", "blob"):
            assert session.scalar(text(f"SELECT count(*) FROM {table}")) == 0
    store.bind = bind
    assert not store.reconcile()
    assert store.complete("a", key) == "x"


@pytest.mark.parametrize("damage", ["lost", "corrupt"])
def test_damage(store, damage):
    key = store.create("a", "x", 1, sha(b"a"))
    store.append("a", key, 0, b"a", sha(b"a"))
    store.complete("a", key)
    orphan = store.stage("f" * 32)
    orphan.write_bytes(b"unclaimed")
    if damage == "lost":
        store.final(key).unlink()
    else:
        store.final(key).write_bytes(b"b")
    issues = store.reconcile()
    assert len(issues) == 2 and orphan.exists()
    with pytest.raises(StorageError, match="unavailable"):
        store.read("a", key)
    with transaction(store.engine) as session:
        assert referenced(session, key) == 1


def test_limits(store, monkeypatch):
    key = store.create("a", "x", MAX_CHUNK + 1)
    with pytest.raises(StorageError, match="size"):
        store.append("a", key, 0, b"x" * (MAX_CHUNK + 1), "")

    def full(fd):
        raise OSError(errno.ENOSPC, "full")

    with monkeypatch.context() as patch:
        patch.setattr("os.fsync", full)
        with pytest.raises(OSError):
            store.append("a", key, 0, b"a", sha(b"a"))
    assert store.status("a", key)["offset"] == 0
    assert not store.reconcile()
    store.cancel("a", key)
    assert store.reconcile() == [(key, "unclaimed")]


def test_collision(store):
    key = store.create("a", "x", 0, sha(b""))
    path = store.final(key, create=True)
    path.write_bytes(b"unknown")
    with pytest.raises(StorageError):
        store.complete("a", key)
    assert store.reconcile()
    assert path.read_bytes() == b"unknown"
    with pytest.raises(StorageError):
        store.read("a", key)


def test_expiry(store):
    key = store.create("a", "x", 0)
    store.change(key, "UPDATE upload SET expires=0 WHERE id=:id")
    assert (key, "expired") in store.reconcile()
    assert store.status("a", key)["state"] == "expired"
    assert store.stage(key).exists()


def test_changed_before_publish(store):
    key = store.create("a", "x", 1)
    store.append("a", key, 0, b"a", sha(b"a"))
    store.stage(key).write_bytes(b"b")
    with pytest.raises(StorageError, match="checksum"):
        store.complete("a", key, sha(b"a"))
    assert not store.final(key).exists()


def test_directory_replacement(store):
    key = store.create("a", "x", 0, sha(b""))
    store.complete("a", key)
    path = store.final(key)
    original = path.parent
    moved = original.with_name("moved")
    original.rename(moved)
    original.symlink_to(moved)
    with pytest.raises(StorageError):
        store.read("a", key)
    with pytest.raises(StorageError):
        store.finish_delete(key)
    assert (moved / key).exists()
    stage = store.root / "staging"
    stage.rename(store.root / "saved")
    stage.symlink_to(moved)
    with pytest.raises(StorageError):
        store.create("a", "unsafe", 1)
    assert len(list(moved.iterdir())) == 1
