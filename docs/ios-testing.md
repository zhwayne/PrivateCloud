# iPhone 验证

从仓库根目录执行。需要本机 Xcode 27.3、模拟器、Go、Python 3 和 server-go/.tools/ffmpeg。脚本创建和销毁专属模拟器及临时 Go 测试根，随机凭证只用于本轮；xcresult 含调试数据，请勿发布。不要对已有个人模拟器运行图库测试。

```sh
python3 ios/verify.py
PC_DARK=1 PC_MODEL=com.apple.CoreSimulator.SimDeviceType.iPhone-SE-3rd-generation PC_RUNTIME=com.apple.CoreSimulator.SimRuntime.iOS-17-0 python3 ios/verify.py
swift format lint -r ios/App ios/Tests ios/UITests
```

Xcode 单独运行未注入隔离参数时跳过联调与 UI 场景。脚本顺序执行 CloudTests 及 CloudUITests，前者建立嵌套来源夹具，后者校验跨设备读取、启动恢复和合成照片。截图在 [ios-screens](ios-screens/)。

- 2026-12-12 iOS 27.3 首轮 4 个单元及联调测试、1 个导航测试通过。iOS 17.0 SE 预授权未生效，运行时改授权导致测试宿主被终止。改为实际系统授权弹窗后 4+1 通过，包含 PhotoKit 原件摘要、第二轮序号推进及资产与版本不变。首轮 27.3 未含后两项。
- 网盘使用 4 MiB + 3 字节样本，模拟首块已确认后重新获取偏移及重复 complete，从两字节下载片段续传并校验整件。测试了过期访问令牌并发刷新、撤销、过期 revision、来源成员保护。507 只覆盖客户端错误映射。
- Go test、vet、go test -race，Web 3 个单元、生产构建和 7 个浏览器场景通过。2026-12-13 通用 iOS Release 禁签名构建通过，未安装到真机。系统另有 iOS 17.5 损坏运行时告警，未选用它。

## 真机与故障复测清单（仍未验证）

仅在另行获准的测试 iPhone、独立账号、隔离服务及合成图库执行，签名与局域网配置单独授权。每项记录 OS、构建、设备、计时及日志中的请求标识，移除凭证和原始元数据。

1. 建立两级文件夹、同名不同父级相册及共享照片。首次备份后在 Web 逐层比对。移动、改名、重排、移出一项，重新备份。原件摘要、资产 ID 不变，关系与位置只更新预期项。删除测试来源、切换有限授权时服务器历史仍在。禁止对个人图库操作。
2. 混合 Live Photo、HEIC、ProRAW、RAW 配对、编辑和 iCloud 优化样本。逐角色核对数量、原名、时间、坐标与 SHA-256。断开 iCloud 后缺件必须明确可见，不准显示完整。主动恢复单张或实况到空白图库，回读并验证播放和资源类型。
3. 分别在写入块、最后一块确认、批次 complete 三处中断服务并重新启动。让 App 退后台、锁屏、被系统回收或主动强退。重新打开后确认未重复发布、未超前推进，手动暂停在重启后保持。Wi-Fi 限制下切蜂窝，观察原件传输停止。两端空间不足、令牌撤销、证书不信任时不得继续错误写入。对比部分过期和服务器旧快照，序号不符应停止。
4. 向隔离库导入至少万项合成资产，以 Instruments 的 Allocations、Leaks、Time Profiler 和 Animation Hitches 记录首次加载、连续快速滚动、往返详情和重复切换账号。检查原件不在网格加载，内存能回落、请求不随往返无界积累，无持续主线程解码或丢帧。另测超过 4 GiB 视频与后台电量。未取得实测数据前不承诺吞吐、峰值或唤醒频率。
5. 在最小屏和当前机型上开关深色、减少动态效果、旁白及最大辅助字号。验证键盘不遮住密码提交、弹窗可关闭、播报顺序合理、进度更新不抢焦点。真实局域网拒绝再授权后应可重试连接。

## 2026-12-13 扩展验证

- iPhone SE（第三代）iOS 17.0 深色和 iPhone 17 iOS 27.3 浅色各通过 6 项 XCTest 和 1 项 XCUITest。测试方法包含多步真实回环 API 断言，场景明细和未通过项见[阶段复查](reviews/ios.md)。截图仅保留新建模拟器界面和生成的测试图。角色测试用不可解码的合成字节，Go 派生任务报告预览失败属于该样本的预期结果。
- 10,000 条既有关系只有一项改序时，XCTest measure 的差异计算在本机模拟器约 15 ms。此数仅含内存中的关系比较，不能推算扫描、滚动、网络或整库耗时。
- 通用 iOS Release 使用 CODE_SIGNING_ALLOWED=NO，生成 arm64 应用和 AppIcon。Xcode analyze 与 swift format lint --strict 通过。未签名构建不能直接安装到手机，不含签名和发布验收。

### iOS 16.6 部署目标

2026-12-13 在 Xcode 27.3 下检查禁签名 Release 产物。用 plutil 读取应用 Info.plist 的 MinimumOSVersion，用 xcrun vtool -show-build 读取主程序的 minos，两者均为 16.6。XcodeGen 在临时目录重建的工程与提交版本一致。两个测试目标单独设为 17.0，匹配本机 XCTest。新增 testLegacyEmptyBackground 直接验证旧版视图在 320 点宽度下的布局、动态字体和触摸穿透。当前未安装 iOS 16.6 运行时，仍需在该版本验证安装、冷启动、空列表切换及图库权限。
