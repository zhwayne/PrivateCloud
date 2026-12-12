# iOS 选型记录 · 2026-12-12

- [Immich](https://github.com/immich-app/immich/blob/main/docs/docs/features/mobile-backup.md) 的相册镜像和 iCloud 临时提取、[Nextcloud iOS](https://github.com/nextcloud/ios/releases) 的新版后台上传和 [Seafile iOS](https://github.com/haiwen/seafile-iOS/releases) 的 Live Photo 成对处理提供产品参考。[PhotoPrism](https://docs.photoprism.app/user-guide/sync/) 的文件同步适合导入，无法直接保留 v1 多对多关系。以上只参考设计，未授权引入代码，具体版本许可需在复用前重新核对。
- 网络、断点和监控选 URLSession、Network，避免把私有 offset、校验头、设备刷新和批次发布转换成 WebDAV 或 tus。[Apple 后台上传](https://developer.apple.com/documentation/photokit/uploading-asset-resources-in-the-background) 需扩展及系统调度，优先验证文件型分块。相册使用 PhotoKit，文档与视频用 Quick Look、AVKit，界面与测试用 UIKit、XCTest，减少权限和解码边界。日志不输出请求体。
- [Nuke](https://github.com/kean/Nuke) MIT，有预取、合并和缓存及测试。v1 预览会返回空 202、视频或图片，需按认证会话隔离，先用 ImageIO 降采样及限额 NSCache，压测后决定是否接入。小规模任务元数据用原子文件，避免每块重写全库。
- [Reicon](https://github.com/dqev/reicon) MIT，MCP 搜索并检查 cloud-upload Outline，作为模板 SVG 集成，保留 App/Reicon-LICENSE.txt。其余用系统符号。构建辅助 [XcodeGen](https://github.com/yonaskolb/XcodeGen) 2.49.1，不随 App 分发。无第三方运行时代码，未对候选库做漏洞或性能背书。
