"""仅回环。使用临时自签名证书与进程内信任链，不写系统钥匙串。"""

import http.client
import json
import os
import plistlib
import socket
import ssl
import subprocess
import tempfile
import time
from pathlib import Path
from uuid import uuid4

from alembic import command
from alembic.config import Config

from cloud.auth import create_account
from cloud.database import Settings, initialize, locked_engine
from cloud.launchd import generate


def run(root, expired):
    cert = root / "cert.pem"
    key = root / "key.pem"
    subprocess.run(
        [
            "openssl",
            "req",
            "-new",
            "-newkey",
            "rsa:2048",
            "-nodes",
            "-x509",
            "-days",
            "1",
            "-subj",
            "/CN=127.0.0.1",
            "-addext",
            "subjectAltName=IP:127.0.0.1",
            "-keyout",
            str(key),
            "-out",
            str(cert),
        ],
        check=True,
        stderr=subprocess.PIPE,
    )
    key.chmod(0o600)
    if expired:
        stale = root / "expired.pem"
        subprocess.run(
            [
                "openssl",
                "x509",
                "-in",
                str(cert),
                "-signkey",
                str(key),
                "-not_before",
                "200101000000Z",
                "-not_after",
                "210101000000Z",
                "-out",
                str(stale),
            ],
            check=True,
        )
        cert = stale
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    cfg = Settings(
        root=root / "volume", identity=uuid4(), env="lan", cert=cert, key=key, port=port
    )
    initialize(cfg)
    os.environ.update({"PC_" + k.upper(): str(v) for k, v in cfg.model_dump().items()})
    command.upgrade(Config("alembic.ini"), "head")
    with locked_engine(cfg) as engine:
        create_account(engine, "temporary_credential")
    plist = root / "job.plist"
    generate(cfg, plist)
    subprocess.run(["plutil", "-lint", str(plist)], check=True)
    job = plistlib.loads(plist.read_bytes())
    proc = subprocess.Popen(
        job["ProgramArguments"],
        env={**os.environ, **job["EnvironmentVariables"]},
        cwd=job["WorkingDirectory"],
    )
    try:
        for _ in range(100):
            if proc.poll() is not None:
                raise RuntimeError("服务提前停止")
            try:
                with socket.create_connection((cfg.host, port), timeout=0.2):
                    break
            except OSError:
                time.sleep(0.1)
        context = ssl.create_default_context(cafile=str(cert))
        for hostname in ["127.0.0.1"] if expired else ["wrong.invalid"]:
            with socket.create_connection((cfg.host, port), timeout=4) as sock:
                try:
                    context.wrap_socket(sock, server_hostname=hostname)
                except ssl.SSLCertVerificationError as exc:
                    print("拒绝", exc.verify_message)
                    assert (
                        "expired" if expired else "mismatch"
                    ) in exc.verify_message.lower()
                else:
                    raise AssertionError("错误证书未被拒绝")
        if not expired:
            client = http.client.HTTPSConnection(
                cfg.host, port, timeout=4, context=context
            )
            client.request(
                "POST",
                "/api/v1/sessions",
                json.dumps({"password": "temporary_credential"}),
                {"Content-Type": "application/json", "Origin": cfg.origin},
            )
            res = client.getresponse()
            assert res.status == 200 and "Secure" in res.headers["set-cookie"]
            res.read()
            client.close()
            assert "temporary_credential" not in (cfg.root / "service.log").read_text()
            print("HTTPS 登录与 Secure Cookie 通过")
    finally:
        proc.terminate()
        proc.wait(timeout=10)


if __name__ == "__main__":
    for stale in (False, True):
        with tempfile.TemporaryDirectory() as directory:
            run(Path(directory).resolve(), stale)
