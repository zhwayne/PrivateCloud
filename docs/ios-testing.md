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
- Go test、vet，Web 3 个单元、生产构建和 7 个浏览器场景通过。2026-12-13 通用 iOS Release 禁签名构建通过，未安装到真机。系统另有 iOS 17.5 损坏运行时告警，未选用它。
