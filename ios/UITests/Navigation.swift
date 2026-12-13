import XCTest

final class Navigation: XCTestCase {
  @MainActor func testNavigation() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let url = env["PC_ISOLATED_URL"], let password = env["PC_FIXTURE"] else {
      throw XCTSkip("请运行 ios/verify.py")
    }
    continueAfterFailure = false
    // iOS 17 测试宿主重装后可能再次询问权限。默认中断处理会点“不允许”。
    #if targetEnvironment(simulator)
      addUIInterruptionMonitor(withDescription: "隔离图库权限") { alert in
        let allow = alert.buttons.matching(
          NSPredicate(
            format:
              "label CONTAINS[c] 'Full Access' OR label CONTAINS '完全访问' OR label CONTAINS '所有照片'")
        ).firstMatch
        guard allow.exists else { return false }
        allow.tap()
        return true
      }
    #endif
    let app = XCUIApplication()
    app.launchArguments = ["-AppleLanguages", "(en)"]
    app.launch()
    func capture(_ name: String) {
      let attachment = XCTAttachment(screenshot: app.screenshot())
      attachment.name = name
      attachment.lifetime = .keepAlways
      add(attachment)
    }
    // 同一运行内的多个用例共享容器；已登录时直接进入主界面，仍保持独立账号。
    let address = app.textFields["服务器地址"]
    if address.waitForExistence(timeout: 8) {
      capture("login")
      address.tap()
      address.typeText(url)
      app.textFields["用户名"].tap()
      app.textFields["用户名"].typeText("admin")
      let secret = app.secureTextFields.firstMatch
      secret.tap()
      secret.typeText(password + "\n")
    }
    XCTAssertTrue(app.tabBars.buttons["相册"].waitForExistence(timeout: 12))
    XCTAssertTrue(app.staticTexts["旅行资料"].waitForExistence(timeout: 6))
    capture("files")
    app.tabBars.buttons["相册"].tap()
    XCTAssertTrue(app.buttons["相册簿"].waitForExistence(timeout: 5))

