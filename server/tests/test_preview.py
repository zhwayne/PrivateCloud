import io
import time

import pytest
from conftest import sha
from PIL import Image
from test_auth import BASE, login
from test_auth import client as client


def png():
    buf = io.BytesIO()
    Image.new("RGB", (2000, 100), "orange").save(buf, "PNG")
    return buf.getvalue()


@pytest.mark.parametrize(
    "data", [png(), b"<svg><image href='https://example.invalid'/></svg>", b"broken"]
)
def test_preview(client, data):
    headers = login(client)
    headers["Idempotency-Key"] = "preview"
    root = client.get(BASE + "/nodes").json()["root_id"]
    path = BASE + "/uploads"
    result = client.post(
        path,
        headers=headers,
        json={
            "name": "sample.png",
            "parent_id": root,
            "size": len(data),
            "sha256": sha(data),
        },
    ).json()
    path += "/" + result["id"]
    assert (
        client.patch(
            path,
            headers={
                **headers,
                "Content-Type": "application/octet-stream",
                "Upload-Offset": "0",
                "Upload-Checksum": sha(data),
            },
            content=data,
        ).status_code
        == 204
    )
    node = client.post(path + "/complete", headers=headers, json={}).json()["node_id"]
    url = BASE + "/nodes/" + node
    assert client.get(url + "/preview").status_code == 202
    for _ in range(100):
        res = client.get(url + "/preview")
        if res.status_code != 202:
            break
        time.sleep(0.03)
    if data.startswith(b"\x89PNG"):
        assert res.status_code == 200
        with Image.open(io.BytesIO(res.content)) as image:
            assert image.format == "JPEG" and image.width == 1600
        imported = client.post(url + "/import", headers={**headers, "If-Match": "1"})
        assert imported.status_code == 200
        assert (
            client.post(url + "/import", headers={**headers, "If-Match": "1"}).json()
            == imported.json()
        )
        store = client.app.state.storage
        (store.root / "cache" / result["id"]).unlink()
        assert client.get(url + "/preview").status_code == 202
        for _ in range(100):
            if client.get(url + "/preview").status_code == 200:
                break
            time.sleep(0.03)
        else:
            pytest.fail("缓存未重建")
    else:
        assert res.status_code == 415
    assert client.get(url + "/content").content == data
    if data.startswith(b"\x89PNG"):
        assert (
            client.delete(url, headers={**headers, "If-Match": "1"}).status_code == 200
        )
        match = {**headers, "If-Match": "2"}
        trash = BASE + "/trash/" + node
        token = client.get(trash + "/scope", headers=match).json()["confirmation"]
        assert (
            client.delete(
                trash, headers={**match, "Confirm-Deletion": token}
            ).status_code
            == 204
        )
        detail = client.get(BASE + "/assets/" + imported.json()["id"]).json()
        assert (
            client.get(
                BASE + "/asset-resources/" + detail["resources"][0]["id"] + "/content"
            ).content
            == data
        )


def test_restart_requeues_once(ready):
    from sqlalchemy import text

    from cloud.database import locked_engine, transaction
    from cloud.drive import bind
    from cloud.media import Previews
    from cloud.storage import Storage

    with locked_engine(ready) as engine:
        storage = Storage(ready.root, engine, bind)
        with transaction(engine, write=True) as s:
            for i in (1, 2):
                key = str(i) * 32
                s.execute(
                    text(
                        "INSERT INTO upload(id,owner,target,size,expires) VALUES(:id,'a','x',0,0)"
                    ),
                    {"id": key},
                )
                s.execute(
                    text("INSERT INTO blob VALUES(:id,0,'','ready')"), {"id": key}
                )
                s.execute(
                    text(
                        "UPDATE preview SET state='running',attempts=:n WHERE blob=:id"
                    ),
                    {"id": key, "n": i},
                )
        previews = Previews(storage)
        previews.worker.shutdown()
        with transaction(engine) as s:
            assert s.scalars(text("SELECT state FROM preview ORDER BY blob")).all() == [
                "pending",
                "failed",
            ]


@pytest.mark.parametrize("timeout", [True, False])
def test_video(client, tmp_path, monkeypatch, timeout):
    import subprocess

    import imageio_ffmpeg

    path = tmp_path / "fixture.mp4"
    subprocess.run(
        [
            imageio_ffmpeg.get_ffmpeg_exe(),
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=160x90:d=0.4",
            "-c:v",
            "libx264",
            str(path),
        ],
        check=True,
    )
    data = path.read_bytes()
    headers = login(client)
    headers["Idempotency-Key"] = "video"
    root = client.get(BASE + "/nodes").json()["root_id"]
    url = BASE + "/uploads"
    result = client.post(
        url,
        headers=headers,
        json={
            "name": "video.mp4",
            "parent_id": root,
            "size": len(data),
            "sha256": sha(data),
        },
    ).json()
    url += "/" + result["id"]
    assert (
        client.patch(
            url,
            headers={
                **headers,
                "Content-Type": "application/octet-stream",
                "Upload-Offset": "0",
                "Upload-Checksum": sha(data),
            },
            content=data,
        ).status_code
        == 204
    )
    node = client.post(url + "/complete", headers=headers, json={}).json()["node_id"]
    if timeout:

        def stall(*args, **kwargs):
            raise subprocess.TimeoutExpired("ffmpeg", 45)

        monkeypatch.setattr(subprocess, "run", stall)
    url = BASE + "/nodes/" + node + "/preview"
    for _ in range(100):
        res = client.get(url)
        if res.status_code != 202:
            break
        time.sleep(0.05)
    if timeout:
        assert res.status_code == 415
        assert client.get(BASE + "/nodes/" + node + "/content").content == data
        return
    assert res.status_code == 200
    assert res.content[4:8] == b"ftyp"
    assert client.get(url, headers={"Range": "bytes=4-7"}).content == b"ftyp"
