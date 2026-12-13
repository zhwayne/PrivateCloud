# iPhone 客户端设计

Swift、纯代码 UIKit，仅 iPhone，最低 iOS 16.6，工程入口 ios/PrivateCloud.xcodeproj。下表为平台参考，包含待评估选项。实际实现范围见下文。

| 能力 | 适用条件与设计影响 |
| --- | --- |
| 图库授权 | 提供 NSPhotoLibraryUsageDescription，按需请求 readWrite。iOS 14 起区分 limited，有限授权仅见选中资产，不能依赖用户相册枚举。addOnly 不满足扫描需求。[Apple 授权说明](https://developer.apple.com/documentation/photokit/delivering-an-enhanced-privacy-experience-in-your-photos-app) |
| 层级和成员 | 用 PHCollection.fetchTopLevelUserCollections 获取顶层，递归 fetchCollections(in:options:)，区分 PHCollectionList 与 PHAssetCollection，再用 PHAsset.fetchAssets(in:options:) 获取成员。只处理可读集合。[PHCollectionList](https://developer.apple.com/documentation/photos/phcollectionlist) |
| 原始资源 | PHAssetResource.assetResources(for:) 枚举资源，用 [PHAssetResourceManager](https://developer.apple.com/documentation/photos/phassetresourcemanager) 写入受保护临时文件。iCloud 原件不在本机时，[网络访问](https://developer.apple.com/documentation/photos/phassetresourcerequestoptions/isnetworkaccessallowed)默认关闭，按策略启用或列为待下载 |
| 增量扫描 | 候选方案为 PHPhotoLibraryChangeObserver。iOS 16 起可评估[持久变更历史](https://developer.apple.com/videos/play/wwdc2022/10132/)，按标识重新读取对象和成员。令牌失效、权限变化或平台不支持时重新枚举可见范围 |
| 后台上传 | [后台 URLSession](https://developer.apple.com/documentation/foundation/downloading-files-in-the-background) 使用文件型上传，系统决定调度。系统终止后以相同 identifier 重连，[用户强退](https://developer.apple.com/documentation/foundation/urlsessionconfiguration/background%28withidentifier%3A%29)会取消传输且不会自动重启应用 |
| 写回图库 | 先下载并校验资源，在 PHPhotoLibrary.performChanges 中通过 [PHAssetCreationRequest](https://developer.apple.com/documentation/photos/phassetcreationrequest) 添加受支持的资源组合。按授权和集合编辑能力另建可写相册，不能保证原 ID、编辑历史、智能分类和系统相册复原 |

## 结构与连接

- 主标识 com.zhwayne.privatecloud.iphone。最低版本按 ADR-017 选择，本机 Xcode 27.3。App 注册 BGProcessing，Scene 管理登录页和三个导航栈。Hub 在同一账户、服务和设备内共享 Cloud、Transfers、Backup 和缩略图缓存。业务任务由 actor 管理，页面关闭不取消队列。
- 用户输入服务器根地址。先 GET health，再 POST device-sessions。拒绝重定向、URL 内凭证、路径、查询和片段。只在 Debug 模拟器接受 127.0.0.1 回环 HTTP。没有全局 ATS 例外和证书替换。真机需要允许局域网并使用受信任的证书。账号管理和改密由 Web 提供，设备接口不支持改密。
- URLSession 使用无 Cookie 的临时会话。Keychain 存设备及双令牌，首次解锁后可用，不迁移设备。并发 401 合并刷新并原子替换。设备退出通过 DELETE sessions/current 撤销。服务端已轮换但新令牌未送达时可能需要重新登录。
- 网盘按游标分页，以 revision 执行写操作，复制、移动、回收、恢复使用 node-actions。永久删除先获取 scope，再确认名称、数量和服务端摘要。文档选择器导入临时副本，传输队列以 UUID 和受限扩展名确定路径。上传、下载按最多 4 MiB 处理，分别使用服务端偏移与本地文件长度，校验整件摘要。Range 降级 200 不拼接。操作失败显示原因，重试重取会话。Quick Look、系统分享和导出仅打开已校验资源。
- 相册按 90 项分页。缩略图使用 ImageIO 降采样到 420 像素，缓存按资产与版本隔离，48 MiB 成本限额，合并同键请求。照片详情使用最长边 1600 的派生图，视频预览临时落盘播放，视频网格用播放图标。按来源分组，手机相册只读，云端可增删、改名、移动及管理成员。备份和系统恢复见[独立设计](ios-backup-design.md)。

## 视觉基线

参考 apple-design 的即时反馈、空间连续性、克制和可访问性原则。保留系统导航、菜单、滚动惯性、表单键盘、分享面板和返回手势。双击缩放尊重减少动态效果。图标由 CloudIcon 统一映射，主题色 systemIndigo，背景、文字和次要信息用动态语义色。大标题仅用于导航层级，正文和说明采用系统动态字体。登录页左右 28 点，控件最小高度 52 点，列表更多按钮 44 点，照片三列间隔 2 点。对照[截图](ios-screens/)检查。最大辅助字号、旁白与真机性能仍需验收。

- 文件、相册和设置标签使用 Reicon 24 点模板，未选中用 Outline，选中用 Filled。文件夹在列表内用实心，普通文件用线框。账户、空间、备份、传输和退出沿用同系列。系统操作、媒体类型和状态保留 SF Symbols。列表图标预留 26 点宽度，退出使用系统红色和二次确认。
- 登录键盘逐项前进，密码键提交。照片按下即降低不透明度，取消高亮时直接恢复。备份选项使用带名称的原生开关，运行时停用并提示先暂停，只有开启自动备份或主动开始时才请求图库权限。
