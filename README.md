# PrivateCloud

把闲置 Mac 用作家庭局域网里的私人云。日常从浏览器管理文档和照片，后续通过原生 iPhone 客户端备份原件和可读取的相册结构。长期目标是能独立运行、定位故障，并在原盘损坏后恢复数据。

**当前处于 Phase 6，部署准备与隔离恢复验证中。** 本机网盘和相册已通过隔离验收，目标机与独立介质验收待执行。正式存放重要资料前必须通过独立介质恢复演练。

## 已确认的技术路线

| 产品 | 技术 |
| --- | --- |
| macOS 服务端 | Python 3.13、uv、FastAPI、Uvicorn、Pydantic、SQLite、SQLAlchemy、Alembic、普通文件系统、Pillow、pillow-heif、FFmpeg、pytest |
| Web | Vue 3、TypeScript、Vite、Vue Router、Pinia、TanStack Query、Tailwind CSS、Vitest、Playwright |
| iPhone | Swift、UIKit、Swift Concurrency、URLSession（含后台会话）、PhotoKit、Keychain、CryptoKit |

## 阅读顺序

1. 从[需求](docs/requirements.md)、[开发计划](docs/development-plan.md)和[决策记录](docs/decisions/README.md)了解边界、依赖与待定项。
2. 顺着[系统架构](docs/architecture.md)查看[存储](docs/storage-design.md)、[数据库](docs/database-design.md)和[相册](docs/album-design.md)如何保存一份原件。
3. 对照[接口契约](docs/api-design.md)、[Web](docs/web-design.md)和[iPhone](docs/ios-design.md)审阅客户端行为。
4. 用[测试策略](docs/testing-strategy.md)检查交付条件。参与开发前阅读 [AGENTS.md](AGENTS.md)。

全文的“已确认”指项目约束，“建议”指待评审的实现方案，“待定”指仍需实验或选择的问题。设计中的路径、端点和表名以各阶段验收记录为准。

## 本地隔离开发

macOS 安装 uv 后在仓库根执行以下命令。仅使用新建的临时目录，终端关闭后如需复用请先保存 PC_ROOT、PC_ENV 和 PC_IDENTITY。已初始化的目录跳过 init，先停止服务再迁移。

```bash
cd server
uv sync --locked
unset PC_CERT PC_KEY PC_HOST PC_PORT
export PC_ENV=dev
export PC_ROOT="$(cd "$(mktemp -d)" && pwd -P)/cloud"
PC_IDENTITY=$(uv run --locked python -m cloud init)
export PC_IDENTITY
uv run --locked alembic upgrade head
uv run --locked python -m cloud account
uv run --locked python -m cloud serve
```

默认仅监听 127.0.0.1:8000，开发环境 PC_HOST 限回环，PC_PORT 可调整。访问 `GET /api/v1/health`。在 server 执行 `uv run --locked pytest`、`uv run --locked ruff check .` 或 `bash smoke.sh`。后者保留独立临时副本供排查。根目录和子目录权限 0700，标记与库 0600，拒绝符号链接。参见 [进度](docs/progress.md)。

首次执行 account 时，交互输入两次 12–256 个字符的独立测试密码。单账户，无默认密码。仅供本机隔离开发，当前 HTTP 回环 Cookie 不带 Secure，不可用于局域网。

## Web 网盘与相册

在仓库根进入 web，使用 Node.js 26 和 npm 11 执行 `npm ci`、`npm test`、`npm run build`。再按上面步骤启动服务，浏览器打开 [本机网盘](http://127.0.0.1:8000)。前端产物由 FastAPI 同源托管。服务启动前需先构建。Web 端到端测试在 web 执行 `npm run e2e`，要求本机 Chrome、已同步的 server/.venv 和可用的回环端口 18763。测试会自行创建并清理临时根。


网盘中选中一个受支持的文件可加入时间轴。设备来源保持只读，云端相册单独管理。完整验证运行 `bash scripts/verify-macos.sh`。查看 [macOS 部署准备](docs/macos.md)、[备份与恢复](docs/recovery.md)、[已知问题](docs/known-issues.md) 和 [任务索引](docs/tasks.md)。
