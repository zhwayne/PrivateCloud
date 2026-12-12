# iPhone 接入预研

**已确认**　Phase 7 前不创建 Xcode 工程。Swift + UIKit，仅 iPhone。Phase 7 接入已有网盘和云端相册，Phase 8 才访问手机图库。下表为公开 API 依据，尚未做真机验证。

| 能力 | 适用条件与设计影响 |
| --- | --- |
| 图库授权 | 提供 NSPhotoLibraryUsageDescription，按需请求 readWrite。iOS 14 起区分 limited，有限授权仅见选中资产，不能依赖用户相册枚举。addOnly 不满足扫描需求。[Apple 授权说明](https://developer.apple.com/documentation/photokit/delivering-an-enhanced-privacy-experience-in-your-photos-app) |
| 层级和成员 | 用 PHCollection.fetchTopLevelUserCollections 获取顶层，递归 fetchCollections(in:options:)，区分 PHCollectionList 与 PHAssetCollection，再用 PHAsset.fetchAssets(in:options:) 获取成员。只处理可读集合。[PHCollectionList](https://developer.apple.com/documentation/photos/phcollectionlist) |
| 原始资源 | PHAssetResource.assetResources(for:) 枚举资源，用 [PHAssetResourceManager](https://developer.apple.com/documentation/photos/phassetresourcemanager) 写入受保护临时文件。iCloud 原件不在本机时，[网络访问](https://developer.apple.com/documentation/photos/phassetresourcerequestoptions/isnetworkaccessallowed)默认关闭，按策略启用或列为待下载 |
| 增量扫描 | 运行中观察 PHPhotoLibraryChangeObserver。iOS 16 起可评估[持久变更历史](https://developer.apple.com/videos/play/wwdc2022/10132/)，按标识重新读取对象和成员。令牌失效、权限变化或平台不支持时重新枚举可见范围 |
| 后台上传 | [后台 URLSession](https://developer.apple.com/documentation/foundation/downloading-files-in-the-background) 使用文件型上传，系统决定调度。系统终止后以相同 identifier 重连，[用户强退](https://developer.apple.com/documentation/foundation/urlsessionconfiguration/background%28withidentifier%3A%29)会取消传输且不会自动重启应用 |
| 写回图库 | 先下载并校验资源，在 PHPhotoLibrary.performChanges 中通过 [PHAssetCreationRequest](https://developer.apple.com/documentation/photos/phassetcreationrequest) 添加受支持的资源组合。按授权和集合编辑能力另建可写相册，不能保证原 ID、编辑历史、智能分类和系统相册复原 |

## 建议的本地流程

- UIKit 在主线程更新，Swift Concurrency 隔离任务队列。URLSession 共享 v1 契约，Keychain 保存刷新凭证，CryptoKit 增量计算 SHA-256。首次连接验证局域网权限、受信任 HTTPS 和设备登记。
- 按 Wi-Fi、充电状态及是否允许下载 iCloud 原件安排扫描。持久化设备图库世代、来源映射、待传资源、批次和历史令牌。先记录扫描起点以便补扫期间变化。localIdentifier 只在当前来源内使用，令牌只保存在本机。
- 为顺序 PATCH 生成有界临时分块文件，记录后台任务与会话偏移的对应关系，确认完成后清理。重启枚举系统任务并与服务端对账，避免重复调度。空间不足、锁屏不可读、登录失效和网络受限分别展示。后台传输不保证后台扫描、连续分块或固定完成时间。
- 恢复按用户选择先导出原件，写回成功后记录新 ID，再重建可写关系，逐项报告失败。无法组合导入时保留独立资源下载。

**待定与实测**　最低 iOS、第三方依赖和本地队列存储待选。用不同系统版本验证嵌套用户相册、手工顺序、有限转完整权限、RAW 配对、编辑后 Live Photo、iCloud 优化存储、重装与强退。结果决定可承诺的备份及写回范围。
