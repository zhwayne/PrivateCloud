# macOS 部署准备

当前只在隔离环境验证，未批准安装服务、对局域网监听或接入个人资料。生产部署另行授权。恢复操作见 [恢复手册](recovery.md)。

## 复现

在仓库根执行 `bash scripts/verify-macos.sh`。脚本复制到私有临时目录，用 npm ci 和 uv sync --locked 安装，运行前后端检查、回环 TLS、Chrome 与独立临时库，保留副本路径供复核。验证环境为 Apple Silicon、Python 3.13.15、uv 0.12.15、Node 26.13.1、npm 11.20.0、本机 Chrome、OpenSSL 4.1.0。过期证书实验依赖 openssl x509 的 -not_before、-not_after 选项。TLS 脚本只信任临时进程内证书，不改系统设置。

## 目标机配置

1. 使用独立非管理员服务账户和专用目录，限制其访问个人目录、其他备份和私钥。使用本地支持同卷硬链接和目录同步的测试卷。新卷首次初始化前检查实际挂载和可用空间，禁止自动创建缺失卷。先按 README 构建 web，server 中同步锁文件，设置下表变量，再初始化、升级和创建唯一账户。已有根严禁重新初始化。
2. 配置服务端证书链和私钥，连接 IP 须在受信任证书的 SAN 内。轮换前停写，替换后验证证书链、名称、有效期、登录及下载，禁止跳过客户端验证。服务直接终止 TLS，无代理或公网配置。参考 [Uvicorn HTTPS 参数](https://uvicorn.dev/settings/)。
3. 在 server 目录、服务停止时执行 `uv run --locked python -m cloud.launchd "$PLIST"` 和 `plutil -lint "$PLIST"`。PLIST 指向全新的受限文件。生成器只写路径和非秘密运行参数，检查根身份及迁移版本，不能把密码或密钥内容写入 plist。启动程序使用虚拟环境绝对路径，移动项目或重建虚拟环境后重新生成。
4. 仅经授权后，在专用服务用户会话内核对 plist 和证书，使用 `launchctl bootstrap "gui/$(id -u)" "$PLIST"` 加载，维护前使用 `launchctl bootout "gui/$(id -u)" "$PLIST"` 停止并确认服务已退出。参考 [Apple 的 launchd 作业说明](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)。当前方案是用户级作业，不能承诺无人登录时启动。真实登录、重启、挂载失败重试、休眠唤醒尚待验证。
5. 从受信任客户端核对健康、登录、空间、上传、下载、预览和退出。lan 模式的应用请求日志在根下 service.log，单文件 2 MiB，保留四份轮转文件。Uvicorn 默认访问日志关闭。状态页显示启动对账提示、剩余空间低于 1 GiB 的预警和最近一次副本读回结果。上传保留 64 MiB 余量。速率、告警门槛、实际故障恢复用时待目标机验证。

|变量|配置|
|---|---|
|PC_ENV|dev、test 只用回环。lan 要求同时配置证书和私钥，且在 init 前选定。|
|PC_ROOT、PC_IDENTITY|仓库外绝对路径，init 输出的根 UUID。迁移与启动须匹配标记和库内身份。|
|PC_HOST、PC_PORT|默认 127.0.0.1 和 8000。lan 仅允许回环或明确的私网 IPv4，不允许通配监听。|
|PC_CERT、PC_KEY|证书链与私钥的规范绝对路径，位于项目和数据根之外。私钥仅服务账户可读，建议 0600。|

## 禁止上线条件

原盘依赖、恢复差异、客户端证书错误、业务日志泄密、未验证的服务账户隔离、未落实的介质加密与恢复目标均阻止上线。不得用同盘临时测试代替独立物理介质演练。
