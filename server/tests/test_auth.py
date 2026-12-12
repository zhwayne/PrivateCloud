import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from cloud.app import create_app
from cloud.auth import COOKIE, create_account
from cloud.database import locked_engine, transaction

ORIGIN = "http://127.0.0.1:8000"
PASSWORD = "isolated_test_password"
BASE = "/api/v1"


@pytest.fixture
def client(ready):
    with locked_engine(ready) as engine:
        create_account(engine, PASSWORD)
        with pytest.raises(RuntimeError):
            create_account(engine, PASSWORD)
    with TestClient(create_app(ready), base_url=ORIGIN) as c:
        yield c


def login(client):
    response = client.post(
        BASE + "/sessions", headers={"origin": ORIGIN}, json={"password": PASSWORD}
    )
    assert response.status_code == 200
    assert "HttpOnly" in response.headers["set-cookie"]
    assert "SameSite=strict" in response.headers["set-cookie"]
    return {"origin": ORIGIN, "x-csrf-token": response.json()["csrf_token"]}


def device(client):
    response = client.post(
        BASE + "/device-sessions", json={"password": PASSWORD, "label": "Test"}
    )
    assert response.status_code == 200
    return response.json()


def test_browser(client):
    path = BASE + "/sessions/current"
    assert client.get(path).status_code == 401
    assert (
        client.post(
            BASE + "/sessions",
            headers={"Origin": "https://evil.invalid"},
            json={"password": PASSWORD},
        ).status_code
        == 403
    )
    assert (
        client.options(path, headers={"Origin": "https://evil.invalid"}).status_code
        == 405
    )
    old = login(client)
    raw = client.cookies[COOKIE]
    headers = login(client)
    assert old != headers
    assert client.get(path).json()["csrf_token"] == headers["x-csrf-token"]
    with transaction(client.app.state.engine) as s:
        rows = s.execute(text("SELECT token,revoked FROM login")).all()
        assert sum(r.revoked is not None for r in rows) == 1
        assert raw not in str(rows)
        assert s.scalar(text("SELECT password FROM account")).startswith("$argon2id$")
    assert client.get(path, headers={"Authorization": "Bearer x"}).status_code == 403
    for bad in [old, {"origin": ORIGIN}, {**headers, "origin": "https://evil.invalid"}]:
        assert client.delete(path, headers=bad).status_code == 403
    assert client.delete(path, headers=headers).status_code == 204
    assert client.get(path).status_code == 401


def test_devices(client):
    path = BASE + "/device-sessions"
    a, b = device(client), device(client)

    def rotate(record):
        return client.post(path + "/refresh", json=record)

    assert rotate({**a, "device_id": b["device_id"]}).status_code == 401
    new = rotate(a).json()
    assert new["device_id"] == a["device_id"]
    assert rotate(a).status_code == 401
    assert (
        client.delete(
            BASE + "/sessions/current",
            headers={"Authorization": "Bearer " + a["access_token"]},
        ).status_code
        == 401
    )
    headers = login(client)
    assert len(client.get(path).json()["items"]) == 2
    assert (
        client.delete(path + "/" + a["device_id"], headers=headers).status_code == 204
    )
    client.cookies.clear()
    assert rotate(new).status_code == 401
    assert rotate(b).status_code == 200


def test_limit(client):
    for status in [401] * 5 + [429]:
        response = client.post(
            BASE + "/sessions", headers={"origin": ORIGIN}, json={"password": "wrong"}
        )
        assert response.status_code == status
    assert response.headers["retry-after"] == "60"


def test_contract(client):
    url = BASE + "/openapi.json"
    assert client.get(url).status_code == 401
    login(client)
    paths = client.get(url).json()["paths"]
    for endpoint in (
        "/nodes",
        "/trash",
        "/node-actions",
        "/uploads",
        "/device-sessions",
        "/status",
        "/nodes/{node}/preview",
        "/nodes/{node}/content",
    ):
        assert BASE + endpoint in paths
    patch = paths[BASE + "/uploads/{upload}"]["patch"]
    assert "application/octet-stream" in patch["requestBody"]["content"]
    assert "204" in patch["responses"]
