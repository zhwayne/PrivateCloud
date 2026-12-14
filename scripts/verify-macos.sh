#!/bin/bash
# 只复制源码与锁文件。在隔离目录验证 Go 服务、TLS 和浏览器。
set -euo pipefail
cd "$(dirname "$0")/.."
unset PC_ROOT PC_ENV PC_IDENTITY PC_HOST PC_PORT PC_KEY PC_CERT
work=$(mktemp -d)
work=$(cd "$work" && pwd -P)
echo "隔离验证目录 $work"
if [[ -z "${PC_FFMPEG:-}" ]]; then
    if [[ -x server-go/.tools/ffmpeg ]]; then
        PC_FFMPEG="$PWD/server-go/.tools/ffmpeg"
    else
        PC_FFMPEG=$(command -v ffmpeg)
    fi
fi
export PC_FFMPEG
"$PC_FFMPEG" -version | sed -n '1p'
mkdir -p "$work/src/server-go" "$work/src/web-react"
cp -R server-go/{*.go,go.mod,go.sum,*.sql,openapi.json,cmd,testdata} "$work/src/server-go/"
cp -R web-react/{src,tests,package.json,package-lock.json,index.html,tsconfig.json,playwright.config.ts,playwright.prod.config.ts,vite.config.ts} "$work/src/web-react/"
cd "$work/src/server-go"
test -z "$(gofmt -l .)"
go mod verify
go vet ./...
CGO_ENABLED=0 go test -count=1 ./...
go test -race -count=1 ./...
CGO_ENABLED=0 go build -trimpath -o "$work/cloud" ./cmd/cloud
export PC_ENV=lan PC_HOST=127.0.0.1 PC_PORT=18764 PC_ROOT="$work/root"
export PC_CERT="$work/local.pem" PC_KEY="$work/local.key"
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=localhost' -addext 'subjectAltName=IP:127.0.0.1' -keyout "$PC_KEY" -out "$PC_CERT" 2>"$work/openssl.log"
chmod 600 "$PC_KEY"
PC_IDENTITY=$("$work/cloud" init)
export PC_IDENTITY
"$work/cloud" launchd "$work/job.plist"
plutil -lint "$work/job.plist"
"$work/cloud" serve &
pid=$!
trap 'kill "$pid" 2>/dev/null || true' EXIT
for _ in {1..50}; do
    if curl --noproxy '*' -fs --cacert "$PC_CERT" https://127.0.0.1:18764/api/v1/health > "$work/response"; then break; fi
    sleep 0.1
done
grep -q '"status":"ok"' "$work/response"
if curl --noproxy '*' --resolve localhost:18764:127.0.0.1 -fs --cacert "$PC_CERT" https://localhost:18764/api/v1/health; then exit 1; else test "$?" = 60; fi
kill "$pid"
wait "$pid"
trap - EXIT
"$work/cloud" inspect
"$work/cloud" backup "$work/snapshot"
"$work/cloud" verify "$work/snapshot"
"$work/cloud" restore "$work/snapshot" "$work/restored"
unset PC_ROOT PC_ENV PC_IDENTITY PC_HOST PC_PORT PC_KEY PC_CERT
cd ../web-react
npm ci --no-fund --no-audit
npm test
npm run build
npx playwright test -c playwright.prod.config.ts
