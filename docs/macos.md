# macOS 部署准备

当前只在隔离环境验证，未批准安装服务、对局域网监听或接入个人资料。生产部署另行授权。恢复操作见 [恢复手册](recovery.md)。

## 复现

在仓库根执行 `bash scripts/verify-macos.sh`。脚本在临时源码副本中校验 Go 模块、静态检查、无 CGO 测试和编译、竞态检测、plist、回环 HTTPS、备份恢复以及前端构建与 Chrome 回归。使用本机 Go 1.27.5、Node 26、npm、Chrome、OpenSSL、curl、plutil 和独立 FFmpeg 9.0。测试证书只供本次回环检查，系统信任保持不变。

## 目标机配置

1. 使用独立非管理员服务账户和专用目录，限制其访问个人目录、其他备份和私钥。使用本地支持同卷硬链接和目录同步的测试卷。新卷首次初始化前检查实际挂载和可用空间，禁止自动创建缺失卷。先按 README 构建 web，按 README 在 server-go 构建 cloud，设置下表变量，再初始化或升级，在本机 Web 设置管理员后再开放已授权的局域网服务。已有根严禁重新初始化。
2. 配置服务端证书链和私钥，连接 IP 须在受信任证书的 SAN 内。轮换前停写，替换后验证证书链、名称、有效期、登录及下载，禁止跳过客户端验证。服务直接终止 TLS，无代理或公网配置。
3. 在 server-go 目录、服务停止时执行 `./cloud launchd "$PLIST"` 和 `plutil -lint "$PLIST"`。PLIST 指向全新的受限文件。生成器只写路径和非秘密运行参数，检查根身份及迁移版本，不能把密码或密钥内容写入 plist。启动程序使用编译产物绝对路径，移动项目或更改路径后重新生成。
4. 仅经授权后，在专用服务用户会话内核对 plist 和证书，使用 `launchctl bootstrap "gui/$(id -u)" "$PLIST"` 加载，维护前使用 `launchctl bootout "gui/$(id -u)" "$PLIST"` 停止并确认服务已退出。参考 [Apple 的 launchd 作业说明](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)。当前方案是用户级作业，不能承诺无人登录时启动。真实登录、重启、挂载失败重试、休眠唤醒尚待验证。
5. 从受信任客户端核对健康、登录、空间、上传、下载、预览和退出。lan 模式的应用请求日志在根下 service.log，单文件 2 MiB，保留四份轮转文件。日志只记请求号和路由模板。状态页显示启动对账提示、剩余空间低于 1 GiB 的预警和最近一次副本读回结果。上传保留 64 MiB 余量。速率、告警门槛、实际故障恢复用时待目标机验证。

|变量|配置|
|---|---|
|PC_FFMPEG|建议指定独立 FFmpeg 的规范绝对路径，避免依赖 launchd 的 PATH。|
|PC_ENV|dev、test 只用回环。lan 要求同时配置证书和私钥，且在 init 前选定。|
|PC_ROOT、PC_IDENTITY|仓库外绝对路径，init 输出的根 UUID。迁移与启动须匹配标记和库内身份。|
|PC_HOST、PC_PORT|默认 127.0.0.1 和 8000。lan 仅允许回环或明确的私网 IPv4，不允许通配监听。|
|PC_CERT、PC_KEY|证书链与私钥的规范绝对路径，位于项目和数据根之外。私钥仅服务账户可读，建议 0600。|

## 禁止上线条件

原盘依赖、恢复差异、客户端证书错误、业务日志泄密、未验证的服务账户隔离、未落实的介质加密与恢复目标均阻止上线。不得用同盘临时测试代替独立物理介质演练。

## Colima 本机模式

按 [README](../README.md) 使用 start.command。脚本为当前命令指定 colima 上下文，默认只发布 127.0.0.1:8000，Cookie 和写入 Origin 使用相同地址。容器内部通过专用 container 子命令接收网桥请求。原生 serve 仍执行原有监听与证书检查。默认只供本机使用，禁止直接发布容器 HTTP 端口。局域网使用下述独立 HTTPS 入口。

镜像包含 Go 服务、Web 产物和独立 FFmpeg。启动脚本使用 Mac 当前用户的 UID 运行容器，根文件系统只读，项目 data/private 挂载到容器 /data/private，数据根在其下的 cloud 目录。首次启动显式执行 init，根标识写入项目内被 Git 忽略的 data/identity.env。初始密码只在本机 Web 设置，无终端输入。已迁入项目目录的旧版库升级时脚本先停止服务，由 migrate 校验并保存旧库副本，再补齐用户档案。成功后写入 data/schema-0008 并重启。已初始化后发现根身份不匹配或挂载缺失时，保留现场，核对原卷与配置，禁止重新初始化覆盖。

Apple Silicon 默认从 Mac 下载并比对 FFmpeg 层和二进制摘要，交叉编译 Go 并独立构建 Web，最后由虚拟机内 Buildx 离线装配。Colima DNS 不可用时仍可使用此路径。Dockerfile 的默认多阶段构建需要构建机能访问外部仓库，未在本机验证该路径。不要把临时容器、镜像或同盘命名卷当作独立备份。

迁移到另一台 Mac 时先停服，确认新项目下没有其他数据。用目标用户保留权限和隐藏文件复制整个 data/，确保文件归目标用户所有，目录位于 Colima 可写共享路径。不要同时运行两份。只需携带项目源码与 data/，无需复制 .colima/。启动后检查账号、容量和文件，验证完成前保留原副本。目录须防止误删并单独备份，避免将运行中的 SQLite 目录放在同步盘。

从旧命名卷迁入时，启动脚本检测到旧卷会拒绝新建空库。先停止旧容器，创建权限 0700 的空 data/，复制旧 .colima/ 下的 identity.env、initialized 和 schema-0008（若有），使用 docker cp 从停服容器的 /data/private 复制到 data/，保留权限并核对副本后再启动。旧卷只保留切换时的状态，不会同步后续写入。

### Colima 局域网 HTTPS

在可信家庭网络中执行 `./start.command lan 192.168.31.167`，地址替换为 Mac 当前私网 IPv4。需要 Homebrew OpenSSL 和系统 SSH。脚本记住本机选择，之后双击即可。更换 IP 时重跑并重新分发证书。执行 `./start.command local` 关闭局域网入口，`./start.command stop` 停止两者。Colima 重启后须重跑启动脚本以恢复 SSH 转发。

只向自己的设备传输 `~/Library/Application Support/PrivateCloud/tls/<IP>/PrivateCloud.cer` 并在客户端信任，绝不要发送整个目录或 server.key。参见 [Apple 证书信任说明](https://support.apple.com/zh-cn/102390)。使用 https://加上对应 IP 和端口 8443 登录。服务证书有效期 180 天，签发私钥生成后即删除。到期前停服，将对应 IP 的证书目录移至安全位置，重新执行 lan 命令生成新证书并在客户端替换信任。

本机仍用回环 HTTP 初始化。局域网使用独立 TLS 监听器，宿主机 SSH 只转发指定私网地址的 TCP 流量，TLS 由同一个 Go 进程终止。两个入口共享账号、限流和文件锁，按连接选择固定 Origin，校验 HTTPS Host。没有开放公网、修改防火墙或自动导入系统信任。仅绑定 IP 不限制其他可路由到此地址的网络，勿配置公网端口映射。
