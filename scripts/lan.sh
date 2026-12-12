# 由 start.command 加载，证书与临时签发密钥不进入项目或数据目录。
lan_cert() (
    set -eu
    umask 077
    mkdir -p "$PC_TLS_DIR"
    cd "$PC_TLS_DIR"
    if [[ -f server.crt ]]; then
        openssl verify -CAfile root.pem -verify_ip "$PC_LAN_IP" server.crt
        return
    fi
    tmp=$(mktemp -d)
    trap 'rm -f "$tmp/ca.key" "$tmp/request" "$tmp/extensions"; rmdir "$tmp"' EXIT
    openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 365 \
        -subj "/CN=PrivateCloud $PC_LAN_IP Local CA" -keyout "$tmp/ca.key" -out root.pem \
        -addext "basicConstraints=critical,CA:TRUE,pathlen:0" -addext "keyUsage=critical,keyCertSign,cRLSign"
    openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
        -subj "/CN=$PC_LAN_IP" -keyout server.key -out "$tmp/request"
    printf 'basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:%s\n' "$PC_LAN_IP" > "$tmp/extensions"
    openssl x509 -req -in "$tmp/request" -CA root.pem -CAkey "$tmp/ca.key" -days 180 \
        -extfile "$tmp/extensions" -out server.crt
    openssl x509 -in root.pem -outform DER -out PrivateCloud.cer
)
lan_close() {
    if [[ -S .colima/lan.sock ]]; then
        ssh -F .colima/lan.ssh -S "$PWD/.colima/lan.sock" -O exit colima
    fi
}
lan_open() {
    lan_close
    colima ssh-config > .colima/lan.ssh
    ssh -F .colima/lan.ssh -M -S "$PWD/.colima/lan.sock" -o ControlPersist=no -o ExitOnForwardFailure=yes \
        -fNT -L "$PC_LAN_IP:8443:127.0.0.1:18443" colima
    curl --noproxy '*' -fsS --max-time 5 --cacert "$PC_TLS_DIR/root.pem" \
        "https://$PC_LAN_IP:8443/api/v1/health" || { lan_close; return 1; }
    echo "局域网入口 https://$PC_LAN_IP:8443"
    echo "客户端仅导入 $PC_TLS_DIR/PrivateCloud.cer"
}
