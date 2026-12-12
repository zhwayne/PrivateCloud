import argparse
import logging
from getpass import getpass

import uvicorn

from .app import create_app
from .auth import create_account
from .database import Settings, initialize, locked_engine

parser = argparse.ArgumentParser()
parser.add_argument("action", choices=("init", "serve", "account"))
args = parser.parse_args()
cfg = Settings.load(init=args.action == "init")
if args.action == "init":
    initialize(cfg)
    print(cfg.identity)
elif args.action == "account":
    password = getpass("设置账户密码：")
    if password != getpass("重复密码："):
        raise SystemExit("密码不一致")
    with locked_engine(cfg) as engine:
        create_account(engine, password)
else:
    logging.basicConfig(level=logging.INFO)
    uvicorn.run(
        create_app(cfg),
        host=cfg.host,
        port=cfg.port,
        workers=1,
        access_log=False,
        proxy_headers=False,
    )
