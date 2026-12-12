#!/bin/bash
# 在独立临时副本验证两个锁文件、迁移、HTTPS 和浏览器，不复用开发数据根。
set -euo pipefail
cd "$(dirname "$0")/.."
unset PC_ROOT PC_ENV PC_IDENTITY PC_HOST PC_PORT PC_KEY PC_CERT
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
echo "验证副本 $work"
mkdir -p "$work/server" "$work/web"
for f in cloud migrations tests pyproject.toml uv.lock .python-version alembic.ini tls_smoke.py; do
    cp -R "server/$f" "$work/server/"
done
for f in src tests package.json package-lock.json index.html tsconfig.json playwright.config.ts vite.config.ts; do
    cp -R "web/$f" "$work/web/"
done
cd "$work/web"
npm ci --no-fund --no-audit
npm test
npm run build
cd ../server
uv sync --locked
uv run --locked ruff check . ../web/tests/serve.py
uv run --locked ruff format --check . ../web/tests/serve.py
uv run --locked python -m compileall -q cloud migrations
uv run --locked pytest -q
uv run --locked python tls_smoke.py
cd ../web
npm run e2e
