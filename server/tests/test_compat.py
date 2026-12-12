"""冻结跨实现可读的 v1 样本。随机身份、请求号和时钟不写入仓库。"""

import json
import subprocess
import sys
from pathlib import Path

from conftest import sha
from test_auth import BASE, ORIGIN, PASSWORD
from test_auth import client as client
from test_photos import asset, manifest

from cloud.backup import Manifest
from cloud.drive import folded
from cloud.transfers import Upload


def test_vectors(client):
    name = "Straße e\u0301 云"
    upload = Upload(name=name, parent_id="root", size=5)
    body = json.dumps(upload.model_dump(), sort_keys=True)
    photo = asset(name)
    photo["metadata"] = {"浮点": 1.25, "空": None}
    batch = {**manifest("batch"), "assets": [photo]}
    data = {
        "upload": body,
        "sha256": sha(body.encode()),
        "folded": folded(name),
        "input": batch,
        "manifest": json.dumps(
            Manifest.model_validate(batch).model_dump(mode="json"),
            sort_keys=True,
            allow_nan=False,
        ),
    }

    def record(key, res):
        value = (
            res.json()
            if res.content and "application/json" in res.headers.get("content-type", "")
            else res.text
        )
        if isinstance(value, dict) and "error" in value:
            assert value["error"].pop("request_id") == res.headers["x-request-id"]
        data[key] = [
            res.status_code,
            {
                k: v
                for k, v in res.headers.items()
                if k
                in (
                    "content-type",
                    "upload-offset",
                    "content-range",
                    "accept-ranges",
                    "content-disposition",
                    "x-content-type-options",
                )
            },
            value,
        ]

    record("anonymous", client.get(BASE + "/sessions/current"))
    login = client.post(
        BASE + "/sessions", headers={"Origin": ORIGIN}, json={"password": PASSWORD}
    )
    cookie = login.headers["set-cookie"]
    data["cookie"] = cookie.split("=")[0] + "=<value>;" + cookie.split(";", 1)[1]
    headers = {
        "Origin": ORIGIN,
        "X-CSRF-Token": login.json()["csrf_token"],
        "Idempotency-Key": "sample",
    }
    root = client.get(BASE + "/nodes").json()["root_id"]
    url = BASE + "/uploads"
    params = {**upload.model_dump(), "parent_id": root}
    item = client.post(url, json=params, headers=headers).json()
    data["upload_fields"] = sorted(item)
    record("conflict", client.post(url, json={**params, "size": 6}, headers=headers))
    path = url + "/" + item["id"]
    missing = client.patch(
        path,
        headers={
            **headers,
            "Upload-Offset": "0",
            "Upload-Checksum": sha(b"abcde"),
            "Content-Type": "application/octet-stream",
        },
        content=iter([b"abcde"]),
    )
    assert (
        missing.status_code == 411
        and missing.json()["error"]["code"] == "request_failed"
    )
    record(
        "stream",
        client.patch(
            path,
            headers={
                **headers,
                "Content-Type": "application/octet-stream",
                "Upload-Offset": "0",
                "Content-Length": "5",
                "Upload-Checksum": sha(b"abcde"),
            },
            content=iter([b"ab", b"cde"]),
        ),
    )
    result = client.post(
        path + "/complete", headers=headers, json={"sha256": sha(b"abcde")}
    ).json()
    data["complete_fields"] = sorted(result)
    content = BASE + "/nodes/" + result["node_id"] + "/content"
    for spec in ("1-3", "5-"):
        record(spec, client.get(content, headers={"Range": "bytes=" + spec}))
    fixture = Path(__file__).with_name("v1.json")
    assert data == json.loads(fixture.read_text())


def test_cli(ready):
    for args, status in [
        (["inspect"], 0),
        (["init"], 1),
        (["relink", "unknown"], 1),
        (["restore"], 2),
    ]:
        result = subprocess.run(
            [sys.executable, "-m", "cloud", *args], check=False, capture_output=True
        )
        assert result.returncode == status and not result.stdout
