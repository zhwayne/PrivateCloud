# Go 迁移验证 · 2026-12-12

G0 通过。基线 90b787b 的隔离验证通过 pytest 62、Vitest 3、Playwright 6、TLS、静态检查及构建。新增 Python 样本后 pytest 64 通过。冻结样本见 server/tests/v1.json。原 CLI 和浏览器继续使用 Python。

G1 部分完成。驱动试验见 ADR-013。在 server-go 执行以下检查，需先在 server 用 uv sync --locked 准备 Python 夹具。

- CGO_ENABLED=0 go test ./...、go vet ./...、go test -race ./... 和 CGO_ENABLED=0 go build ./... 均通过，当前只构建库。
- Python 初始化 0007、创建合成账户。Go 逐连接检查库身份与版本，拒绝错标记、旧版本和重复打开。Python 在 Go 持锁时失败，释放后可接管。Go 验证基线 Argon2id 参数下的正反例，生成 SQLite 快照，Python 只读核对完整性、外键、身份和账户数。
- 固定的上传摘要及清单重新编码一致。未覆盖全部浮点、日期规范化和 Unicode 折叠。快照仅验证驱动，不代表完整备份。
- 仍需最小 HTTP 服务、双向分块交接与重放、等价新库、媒体解码和部署成本验证。不得切换主线。
