#!/bin/bash
# 双击启动。只对当前命令使用 Colima，不改变 Docker 默认上下文。
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")"
umask 077
state=${PRIVATECLOUD_STATE:-.colima}
mkdir -p "$state"
compose() { docker --context colima compose "$@"; }

if ! docker --context colima info >/dev/null 2>&1; then
    colima start --activate=false
fi
if [[ ${1:-} == stop ]]; then
    compose stop
    exit 0
fi
if [[ ${1:-} == rebuild ]] || ! docker --context colima image inspect privatecloud:local >/dev/null 2>&1; then
    bash scripts/build-colima.sh
fi
if [[ ! -f "$state/identity.env" ]]; then
    # 只在首次显式启动初始化。丢失卷或配置时不得替已有身份建空库。
    if [[ -e "$state/initialized" ]]; then
        echo "缺少 identity.env，请恢复原有根身份配置。" >&2
        exit 1
    fi
    id=$(compose run --rm --no-deps -T cloud init)
    [[ $id =~ ^[a-f0-9-]{36}$ ]]
    printf 'PC_IDENTITY=%s\n' "$id" > "$state/identity.env"
fi
if [[ ! -e "$state/initialized" ]]; then
    echo "首次使用，请输入两次 12–256 个字符的密码。输入时不会显示字符。"
    compose run --rm --no-deps cloud account
    touch "$state/initialized"
fi
compose up -d --no-build --wait
# Colima 将容器端口转发到 Mac 可能稍晚于容器健康检查。
curl --noproxy "*" -fsS --retry 8 --retry-delay 1 --retry-connrefused --max-time 3 \
    http://127.0.0.1:8000/api/v1/health >/dev/null
echo "PrivateCloud 已启动  http://127.0.0.1:8000"
if [[ ${1:-} != no-open ]]; then
    open http://127.0.0.1:8000
fi
