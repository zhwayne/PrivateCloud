from time import perf_counter

import pytest
from conftest import sha
from fastapi.testclient import TestClient
from test_auth import BASE, COOKIE, ORIGIN, PASSWORD, device, login
from test_photos import B, api, asset, collection, manifest, membership, upload

from cloud.app import create_app
from cloud.auth import create_account
from cloud.database import locked_engine
from cloud.operations import backup, inspect, relink, restore, verify_backup
from cloud.storage import StorageError


def test_restore(ready, tmp_path):
    folder = tmp_path.resolve() / "backup"
    with locked_engine(ready) as engine:
        create_account(engine, PASSWORD)
    with TestClient(create_app(ready), base_url=ORIGIN) as client:
        old = device(client)
        call = api(client)
        record = call(
            B,
            {
                **manifest("round"),
                "assets": [asset(), asset("R", "raw", ("raw", "photo"))],
                "collections": [
                    collection("T", None, "folder"),
                    collection("J", "T", "folder"),
                    collection("X", "J"),
                    collection("Y"),
                ],
                "members": [
                    membership("X", "L"),
                    membership("Y", "L"),
                    membership("X", "R"),
                ],
            },
        )
        for slot in record["slots"]:
            upload(call, record["id"], slot)
        call(B + "/" + record["id"] + "/complete", {})
        before = call("/assets")["items"]
        albums = call("/albums")["items"]
        headers = login(client)
        cookie = client.cookies[COOKIE]
        root = client.get(BASE + "/nodes").json()["root_id"]

        def start(name):
            return client.post(
                BASE + "/uploads",
                headers={**headers, "Idempotency-Key": name},
                json={
                    "parent_id": root,
                    "name": name,
                    "size": 4,
                    "sha256": sha(b"abcd"),
                },
            ).json()["id"]

        def send(c, h, key, offset, data):
            assert (
                c.patch(
                    BASE + "/uploads/" + key,
                    headers={
                        **h,
                        "Content-Type": "application/octet-stream",
                        "Upload-Offset": str(offset),
                        "Upload-Checksum": sha(data),
                    },
                    content=data,
                ).status_code
                == 204
            )

        finished = start("finished")
        send(client, headers, finished, 0, b"abcd")
        node = client.post(
            BASE + "/uploads/" + finished + "/complete",
            headers={**headers, "Idempotency-Key": "finish"},
            json={},
        ).json()["node_id"]
        assert (
            client.delete(
                BASE + "/nodes/" + node, headers={**headers, "If-Match": "1"}
            ).status_code
            == 200
        )
        partial = start("partial")
        send(client, headers, partial, 0, b"ab")
        with pytest.raises(BlockingIOError):
            backup(ready, folder)
    doc = backup(ready, folder)
    assert len(doc["files"]) == 6
    with pytest.raises(FileExistsError):
        backup(ready, folder)
    # 临时源目录移走后恢复，只保留副本路径，任何依赖旧根的读操作都会失败。
    ready.root.rename(ready.root.with_name("disconnected"))
    start_time = perf_counter()
    cfg = restore(folder, ready.root, "test")
    print("restore_seconds", perf_counter() - start_time)
    assert cfg.identity != ready.identity and not inspect(cfg)
    code = relink(cfg, old["device_id"])
    with TestClient(create_app(cfg), base_url=ORIGIN) as c:
        assert (
            c.get(
                BASE + "/status", headers={"Cookie": COOKIE + "=" + cookie}
            ).status_code
            == 401
        )
        assert c.post(BASE + "/device-sessions/refresh", json=old).status_code == 401
        payload = {"device_id": old["device_id"], "refresh_token": code}
        assert (
            c.post(BASE + "/device-sessions/refresh", json=payload).status_code == 200
        )
        assert (
            c.post(BASE + "/device-sessions/refresh", json=payload).status_code == 401
        )
        h = login(c)
        assert c.get(BASE + "/assets").json()["items"] == before
        assert c.get(BASE + "/albums").json()["items"] == albums
        members = 0
        for a in before:
            detail = c.get(BASE + "/assets/" + a["id"]).json()
            members += len(detail["albums"])
            for r in detail["resources"]:
                raw = c.get(BASE + "/asset-resources/" + r["id"] + "/content").content
                assert sha(raw) == r["sha256"]
        assert members == 3
        assert c.get(BASE + "/trash").json()["items"][0]["id"] == node
        assert (
            c.post(
                BASE + "/trash/" + node + "/restore", headers={**h, "If-Match": "2"}
            ).status_code
            == 200
        )
        assert c.get(BASE + "/nodes/" + node + "/content").content == b"abcd"
        send(c, h, partial, 2, b"cd")
        result = c.post(
            BASE + "/uploads/" + partial + "/complete",
            headers={**h, "Idempotency-Key": "resume"},
            json={},
        )
        assert result.json()["sha256"] == sha(b"abcd")
    assert not inspect(cfg)
    # 等长损坏不能被长度检查漏过，恢复失败也不能写入新根。
    target = tmp_path.resolve() / "reject"
    (folder / finished).write_bytes(b"abce")
    with pytest.raises(StorageError):
        restore(folder, target, "test")
    assert not target.exists()


def test_reject_partial_and_keep_previous(ready, tmp_path, monkeypatch):
    root = tmp_path.resolve()
    previous = root / "previous"
    backup(ready, previous)
    second = root / "second"

    def fail(*args, **kwargs):
        raise OSError("failed sync")

    with monkeypatch.context() as patch:
        patch.setattr("cloud.operations.sync_dir", fail)
        with pytest.raises(OSError):
            backup(ready, second)
    assert not (second / "COMPLETE").exists()
    with pytest.raises(FileNotFoundError):
        verify_backup(second)
    assert verify_backup(previous)["files"] == []
    with pytest.raises(RuntimeError):
        restore(previous, root / "wrong", "dev")
    (previous / "snapshot.sqlite").write_bytes(b"bad")
    with pytest.raises(RuntimeError):
        verify_backup(previous)
