import argparse
import logging

import uvicorn

from .app import create_app
from .database import Settings, initialize

parser = argparse.ArgumentParser()
parser.add_argument("action", choices=("init", "serve"))
args = parser.parse_args()
cfg = Settings.load(init=args.action == "init")
if args.action == "init":
    initialize(cfg)
    print(cfg.identity)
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
