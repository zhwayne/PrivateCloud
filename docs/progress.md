# 2026-12-12 · Phase 6 目标机验收 BLOCKED

Phase 0–5 已完成隔离验收，O6A–C 已完成。服务端 schema 0008，Web 独立构建后同源托管。已更新本机 Colima 服务，未生产部署，未创建 iOS 工程。最近任务提交按 [任务索引](tasks.md) 和 git log 定位。
- Colima 本机入口已通过隔离测试。双击 start.command，空库首次在浏览器设置管理员；旧账户用 admin 和原密码登录。管理员可以分配、停用账号及重置密码。详见 [本机容器说明](macos.md) 与 [复审](reviews/phase-6.md)。


- 依据 ADR-014，服务端只保留 server-go。已完成源码切换、双向续传、快照互验、7 个中断点及干净副本回归。详见[验证记录](reviews/go-migration.md)。运行 bash scripts/verify-macos.sh 可复现 Go 与 Web 检查。
- G6 仍需补齐历史场景、媒体格式、性能对照和写入后回退演练，未批准实际部署。
- O6D 和 O6E 仍待授权。先确认目标机、专用账户、空白独立测试介质与允许的测试操作，按 [部署准备](macos.md)、[恢复手册](recovery.md) 和 [验收报告](reviews/phase-6.md) 执行，记录独立介质损失窗口与用时。缺少上述条件时不能推定验收通过。待确认影响见 [已知问题](known-issues.md)。
- O6 通过后自动进入 I7。生产部署、真实个人数据、外部凭证、真机权限和远程推送均未授权。

- 2026-12-12 Colima 已切换到项目 data/，旧卷保留，跨机迁移待验证。
