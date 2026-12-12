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
