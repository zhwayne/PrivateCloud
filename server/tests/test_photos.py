from uuid import uuid4

from conftest import sha
from test_auth import BASE, device
from test_auth import client as client


def manifest(batch, seq=0):
    return {
        "batch_id": batch,
        "epoch": "first",
        "base_sequence": seq,
        "access": "full",
        "enumerated": True,
        "assets_enumerated": True,
        "final_page": True,
        "unread": 0,
        "failures": 0,
    }


def resource(role, data=None):
    raw = data or role.encode()
    return {
        "role": role,
        "key": role,
        "name": role + ".bin",
        "media_type": "application/octet-stream",
        "size": len(raw),
        "sha256": sha(raw),
    }


def asset(local="L", kind="live", roles=("photo", "pairedVideo")):
    return {
        "local_id": local,
        "kind": kind,
        "resources": [resource(r) for r in roles],
        "version": 1,
        "taken": "2024-05-05T10:00:00+08:00",
        "metadata": {"favorite": True},
    }


def collection(local, parent=None, kind="album"):
    return {"local_id": local, "parent": parent, "title": local, "kind": kind}


def membership(album, local):
    return {"album": album, "asset": local}


def api(client):
    headers = {"Authorization": "Bearer " + device(client)["access_token"]}

    def request(path, body=None, method=None, status=200, version=1, **kwargs):
        response = client.request(
            method or ("GET" if body is None else "POST"),
            BASE + path,
            json=body,
            headers={
                **headers,
                "If-Match": str(version),
                "Idempotency-Key": uuid4().hex,
                **kwargs.pop("headers", {}),
            },
            **kwargs,
        )
        assert response.status_code == status, response.text
        return (
            response.json()
            if response.content
            and response.headers.get("content-type") == "application/json"
            else response.content
        )

    return request


B = "/backup-batches"


def upload(call, batch, slot, data=None):
    remote = call(B + "/" + batch + "/slots/" + slot["id"], {}, method="POST")
    raw = data or slot["resource_key"].encode()
    url = "/uploads/" + remote["id"]
    call(
        url,
        method="PATCH",
        status=204,
        content=raw,
        headers={
            "Content-Type": "application/octet-stream",
            "Upload-Offset": "0",
            "Upload-Checksum": sha(raw),
        },
    )
    assert call(url + "/complete", {})["resource_id"] == slot["id"]


def test_source(client):
    a, b = api(client), api(client)
    body = manifest("a")
    body.update(
        assets=[asset(), asset("R", "raw", ("raw", "photo"))],
        collections=[
            collection("X", "J"),
            collection("Y"),
            collection("J", "T", "folder"),
            collection("T", None, "folder"),
        ],
        members=[membership("X", "L"), membership("Y", "L"), membership("X", "R")],
    )
    batch = a(B, body)
    assert len(batch["slots"]) == 4
    assert a(B, body) == batch
    a(B, {**body, "unread": 1}, status=409)
    path = B + "/" + batch["id"]
    b(path, status=404)
    for slot in batch["slots"]:
        if slot["resource_key"] != "pairedVideo":
            upload(a, batch["id"], slot)
        else:
            video = slot
    a(path + "/complete", {}, status=409)
    assert a("/assets")["items"] == []
    a("/asset-resources/" + batch["slots"][0]["id"] + "/content", status=404)
    upload(a, batch["id"], video)
    assert a(path + "/complete", {})["sequence"] == 1
    assert a(path + "/complete", {})["sequence"] == 1
    assert a("/backup-state?epoch=first")["coverage_complete"]
    assets = a("/assets")["items"]
    assert len(assets) == 2
    live = next(row for row in assets if row["kind"] == "live")
    detail = "/assets/" + live["id"]
    assert len(a(detail)["albums"]) == 2
    assert a(detail)["metadata"]["original_time"].endswith("+08:00")
    x = next(row for row in a("/albums")["items"] if row["title"] == "X")
    a("/albums/" + x["id"], {"title": "edit"}, "PATCH", 403)
    z = a("/albums", {"title": "Z"})
    target = "/albums/" + z["id"] + "/assets/" + live["id"]
    a(target, {"position": 0}, "PUT")
    a(target, {"position": 2}, "PUT", 412)
    a(detail, {"favorite": True}, "PATCH")
    move = {
        **manifest("b", 1),
        "collections": [
            {**collection("X", "T"), "title": "new"},
            {**collection("Y"), "removed": True},
        ],
        "members": [{**membership("X", "R"), "removed": True}],
        "assets": [
            {
                **asset(),
                "resources": [],
                "removed": True,
                "metadata": {"favorite": False},
            }
        ],
    }
    change = a(B, move)
    assert change["slots"] == []
    a(B + "/" + change["id"] + "/complete", {})
    info = a(detail)
    assert info["removed"] and info["favorite"] and not info["metadata"]["favorite"]
    assert z["id"] in info["albums"]
    assert len(a("/assets?album=" + x["id"])["items"]) == 1
    assert a(path)["manifest"]["collections"][0]["title"] == "X"
    for res in info["resources"]:
        assert a("/asset-resources/" + res["id"] + "/content") == res["role"].encode()
    a(B, manifest("stale"), status=409)
    other = b(B, {**manifest("a"), "assets": [asset()]})
    assert len(other["slots"]) == 2
    for slot in other["slots"]:
        upload(b, other["id"], slot)
    b(B + "/" + other["id"] + "/complete", {})
    assert len(a("/assets")["items"]) == 3
    a("/albums/" + z["id"], method="DELETE", version=2, status=204)
    assert len(a(detail)["resources"]) == 2


