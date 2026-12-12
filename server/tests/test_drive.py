from sqlalchemy import text
from test_auth import BASE, login
from test_auth import client as client

from cloud.database import transaction


def test_tree(client):
    h = login(client)
    nodes = BASE + "/nodes"
    root = client.get(nodes).json()["root_id"]

    def create(name, key, parent=root):
        return client.post(
            nodes,
            headers={**h, "Idempotency-Key": key},
            json={"parent_id": parent, "name": name},
        )

    a = create("A", "a").json()["id"]
    assert create("A", "a").json()["id"] == a
    assert create("B", "a").status_code == 409
    assert create("a", "b").status_code == 409
    assert create("../x", "c").status_code == 422
    b = create("B", "b", a).json()["id"]
    v = {**h, "If-Match": "1"}
    assert (
        client.patch(nodes + "/" + a, headers=v, json={"parent_id": b}).status_code
        == 409
    )
    assert (
        client.patch(
            nodes + "/" + b, headers={**h, "If-Match": "2"}, json={"name": "X"}
        ).status_code
        == 412
    )
    assert (
        client.patch(nodes + "/" + b, headers=v, json={"name": "C"}).status_code == 200
    )
    copied = client.post(
        nodes + "/" + a + "/copies",
        headers={**v, "Idempotency-Key": "copy"},
        json={"parent_id": root, "name": "Copy"},
    )
    assert copied.status_code == 200
    assert len(client.get(nodes, params={"q": "C"}).json()["items"]) == 3
    response = client.get(nodes, params={"limit": 1, "sort": "size"}).json()
    cursor = response["next_cursor"]
    assert cursor
    assert client.get(nodes, params={"cursor": cursor}).status_code == 409
    assert (
        len(
            client.get(nodes, params={"cursor": cursor, "sort": "size"}).json()["items"]
        )
        == 1
    )
    assert client.delete(nodes + "/" + a, headers=v).status_code == 200
    assert client.get(nodes + "/" + b).status_code == 404
    assert len(client.get(nodes, params={"q": "C"}).json()["items"]) == 2
    assert client.get(BASE + "/trash").json()["items"][0]["id"] == a
    assert (
        client.post(
            BASE + "/trash/" + a + "/restore", headers={**h, "If-Match": "2"}
        ).status_code
        == 200
    )
    assert client.get(nodes + "/" + b).status_code == 200
    with transaction(client.app.state.engine, write=True) as s:
        s.execute(text("INSERT INTO account VALUES('other','disabled')"))
    assert client.get(nodes + "/other").status_code == 404
    assert create("x", "x", "other").status_code == 404


def test_batch_and_purge(client):
    h = login(client)
    nodes = BASE + "/nodes"
    root = client.get(nodes).json()["root_id"]

    def create(name, parent):
        return client.post(
            nodes,
            headers={**h, "Idempotency-Key": name},
            json={"parent_id": parent, "name": name},
        ).json()["id"]

    a = create("a", root)
    create("child", a)
    h["Idempotency-Key"] = "batch"
    items = [
        {
            "action": "copy",
            "node": a,
            "revision": 1,
            "destination": {"name": "copy", "parent_id": root},
        },
        {"action": "trash", "node": "absent", "revision": 1},
    ]

    def send():
        return client.post(BASE + "/node-actions", headers=h, json={"items": items})

    result = send().json()
    assert [r["status"] for r in result["items"]] == [200, 404]
    assert send().json() == result
    items.pop()
    assert send().status_code == 409
    assert len(client.get(nodes).json()["items"]) == 2
    client.delete(nodes + "/" + a, headers={**h, "If-Match": "1"})
    h["If-Match"] = "2"
    path = BASE + "/trash/" + a
    scope = client.get(path + "/scope", headers=h).json()
    assert scope["count"] == 2
    assert (
        client.delete(path, headers={**h, "Confirm-Deletion": "wrong"}).status_code
        == 412
    )
    assert (
        client.delete(
            path, headers={**h, "Confirm-Deletion": scope["confirmation"]}
        ).status_code
        == 204
    )
    assert len(client.get(nodes, params={"q": "child"}).json()["items"]) == 1


def test_interrupted_batch(client, monkeypatch):
    from cloud import drive

    h = login(client)
    h["Idempotency-Key"] = "interrupted"
    nodes = BASE + "/nodes"
    root = client.get(nodes).json()["root_id"]
    source = client.post(
        nodes, headers=h, json={"name": "source", "parent_id": root}
    ).json()["id"]
    original = drive.apply_item

    def interrupt(s, user, item):
        if item.destination.name == "second":
            raise RuntimeError("模拟第二项事务中断")
        return original(s, user, item)

    body = {
        "items": [
            {
                "node": source,
                "action": "copy",
                "revision": 1,
                "destination": {"name": name, "parent_id": root},
            }
            for name in ("first", "second")
        ]
    }
    with monkeypatch.context() as patch:
        patch.setattr(drive, "apply_item", interrupt)
        assert (
            client.post(BASE + "/node-actions", headers=h, json=body).status_code == 500
        )
    assert len(client.get(nodes).json()["items"]) == 2
    result = client.post(BASE + "/node-actions", headers=h, json=body).json()
    assert [r["status"] for r in result["items"]] == [200, 200]
    assert len(client.get(nodes).json()["items"]) == 3


def test_other_owner(client):
    from cloud.auth import digest

    # 独立测试主体只存在于临时库，生产入口仍禁止注册第二个账户。
    h = login(client)
    h["Idempotency-Key"] = "cross"
    nodes = BASE + "/nodes"
    root = client.get(nodes).json()["root_id"]
    private = client.post(
        nodes, headers=h, json={"name": "secret", "parent_id": root}
    ).json()["id"]
    with transaction(client.app.state.engine, write=True) as s:
        s.execute(text("INSERT INTO account VALUES('second','disabled')"))
        s.execute(
            text(
                "INSERT INTO login(token,owner,device,expires) VALUES(:token,'second','second',unixepoch()+60)"
            ),
            {"token": digest("isolated")},
        )
    client.cookies.clear()
    other = {"Authorization": "Bearer isolated", "Idempotency-Key": "cross"}
    assert client.get(nodes, headers=other).json()["items"] == []
    for suffix in ("", "/content", "/preview"):
        assert (
            client.get(nodes + "/" + private + suffix, headers=other).status_code == 404
        )
    result = client.post(
        BASE + "/node-actions",
        headers=other,
        json={"items": [{"node": private, "action": "trash", "revision": 1}]},
    )
    assert result.json()["items"][0]["status"] == 404
    assert (
        client.post(
            BASE + "/uploads",
            headers=other,
            json={"parent_id": private, "name": "x", "size": 1},
        ).status_code
        == 404
    )
