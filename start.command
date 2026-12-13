#!/bin/bash
# 双击启动。只对当前命令使用 Colima，不改变 Docker 默认上下文。
set -euo pipefail
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
cd "$(dirname "$0")"
umask 077
state=data
export PRIVATECLOUD_UID=$(id -u)
source scripts/lan.sh
compose() { docker --context colima compose "$@"; }

if ! docker --context colima info >/dev/null 2>&1; then
    colima start --activate=false
fi
if [[ ${1:-} == stop ]]; then
    lan_close
    compose stop
    exit 0
fi
if [[ ${1:-} == rebuild ]] || [[ $(docker --context colima image inspect --format '{{index .Config.Labels "privatecloud.storage"}}:{{index .Config.Labels "privatecloud.schema"}}' privatecloud:local 2>/dev/null || true) != bind-v2:0009 ]]; then
    bash scripts/build-colima.sh
fi
if [[ -L data || -L data/private || -L data/identity.env ]]; then
    echo "数据目录或身份配置不能是符号链接。" >&2
    exit 1
fi
if [[ ! -f "$state/identity.env" ]]; then
    # 只在首次显式启动初始化。丢失卷或配置时不得替已有身份建空库。
    if [[ -e .colima/initialized || -e .colima/identity.env || -e data/private || -e data/initialized ]] || docker --context colima volume inspect privatecloud_data >/dev/null 2>&1; then
        echo "请先迁移旧卷或恢复完整 data 目录，已停止初始化。" >&2
        exit 1
    fi
    mkdir -p data/private
    id=$(compose run --rm --no-deps -T cloud init)
    [[ $id =~ ^[a-f0-9-]{36}$ ]]
    printf 'PC_IDENTITY=%s\n' "$id" > "$state/identity.env"
    touch "$state/initialized" "$state/schema-0009"
elif [[ ! -e "$state/schema-0009" ]]; then
    # 仅升级旧卷，保持原有账户、身份和文件归属。失败时不启动新服务。
    compose stop cloud
    compose run --rm --no-deps -T cloud migrate
    touch "$state/initialized" "$state/schema-0009"
fi
mkdir -p .colima
touch .colima/initialized
if [[ ${1:-} == local ]]; then
    lan_close
    : > .colima/lan.ip
elif [[ ${1:-} == lan ]]; then
    ip=${2:-$(ipconfig getifaddr en0)}
    [[ $ip =~ ^(192\.168|10\.[0-9]+|172\.(1[6-9]|2[0-9]|3[01]))\.[0-9]+\.[0-9]+$ ]] || exit 1
    echo "$ip" > .colima/lan.ip
fi
if [[ -s .colima/lan.ip ]]; then
    export PC_LAN_IP=$(cat .colima/lan.ip)
    ifconfig | awk '/inet / {print $2}' | grep -Fxq "$PC_LAN_IP" || { echo "局域网地址已变化，请重新执行 ./start.command lan 或 local"; exit 1; }
    export PC_TLS_DIR="$HOME/Library/Application Support/PrivateCloud/tls/$PC_LAN_IP"
    lan_cert
    export COMPOSE_FILE=compose.yaml:compose.lan.yaml
fi
compose up -d --no-build --wait
# Colima 将容器端口转发到 Mac 可能稍晚于容器健康检查。
curl --noproxy "*" -fsS --retry 8 --retry-delay 1 --retry-connrefused --max-time 3 \
    http://127.0.0.1:8000/api/v1/health >/dev/null
if [[ -s .colima/lan.ip ]]; then lan_open; fi
echo "PrivateCloud 已启动  http://127.0.0.1:8000"
if [[ ${1:-} != no-open && ${1:-} != lan ]]; then
    open http://127.0.0.1:8000
fi
