# iOS 选型记录 · 2026-12-12

- [Immich](https://github.com/immich-app/immich/blob/main/docs/docs/features/mobile-backup.md) 的相册镜像和 iCloud 临时提取、[Nextcloud iOS](https://github.com/nextcloud/ios/releases) 的新版后台上传和 [Seafile iOS](https://github.com/haiwen/seafile-iOS/releases) 的 Live Photo 成对处理提供产品参考。[PhotoPrism](https://docs.photoprism.app/user-guide/sync/) 的文件同步适合导入，无法直接保留 v1 多对多关系。以上只参考设计，未授权引入代码，具体版本许可需在复用前重新核对。
- 网络、断点和监控选 URLSession、Network，避免把私有 offset、校验头、设备刷新和批次发布转换成 WebDAV 或 tus。[Apple 后台上传](https://developer.apple.com/documentation/photokit/uploading-asset-resources-in-the-background) 需扩展及系统调度，优先验证文件型分块。相册使用 PhotoKit，文档与视频用 Quick Look、AVKit，界面与测试用 UIKit、XCTest，减少权限和解码边界。日志不输出请求体。
- [Nuke](https://github.com/kean/Nuke) MIT，有预取、合并和缓存及测试。v1 预览会返回空 202、视频或图片，需按认证会话隔离，先用 ImageIO 降采样及限额 NSCache，压测后决定是否接入。小规模任务元数据用原子文件，避免每块重写全库。
- [Reicon](https://github.com/dqev/reicon) MIT，MCP 搜索并检查 cloud-upload Outline，作为模板 SVG 集成，保留 App/Reicon-LICENSE.txt。后续通过 Reicon MCP 检索并提取 folder、gallery、settings 的 Outline 和 Filled，以及 album、file、user-circle、hard-drive、transfer-v、logout 的 Outline。沿用同一 MIT 许可，仅设置 24 点模板尺寸和单色填充。构建辅助 [XcodeGen](https://github.com/yonaskolb/XcodeGen) 2.49.1，不随 App 分发。无第三方运行时代码，未对候选库做漏洞或性能背书。

## 源码复核

GitHub 默认分支检查（2026-12-12），没有移植以下源码。仓库级许可证来自 GitHub API，不能替代逐文件分发审查。

|项目与代码入口|许可标识|可借鉴点与适配差异|
|---|---|---|
|[Immich backup.repository.dart](https://github.com/immich-app/immich/blob/main/mobile/lib/infrastructure/repositories/backup.repository.dart)|AGPL-3.0|区分候选、处理中和不支持的条目。Dart 数据层无法直接用于 UIKit。|
|[Nextcloud 后台 Live Photo](https://github.com/nextcloud/ios/blob/master/BackgroundUploadExtension/BackgroundUploadExtension%2BLivePhoto.swift)|GPL-3.0|配对失败单独处理。v1 已有资源槽和批次事务，无需上传后再连接两个独立文件。仓库有自动上传和 Wi-Fi 测试。|
|[Seafile 备份工具](https://github.com/haiwen/seafile-iOS/blob/master/Pod/Classes/SeafPhotoBackupTool.m)|Apache-2.0|扫描世代、失败等待、分次选择候选。与自身目录和连接对象耦合。|
|[PhotoPrism 相册备份](https://github.com/photoprism/photoprism/blob/develop/internal/photoprism/backup/albums.go)|NOASSERTION，未确认|独立备份及还原相册。Go 后端恢复过程不能代替手机上 PhotoKit 的写权限检查。|

2026-12-13 使用同一 MIT 图标的白色矢量变体制作 AppIcon.icon，Xcode 负责生成旧系统所需的位图。背景使用系统图标容器，应用资源中保留许可全文。

2026-12-13 图库检索继续使用 UIKit 日期选择、分段控件与 URLComponents。Reicon MCP 检索并读取 filter Outline，按已有 MIT 授权和模板规则集成。沿用项目缩略图调度与集合视图，筛选参数不经本地整库扫描。

PhotoKit 直接提供 [截图](https://developer.apple.com/documentation/photos/phassetmediasubtype/photoscreenshot)、[全景](https://developer.apple.com/documentation/photos/phassetmediasubtype/photopanorama)、[连拍标识](https://developer.apple.com/documentation/photos/phasset/burstidentifier)，只持久化布尔值。使用 Xcode 模拟器 SDK 构建；不以文件名、画幅或前置摄像头猜测分类。旧客户端未提供标志，模拟器未验证真实连拍或全景的采集结果。
