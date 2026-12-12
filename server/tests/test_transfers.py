from conftest import sha
from test_auth import BASE, device, login
from test_auth import client as client


def test_transfer(client):
    headers = login(client)
    root = client.get(BASE + "/nodes").json()["root_id"]
    headers["Idempotency-Key"] = "one"
    dest = {"parent_id": root, "name": "一.html"}
    body = {**dest, "size": 5}
    url = BASE + "/uploads"
    first = client.post(url, json=body, headers=headers).json()
    assert client.post(url, json=body, headers=headers).json() == first
    assert client.get(url).json()["items"] == [first]
    path = url + "/" + first["id"]

    def append(data, offset):
        return client.patch(
            path,
            headers={
                **headers,
                "Upload-Checksum": sha(data),
                "Upload-Offset": str(offset),
                "Content-Type": "application/octet-stream",
            },
            content=data,
        )

    assert append(b"ab", 0).status_code == 204
    assert append(b"ab", 0).headers["Upload-Offset"] == "2"
    assert client.get(path).json()["offset"] == 2
    assert append(b"cde", 2).status_code == 204
    assert client.post(path + "/complete", json={}, headers=headers).status_code == 422
    headers["Idempotency-Key"] = "two"
    finish = {"sha256": sha(b"abcde")}
    completed = client.post(path + "/complete", json=finish, headers=headers)
    assert completed.status_code == 200
    assert (
        client.post(path + "/complete", json=finish, headers=headers).json()
        == completed.json()
    )
    content = BASE + "/nodes/" + completed.json()["node_id"] + "/content"
    res = client.get(content)
    assert res.content == b"abcde"
    assert res.headers["content-disposition"].startswith("attachment")
    assert res.headers["x-content-type-options"] == "nosniff"
    assert client.get(content, headers={"Range": "bytes=1-3"}).content == b"bcd"
    assert client.get(content, headers={"Range": "bytes=-2"}).content == b"de"
    assert client.get(content, headers={"Range": "bytes=5-"}).status_code == 416
    assert (
        client.get(
            content, headers={"Range": "bytes=3-", "If-Range": "other"}
        ).status_code
        == 200
    )
    headers["Idempotency-Key"] = "other"
    other = client.post(
        url, json={**dest, "size": 0, "sha256": sha(b"")}, headers=headers
    ).json()
    path = url + "/" + other["id"]
    assert client.post(path + "/complete", json={}, headers=headers).status_code == 409
    assert (
        client.post(
            path + "/retarget", json={**dest, "name": "new"}, headers=headers
        ).status_code
        == 200
    )
    assert client.post(path + "/complete", json={}, headers=headers).status_code == 200


def test_isolation(client):
    a, b = device(client), device(client)

    def auth(d):
        return {
            "Authorization": "Bearer " + d["access_token"],
            "Idempotency-Key": "same",
        }

    root = client.get(BASE + "/nodes", headers=auth(a)).json()["root_id"]
    url = BASE + "/uploads"
    item = client.post(
        url, headers=auth(a), json={"parent_id": root, "name": "x", "size": 1}
    ).json()
    path = url + "/" + item["id"]
    assert client.get(path, headers=auth(b)).status_code == 404
    assert client.delete(path, headers=auth(b)).status_code == 404
    assert client.get(url, headers=auth(b)).json()["items"] == []
    assert client.delete(path, headers=auth(a)).status_code == 204


def test_expired_and_completed(client):
    headers = login(client)
    headers["Idempotency-Key"] = "expiry"
    root = client.get(BASE + "/nodes").json()["root_id"]
    url = BASE + "/uploads"

    def create(name):
        headers["Idempotency-Key"] = name
        return client.post(
            url,
            json={"parent_id": root, "name": name, "size": 0, "sha256": sha(b"")},
            headers=headers,
        ).json()["id"]

    key = create("finished")
    assert (
        client.post(url + "/" + key + "/complete", headers=headers, json={}).status_code
        == 200
    )
    other = create("expired")
    store = client.app.state.storage
    for k in (key, other):
        store.change(k, "UPDATE upload SET expires=0 WHERE id=:id")
    assert client.get(url + "/" + key).json()["state"] == "completed"
    assert client.get(url + "/" + other).status_code == 410
    assert client.get(url).json()["items"] == []


def test_purge_shared_bytes(client):
    h = login(client)
    h.update({"Idempotency-Key": "file", "If-Match": "1"})
    nodes = BASE + "/nodes"
    root = client.get(nodes).json()["root_id"]
    row = client.post(
        BASE + "/uploads",
        headers=h,
        json={"parent_id": root, "name": "a", "size": 0, "sha256": sha(b"")},
    ).json()
    key = row["id"]
    a = client.post(BASE + "/uploads/" + key + "/complete", headers=h, json={}).json()[
        "node_id"
    ]
    b = client.post(
        nodes + "/" + a + "/copies", headers=h, json={"parent_id": root, "name": "b"}
    ).json()["id"]
    for node in (a, b):
        if node == b:
            assert client.get(nodes + "/" + b + "/content").status_code == 200
        assert client.delete(nodes + "/" + node, headers=h).status_code == 200
        path = BASE + "/trash/" + node
        version = {**h, "If-Match": "2"}
        token = client.get(path + "/scope", headers=version).json()["confirmation"]
        assert (
            client.delete(
                path, headers={**version, "Confirm-Deletion": token}
            ).status_code
            == 204
        )
        assert client.app.state.storage.final(key).exists() == (node == a)
