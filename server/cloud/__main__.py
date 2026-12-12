import argparse
import hashlib
import logging
import os
import sys
from getpass import getpass
from pathlib import Path

import uvicorn

from . import operations
from .app import create_app
from .auth import create_account
from .database import Settings, initialize, locked_engine

parser = argparse.ArgumentParser()
commands = parser.add_subparsers(dest="action", required=True)
for name in ("init", "serve", "account", "inspect"):
    commands.add_parser(name)
for name in ("backup", "verify", "restore"):
    sub = commands.add_parser(name)
    sub.add_argument("folder", type=Path)
    if name == "restore":
        sub.add_argument("new_root", type=Path)
commands.add_parser("relink").add_argument("device")
args = parser.parse_args()
if args.action == "restore":
    restored = operations.restore(args.folder, args.new_root, os.environ["PC_ENV"])
    print(restored.identity)
    raise SystemExit
if args.action == "verify":
    doc = operations.verify_backup(args.folder)
    print(doc["time"], len(doc["files"]))
    raise SystemExit
cfg = Settings.load(init=args.action == "init")
if args.action == "init":
    initialize(cfg)
    print(cfg.identity)
elif args.action == "relink":
    if not sys.stdout.isatty():
        raise SystemExit("一次性凭证仅允许输出到交互终端")
    print(operations.relink(cfg, args.device))
elif args.action == "backup":
    doc = operations.backup(cfg, args.folder)
    print(doc["time"], len(doc["files"]), "对账提示", doc["issues"])
elif args.action == "inspect":
    issues = operations.inspect(cfg)
    for key, code in issues:
        print(code, hashlib.sha256(key.encode()).hexdigest()[:12])
    raise SystemExit(int(bool(issues)))
elif args.action == "account":
    password = getpass("设置账户密码：")
    if password != getpass("重复密码："):
        raise SystemExit("密码不一致")
    with locked_engine(cfg) as engine:
        create_account(engine, password)
else:
    logging.basicConfig(level=logging.INFO)
    if cfg.env == "lan":
        os.umask(0o077)
    uvicorn.run(
        create_app(cfg),
        host=cfg.host,
        port=cfg.port,
        workers=1,
        ssl_keyfile=str(cfg.key) if cfg.key else None,
        ssl_certfile=str(cfg.cert) if cfg.cert else None,
        access_log=False,
        proxy_headers=False,
    )
