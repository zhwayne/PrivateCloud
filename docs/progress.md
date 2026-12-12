# 2026-12-12 · Phase 6 目标机验收 BLOCKED

Phase 0–5 已完成隔离验收，O6A–C 已完成。服务端 schema 0007，Web 独立构建后同源托管。无实际部署，未创建 iOS 工程。最近任务提交按 [任务索引](tasks.md) 和 git log 定位。

- `bash scripts/verify-macos.sh` 全新副本锁定安装通过。pytest 62、Vitest 3、Chrome Playwright 6，Ruff 检查和格式、compileall、vue-tsc、Vite、plist、HTTPS 正反例全部通过。
- `bash scripts/upgrade-smoke.sh` 使用旧提交 2cd24f0 的临时测试库，0006 → 0007 → 0006 均重新登录并核对资源和成员。离线备份与恢复测试覆盖损坏拒绝、撤销凭证、历史关系、下载、未完成上传、预览重建与低空间。未实际拆盘。
- 下一项 O6D 和 O6E。先确认目标机、专用账户、空白独立测试介质与允许的测试操作，按 [部署准备](macos.md)、[恢复手册](recovery.md) 和 [验收报告](reviews/phase-6.md) 执行，记录独立介质损失窗口与用时。缺少上述条件时不能推定验收通过。待确认影响见 [已知问题](known-issues.md)。
- O6 通过后自动进入 I7。生产部署、真实个人数据、外部凭证、真机权限和远程推送均未授权。
