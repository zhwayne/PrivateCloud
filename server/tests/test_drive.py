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
