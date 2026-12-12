#!/bin/bash
# 测试 0006 副本升级、重复迁移、旧库保留和恢复后重新登录。
set -euo pipefail
cd "$(dirname "$0")/../server-go"
go test -count=1 -v -run 'TestUpgradeRollback|TestOfflineRestore|TestLegacyAdministrator' .
