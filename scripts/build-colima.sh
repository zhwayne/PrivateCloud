#!/bin/bash
# Colima 自带 Buildx。宿主机交叉编译，虚拟机无需访问外部仓库。
set -euo pipefail
umask 022
cd "$(dirname "$0")/.."
if [[ $(uname -m) != arm64 ]]; then
    exec colima ssh -- docker build -t privatecloud:local .
fi
mkdir -p .colima/build
out="$PWD/.colima/build"
# 固定 mwader/static-ffmpeg:8.0.1 的 linux/arm64 层和可执行文件。
layer=11a1af9677580f6ad4aed400df283c04b6c0af71a619562ceb3b4ef1da5a6e90
binary=fc8201514a7838f6e9068b7f837411327cb2d412fecfcea30096a0f4f01c7df6
verify() { printf '%s  %s\n' "$1" "$2" | shasum -a 256 -c -; }
if [[ ! -f "$out/ffmpeg" ]]; then
    tmp=$(mktemp -d)
    trap 'rm -f "$tmp/layer.tgz" "$tmp/ffmpeg"; rmdir "$tmp"' EXIT
    token=$(curl -fsS --retry 2 'https://auth.docker.io/token?service=registry.docker.io&scope=repository:mwader/static-ffmpeg:pull' |
        node -p 'JSON.parse(require("fs").readFileSync(0)).token')
    curl -fsSL --retry 2 -H "Authorization: Bearer $token" \
        "https://registry-1.docker.io/v2/mwader/static-ffmpeg/blobs/sha256:$layer" -o "$tmp/layer.tgz"
    verify "$layer" "$tmp/layer.tgz"
    tar -xOf "$tmp/layer.tgz" ffmpeg > "$tmp/ffmpeg"
    verify "$binary" "$tmp/ffmpeg"
    install -m 755 "$tmp/ffmpeg" "$out/ffmpeg"
fi
verify "$binary" "$out/ffmpeg"
(cd server-go && GOOS=linux GOARCH=arm64 CGO_ENABLED=0 go build -trimpath -o "$out/cloud" ./cmd/cloud)
mkdir -p .colima/web-react
rsync -a --delete web-react/src/ .colima/web-react/src/
cp web-react/{package.json,package-lock.json,index.html,tsconfig.json,vite.config.ts} .colima/web-react/
(cd .colima/web-react && npm ci --prefer-offline --no-audit --no-fund && npm run build)
rsync -a --delete .colima/web-react/dist/ "$out/dist/"
colima ssh -- docker build --build-arg ARTIFACTS=local -t privatecloud:local .
