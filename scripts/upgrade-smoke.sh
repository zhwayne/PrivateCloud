#!/bin/bash
# 只处理本脚本新建的测试卷。0006 尚无备份 CLI，因此用停服后的完整测试根作回退样本。
set -euo pipefail
cd "$(dirname "$0")/.."
repo=$PWD
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
echo "隔离目录 $work"
mkdir "$work/old"
git archive 2cd24f0 server | tar -xf - -C "$work/old"
unset PC_ROOT PC_IDENTITY PC_PORT PC_HOST PC_KEY PC_CERT
export PC_ENV=test PC_ROOT="$work/source"
cd "$work/old/server"
uv sync --locked
PC_IDENTITY=$(uv run --locked python -m cloud init)
export PC_IDENTITY
uv run --locked alembic upgrade head
PYTHONPATH=tests .venv/bin/python - <<'PY'
from cloud.database import Settings,locked_engine
from cloud.app import create_app
from cloud.auth import create_account
from fastapi.testclient import TestClient
from test_auth import ORIGIN,PASSWORD
from test_photos import api,manifest,asset,collection,membership,upload,B
cfg=Settings.load()
with locked_engine(cfg) as engine:
    create_account(engine,PASSWORD)
with TestClient(create_app(cfg),base_url=ORIGIN) as client:
    call=api(client)
    batch=call(B,{**manifest("upgrade"),"assets":[asset()],"collections":[collection("A")],"members":[membership("A","L")]})
    for slot in batch["slots"]:
        upload(call,batch["id"],slot)
    call(B+"/"+batch["id"]+"/complete",{})
PY
cp -R "$PC_ROOT" "$work/snapshot"
verify_sample(){
    PYTHONPATH=tests .venv/bin/python - "$1" <<'PY'
import sys
from fastapi.testclient import TestClient
from sqlalchemy import text
from cloud.app import create_app
from cloud.database import Settings,locked_engine
from test_auth import ORIGIN,BASE,login
cfg=Settings.load()
with locked_engine(cfg) as engine,engine.connect() as conn:
    assert conn.scalar(text("SELECT version_num FROM alembic_version"))==sys.argv[1]
    assert conn.scalar(text("PRAGMA integrity_check"))=="ok"
    assert not conn.execute(text("PRAGMA foreign_key_check")).first()
with TestClient(create_app(cfg),base_url=ORIGIN) as client:
    login(client)
    items=client.get(BASE+"/assets").json()["items"]
    assert len(items)==1
    detail=client.get(BASE+"/assets/"+items[0]["id"]).json()
    assert len(detail["albums"])==1 and len(detail["resources"])==2
    for r in detail["resources"]:
        assert client.get(BASE+"/asset-resources/"+r["id"]+"/content").content==r["role"].encode()
    print(sys.argv[1],"原件和成员核对通过")
PY
}
verify_sample 0006
cd "$repo/server"
uv run --locked alembic upgrade head
uv run --locked alembic upgrade head
verify_sample 0007
# 保留已升级的目录不变，模拟切换到新恢复目录。
export PC_ROOT="$work/reverted"
cp -R "$work/snapshot" "$PC_ROOT"
cd "$work/old/server"
verify_sample 0006
