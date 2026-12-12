#!/bin/bash
set -euo pipefail
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
mkdir -p "$work/repo/server"
cp -R cloud tests migrations pyproject.toml alembic.ini uv.lock .python-version "$work/repo/server/"
cd "$work/repo/server"
uv sync --locked
unset PC_CERT PC_KEY PC_PORT
export PC_ROOT="$work/root" PC_ENV=test PC_HOST=127.0.0.1
PC_IDENTITY=$(uv run --locked python -m cloud init)
export PC_IDENTITY
uv run --locked alembic upgrade head
uv run --locked alembic upgrade head
uv run --locked pytest -q
uv run --locked ruff check .
uv run --locked python -m compileall -q cloud migrations
for run in 1 2; do
    PC_PORT=$(.venv/bin/python -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
    export PC_PORT
    .venv/bin/python -m cloud serve > "$work/log" 2>&1 &
    pid=$!
    trap 'kill "$pid" 2>/dev/null || true' EXIT
    for _ in {1..100}; do
        grep -q 'Uvicorn running' "$work/log" && break
        sleep 0.1
    done
    grep -q 'Uvicorn running' "$work/log" || { cat "$work/log"; exit 1; }
    url="http://127.0.0.1:$PC_PORT"
    curl --noproxy '*' -fsS "$url/api/v1/health" | grep -Fx '{"status":"ok"}'
    curl --noproxy '*' -sS "$url/SENTINEL?q=SENTINEL" | grep -q not_found
    kill -TERM "$pid"
    wait "$pid" || test "$?" = 143
    trap - EXIT
    grep 'Application shutdown complete' "$work/log"
    if grep -E 'SENTINEL|ERROR' "$work/log"; then exit 1; fi
done
echo "验证目录 $work"
