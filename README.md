# PrivateCloud

把闲置 Mac 用作家庭局域网里的私人云。浏览器可管理文档和照片。开发中的原生 iPhone 客户端可备份原件和可读取的相册结构。长期目标是能独立运行、定位故障，并在原盘损坏后恢复数据。

**iPhone 客户端已开始隔离联调，部署验收仍在进行。** 本机网盘和相册已通过隔离验收，目标机与独立介质验收待执行。正式存放重要资料前必须通过独立介质恢复演练。

## 在 Mac 上用 Colima 打开 Web

双击仓库根目录的 [start.command](start.command)，或在该目录执行 `./start.command`。脚本会启动 Colima 默认实例，等待服务就绪，再打开 [本机 Web](http://127.0.0.1:8000)。关闭终端后服务继续运行。若 8000 端口被原生服务占用，请先停掉原生服务。

空库第一次在浏览器设置管理员 `admin` 的密码（12–256 个字符）。从旧版升级后使用 `admin` 和原密码登录。进入「用户管理 → 添加用户」分配用户名和初始密码。没有公开注册。每人可在「我的账号」修改密码。停用账号会保留文件，停用或重置密码会让所有设备退出。

- 停止应用用 `./start.command stop`，更新代码后用 `./start.command rebuild`。查看日志用 `docker --context colima compose logs --tail=50 cloud`。
- 数据保存在项目的 `data/`，包含账号、数据库、文件和根身份配置。迁移前执行 `./start.command stop`，将完整 `data/` 连同隐藏文件和权限复制到新项目根目录，再双击 `start.command`。Git 和镜像不包含数据，切勿执行会清除该目录的 `git clean -fdx`。详见[迁移说明](docs/macos.md#colima-本机模式)。
- 本地需要 Colima、Docker CLI 和 Compose。已有镜像时无需重新构建。Apple Silicon 首次构建还需 Go 1.27.5、Node 26、npm 和 Mac 网络，脚本使用固定摘要的 Linux FFmpeg 8.0.1 和 Colima 内的 Buildx。详情见[本机容器说明](docs/macos.md)。


## 已确认的技术路线

| 产品 | 技术 |
| --- | --- |
| macOS 服务端 | Go 1.27.5、net/http、database/sql、modernc.org/sqlite、普通文件系统、独立 FFmpeg |
| Web | React 19、TypeScript、Vite、Semi Design、React Router、TanStack Query、Vitest、Playwright（旧 Vue 工程迁移期保留在 `web/`） |
| iPhone | Swift、UIKit、Swift Concurrency、URLSession、BGTaskScheduler、PhotoKit、Keychain、CryptoKit |

## iPhone 开发版

应用最低支持 iOS 16.6。用 Xcode 打开 [PrivateCloud.xcodeproj](ios/PrivateCloud.xcodeproj)，选择 PrivateCloud。运行自动化测试需使用 iOS 17.0 或更高版本的 iPhone 模拟器。仅 Debug 模拟器允许 HTTP 回环；正式构建需要受系统信任的 HTTPS 根地址。先在隔离 Web 环境设置账号。请勿用个人图库或唯一副本验收开发版。设备登录会登记新来源，退出再登录无法自动接续已有来源。

运行 `python3 ios/verify.py` 联调临时 Go 服务，见[测试记录](docs/ios-testing.md)、[客户端设计](docs/ios-design.md)及[备份机制](docs/ios-backup-design.md)。无需重建工程。若修改工程声明，在 ios 下使用 XcodeGen 2.49.1 执行 `xcodegen generate` 并同步提交生成工程。

## 阅读顺序

1. 先读 [Web 端商业级重构任务书](docs/web-react-rebuild.md)，它定义当前 Web 重构的目标、授权范围与验收标准。再从[需求](docs/requirements.md)、[开发计划](docs/development-plan.md)和[决策记录](docs/decisions/README.md)了解边界、依赖与待定项。
2. 顺着[系统架构](docs/architecture.md)查看[存储](docs/storage-design.md)、[数据库](docs/database-design.md)和[相册](docs/album-design.md)如何保存一份原件。
3. 对照[接口契约](docs/api-design.md)、[Web](docs/web-design.md)和[iPhone](docs/ios-design.md)审阅客户端行为。
4. 用[测试策略](docs/testing-strategy.md)检查交付条件。参与开发前阅读 [AGENTS.md](AGENTS.md)。

全文的“已确认”指项目约束，“建议”指待评审的实现方案，“待定”指仍需实验或选择的问题。设计中的路径、端点和表名以各阶段验收记录为准。

## 本地隔离开发

当前仓库只提供 Go 服务端。使用 Go 1.27.5，在仓库根目录执行以下命令。示例只创建仓库外的临时数据根。已有 0010 数据根直接使用对应的 PC_ROOT、PC_ENV、PC_IDENTITY，切勿再次初始化。旧版本升级前先阅读[恢复手册](docs/recovery.md)。

```bash
cd server-go
CGO_ENABLED=0 go build -trimpath -o cloud ./cmd/cloud
unset PC_CERT PC_KEY PC_HOST PC_PORT
export PC_ENV=dev
export PC_ROOT="$(cd "$(mktemp -d)" && pwd -P)/cloud"
PC_IDENTITY=$(./cloud init)
export PC_IDENTITY
./cloud serve
```

默认监听 127.0.0.1:8000。服务端 API 可单独启动，健康检查为 `GET /api/v1/health`。在 server-go 运行 `go test ./...` 和 `go vet ./...`，竞态检测使用 `go test -race ./...`。根目录和子目录权限 0700，标记与库 0600。

先构建 Web，再打开本机页面设置管理员密码。仅供本机隔离开发，当前 HTTP 回环 Cookie 不带 Secure，不可用于局域网。

## Web 网盘与相册

Web 端正按[重构任务书](docs/web-react-rebuild.md)迁移到 React + Semi Design。新工程在 `web-react/`，旧 Vue 工程 `web/` 只作业务参考与回退，**不要继续给 Vue 增加功能**；切换部署后删除。设计、进度与未验项见 [Web 设计系统](docs/web-react-design.md)、[任务索引](docs/tasks.md)和[阶段记录](docs/reviews/web-react-rebuild/README.md)。

新工程使用 Node.js 26 和 npm 11。在 `web-react/` 执行 `npm ci`、`npm test`、`npm run build`；本地开发执行 `npm run dev`，默认把 `/api` 代理到隔离服务端 `127.0.0.1:18763`（`PC_DEV_API` 可覆盖，禁止误连日常实例）。浏览器回归在 `web-react/` 执行 `npm run e2e`，要求本机 Chrome 与回环端口 18763/5173，测试自行建立管理员并用合成数据操作临时根。截图走查用 `node scripts/screenshots.mjs`，只允许指向隔离根。

当前本机容器与 [本机网盘](http://127.0.0.1:8000) 仍托管旧工程构建产物；切换 React 部署需重新构建镜像并按部署规则核验。切换前不得声称本机已在运行新版页面。


图片和视频预览需要 FFmpeg。已验证 Apple Silicon 的 FFmpeg 9.0，要求支持 fd、MOV、MJPEG 和 libx264。可将可执行文件放在 server-go/.tools/ffmpeg、安装至 PATH 或设置 PC_FFMPEG 为绝对路径。外部二进制不提交到 Git。

网盘中选中一个受支持的文件可加入时间轴。设备来源保持只读，云端相册单独管理。完整验证运行 `bash scripts/verify-macos.sh`。查看 [macOS 部署准备](docs/macos.md)、[备份与恢复](docs/recovery.md)、[已知问题](docs/known-issues.md) 和 [任务索引](docs/tasks.md)。

### 云端相册

Web 可从时间轴直接上传照片或视频。手机来源相册只读，支持复制到云端。进入自建相册后，Web 使用「批量选择」，iPhone 使用「选择 → 操作」管理成员和封面。移出相册保留原件，移到云端回收站会从所有相册隐藏。永久删除包含历史版本，手机本地照片保留。旧库请先看 [0010 升级说明](docs/recovery.md)。

图库整理见[工作流验收](docs/reviews/photo-workflows.md)。新版 Web 在照片页用类型、来源、日期和收藏筛选，支持全选与跨页范围选择、日期跳转、批量入册、归档与回收；旧 Vue 版本的行为仅作参考。iPhone 在图库左上角筛选，在相册簿打开已归档或已隐藏。隐藏只控制展示，不加密原件。使用新版前先迁移旧库并更新客户端。