def test_independent_scan(client):
    call = api(client)
    call(B, {**manifest("bad"), "assets": [asset(roles=("photo",))]}, status=422)
    item = asset("solo", "photo", ("photo",))
    partial = {**manifest("one"), "access": "limited", "assets": [item]}
    batch = call(B, partial)
    upload(call, batch["id"], batch["slots"][0])
    assert not call(B + "/" + batch["id"] + "/complete", {})["coverage_complete"]
    call(
        B,
        {
            **partial,
            "base_sequence": 1,
            "batch_id": "delete",
            "assets": [{**item, "removed": True}],
        },
        status=422,
    )
    retry = call(
        B, {**manifest("two", 1), "enumerated": False, "failures": 1, "assets": [item]}
    )
    assert retry["slots"] == []
    assert not call(B + "/" + retry["id"] + "/complete", {})["coverage_complete"]
    item["version"] = 2
    item["resources"].append(resource("adjustment"))
    update = call(B, {**manifest("three", 2), "assets": [item]})
    assert len(update["slots"]) == 1
    upload(call, update["id"], update["slots"][0])
    assert call(B + "/" + update["id"] + "/complete", {})["coverage_complete"]
    entries = call("/assets")["items"]
    assert len(entries) == 1 and entries[0]["version"] == 2
    assert len(call("/assets/" + entries[0]["id"])["resources"]) == 3


def test_cycles(client):
    call = api(client)
    batch = call(
        B,
        {
            **manifest("cycle"),
            "collections": [
                collection("p", "q", "folder"),
                collection("q", "p", "folder"),
            ],
        },
    )
    call(B + "/" + batch["id"] + "/complete", {}, status=409)
    assert call("/album-folders")["items"] == []
    p = call("/album-folders", {"title": "p"})
    q = call("/album-folders", {"title": "q", "parent": p["id"]})
    call("/album-folders/" + p["id"], {"title": "p", "parent": q["id"]}, "PATCH", 409)
    call("/album-folders/" + p["id"], method="DELETE", status=409)


def test_partial_round_and_metadata(client):
    call = api(client)
    for i, flags in enumerate(
        [{"assets_enumerated": False}, {"final_page": False}, {"unread": 1}]
    ):
        row = call(B, {**manifest(str(i), i), **flags})
        assert not call(B + "/" + row["id"] + "/complete", {})["coverage_complete"]
