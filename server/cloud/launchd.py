"""生成待审查的用户级 launchd 配置，不安装、不加载、不变更系统。"""

import argparse
import os
import plistlib
import sys
from pathlib import Path

from .database import BASE, Settings, locked_engine


def generate(cfg, path):
    if not cfg.cert:
        raise ValueError("托管服务需要 HTTPS")
    # 预检可启动性，但绝不在后台任务里初始化或迁移卷。
    with locked_engine(cfg):
        values = {
            "PC_" + k.upper(): str(v)
            for k, v in cfg.model_dump().items()
            if v is not None
        }
        job = {
            "Label": "local.privatecloud.server",
            "ProgramArguments": [sys.executable, "-m", "cloud", "serve"],
            "WorkingDirectory": str(BASE),
            "EnvironmentVariables": values,
            "RunAtLoad": True,
            "KeepAlive": {"SuccessfulExit": False},
            "ThrottleInterval": 60,
            "Umask": 0o077,
        }
        with path.open("xb") as out:
            os.fchmod(out.fileno(), 0o600)
            plistlib.dump(job, out)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    generate(Settings.load(), parser.parse_args().output)