    app.buttons["筛选图库"].tap()
    XCTAssertTrue(app.buttons["视频"].waitForExistence(timeout: 5))
    app.buttons["视频"].tap()
    capture("album-filter")
    app.buttons["完成"].tap()
    XCTAssertTrue(app.staticTexts["没有匹配的照片或视频"].waitForExistence(timeout: 8))
    app.buttons["筛选图库"].tap()
    app.buttons["重置"].tap()
    app.buttons["相册簿"].tap()
    XCTAssertTrue(app.staticTexts["旅行"].waitForExistence(timeout: 5))
    capture("albums")
    app.staticTexts["旅行"].tap()
    XCTAssertTrue(app.staticTexts["东京"].waitForExistence(timeout: 5))
    app.tabBars.buttons["设置"].tap()
    XCTAssertTrue(app.staticTexts["服务器空间"].waitForExistence(timeout: 6))
    capture("settings")
    app.staticTexts["照片备份"].tap()
    XCTAssertTrue(app.staticTexts["待扫描"].waitForExistence(timeout: 5))
    capture("backup")
    let wifi = app.switches["仅 Wi-Fi"].firstMatch
    XCTAssertEqual(wifi.label, "仅 Wi-Fi")
    XCTAssertEqual(wifi.value as? String, "1")
    wifi.tap()
    try await Task.sleep(for: .seconds(1.3))
    XCTAssertEqual(wifi.value as? String, "0")
    app.staticTexts["开始或继续"].tap()
    let spring = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let full = spring.buttons.matching(
      NSPredicate(
        format: "label CONTAINS[c] 'Full Access' OR label CONTAINS '完全访问' OR label CONTAINS '所有照片'")
    ).firstMatch
    if full.waitForExistence(timeout: 5) { full.tap() }
    XCTAssertTrue(app.staticTexts["已备份"].waitForExistence(timeout: 100))
    let api = URL(string: url + "/api/v1/")!
    var token = ""
    func call(_ path: String, _ body: [String: String]? = nil) async throws -> [String: Any] {
      var request = URLRequest(url: api.appendingPathComponent(path))
      if let body {
        request.httpMethod = "POST"
        request.httpBody = try JSONSerialization.data(withJSONObject: body)
      }
      if !token.isEmpty { request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization") }
      let (data, response) = try await URLSession.shared.data(for: request)
      XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
      return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    let session = try await call(
      "device-sessions", ["username": "admin", "password": password, "label": "verify"])
    token = try XCTUnwrap(session["access_token"] as? String)
    let assets = try await call("assets")
    let visible = try XCTUnwrap(assets["items"] as? [[String: Any]])
    var found = false
    for asset in visible {
      let row = try await call("assets/" + (try XCTUnwrap(asset["id"] as? String)))
      let resources = try XCTUnwrap(row["resources"] as? [[String: Any]])
      if resources.contains(where: { $0["sha256"] as? String == env["PC_SAMPLE"] }) { found = true }
    }
    XCTAssertTrue(found)
    let before = try await call("status")
    app.staticTexts["开始或继续"].tap()
    var advanced = false
    for _ in 0..<30 {
      try await Task.sleep(for: .seconds(1))
      let current = try await call("status")
      if !NSArray(array: before["scans"] as? [Any] ?? []).isEqual(
        to: current["scans"] as? [Any] ?? [])
      {
        advanced = true
        break
      }
    }
    XCTAssertTrue(advanced)
    XCTAssertTrue(app.staticTexts["已备份"].waitForExistence(timeout: 30))
    app.tabBars.buttons["设置"].tap()
    app.staticTexts["照片备份"].tap()
    let details = app.staticTexts["备份明细"]
    XCTAssertTrue(details.waitForExistence(timeout: 6))
    details.tap()
    XCTAssertTrue(app.navigationBars["备份明细"].waitForExistence(timeout: 6))
    XCTAssertTrue(
      app.staticTexts.matching(NSPredicate(format: "label CONTAINS '已完成'")).firstMatch
        .waitForExistence(timeout: 6))
    capture("backup-detail")
    let after = try await call("assets")
    XCTAssertTrue(NSArray(array: visible).isEqual(to: after["items"] as? [Any] ?? []))
    app.terminate()
    app.launch()
    XCTAssertTrue(app.tabBars.buttons["文件"].waitForExistence(timeout: 8))
    app.tabBars.buttons["相册"].tap()
    let tile = app.descendants(matching: .any)["loaded-photo"].firstMatch
    XCTAssertTrue(tile.waitForExistence(timeout: 20))
    XCTAssertFalse(tile.label.isEmpty, "照片瓦片必须有旁白标签")
    capture("photos")
    app.buttons["选择"].firstMatch.tap()
    app.buttons["全选"].tap()
    XCTAssertTrue(app.buttons["清空选择"].waitForExistence(timeout: 8))
    XCTAssertTrue(tile.isSelected)
    capture("album-select-all")
    tile.tap()
    XCTAssertFalse(tile.isSelected)
    app.buttons["清空选择"].tap()
    tile.tap()
    XCTAssertTrue(app.buttons["操作"].isEnabled)
    capture("album-selection")
    app.buttons["操作"].tap()
    app.buttons["移到云端回收站"].firstMatch.tap()
    app.alerts.buttons["确定"].tap()
    XCTAssertTrue(app.buttons["相册簿"].waitForExistence(timeout: 8))
    app.buttons["相册簿"].tap()
    app.staticTexts["相册回收站"].tap()
    XCTAssertTrue(tile.waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["恢复全部"].exists)
    capture("album-trash-all")
    app.buttons["清空"].tap()
    XCTAssertTrue(app.alerts.buttons["取消"].waitForExistence(timeout: 8))
    app.alerts.buttons["取消"].tap()
    app.buttons["清空选择"].tap()
    tile.tap()
    capture("album-trash")
    app.buttons["操作"].tap()
    app.buttons["恢复"].firstMatch.tap()
    XCTAssertTrue(app.staticTexts["暂无照片"].waitForExistence(timeout: 8))
    app.terminate()
    app.launch()
    XCTAssertTrue(app.tabBars.buttons["相册"].waitForExistence(timeout: 8))
    app.tabBars.buttons["相册"].tap()
    XCTAssertTrue(tile.waitForExistence(timeout: 10))
    tile.tap()
    XCTAssertTrue(app.images["照片预览"].waitForExistence(timeout: 10))
    XCTAssertGreaterThan(app.images["照片预览"].frame.height, 170)
    XCTAssertTrue(app.images["照片预览"].isHittable)
    capture("detail")
    app.staticTexts["收藏"].tap()
    XCTAssertTrue(app.staticTexts["取消收藏"].waitForExistence(timeout: 5))
  }

  /// 最大辅助字号下，登录和主要页面仍可操作；不依赖固定高度或单行截断。
  @MainActor func testLargestText() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let url = env["PC_ISOLATED_URL"], let password = env["PC_FIXTURE"] else {
      throw XCTSkip("请运行 ios/verify.py")
    }
    // iOS 17 测试宿主重装后可能再次询问权限。默认中断处理会点“不允许”。
    #if targetEnvironment(simulator)
      addUIInterruptionMonitor(withDescription: "隔离图库权限") { alert in
        let allow = alert.buttons.matching(
          NSPredicate(
            format:
              "label CONTAINS[c] 'Full Access' OR label CONTAINS '完全访问' OR label CONTAINS '所有照片'")
        ).firstMatch
        guard allow.exists else { return false }
        allow.tap()
        return true
      }
    #endif
    let app = XCUIApplication()
    app.launchArguments = [
      "-AppleLanguages", "(en)",
      "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL",
    ]
    app.launch()
    let address = app.textFields["服务器地址"]
    if address.waitForExistence(timeout: 6) {
      address.tap()
      address.typeText(url)
      app.textFields["用户名"].tap()
      app.textFields["用户名"].typeText("admin")
      let secret = app.secureTextFields.firstMatch
      secret.tap()
      secret.typeText(password + "\n")
    }
    XCTAssertTrue(app.tabBars.buttons["设置"].waitForExistence(timeout: 15))
    XCTAssertTrue(app.tabBars.buttons["相册"].isHittable)
    app.tabBars.buttons["设置"].tap()
    let logout = app.staticTexts["退出登录"]
    XCTAssertTrue(logout.waitForExistence(timeout: 8))
    for _ in 0..<4 where !logout.isHittable { app.swipeUp() }
    XCTAssertTrue(logout.isHittable, "最大字号下设置项应可滚动到达")
    let attachment = XCTAttachment(screenshot: app.screenshot())
    attachment.name = "largest-text-settings"
    attachment.lifetime = .keepAlways
    add(attachment)
    let backup = app.staticTexts["照片备份"]
    for _ in 0..<4 where !backup.isHittable { app.swipeUp() }
    XCTAssertTrue(backup.isHittable)
    backup.tap()
    let options = app.staticTexts["备份选项"]
    if !options.waitForExistence(timeout: 4) { app.swipeUp() }
    XCTAssertTrue(options.waitForExistence(timeout: 4))
    let wifi = app.switches["仅 Wi-Fi"].firstMatch
    for _ in 0..<3 where !wifi.isHittable { app.swipeUp() }
    XCTAssertTrue(wifi.isHittable, "备份选项在最大字号下应可滚动到达")
    let attachment2 = XCTAttachment(screenshot: app.screenshot())
    attachment2.name = "largest-text-backup"
    attachment2.lifetime = .keepAlways
    add(attachment2)
  }
}
