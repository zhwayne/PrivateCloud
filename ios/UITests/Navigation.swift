import XCTest

final class Navigation: XCTestCase {
  @MainActor func testNavigation() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let url = env["PC_ISOLATED_URL"], let password = env["PC_FIXTURE"] else {
      throw XCTSkip("请运行 ios/verify.py")
    }
    continueAfterFailure = false
    let app = XCUIApplication()
    app.launchArguments = ["-AppleLanguages", "(en)"]
    app.launch()
    func capture(_ name: String) {
      let attachment = XCTAttachment(screenshot: app.screenshot())
      attachment.name = name
      attachment.lifetime = .keepAlways
      add(attachment)
    }
    let address = app.textFields["服务器地址"]
    XCTAssertTrue(address.waitForExistence(timeout: 10))
    capture("login")
    address.tap()
    address.typeText(url)
    app.textFields["用户名"].tap()
    app.textFields["用户名"].typeText("admin")
    let secret = app.secureTextFields.firstMatch
    secret.tap()
    secret.typeText(password + "\n")
    XCTAssertTrue(app.tabBars.buttons["相册"].waitForExistence(timeout: 12))
    XCTAssertTrue(app.staticTexts["旅行资料"].waitForExistence(timeout: 6))
    capture("files")
    app.tabBars.buttons["相册"].tap()
    XCTAssertTrue(app.buttons["相册簿"].waitForExistence(timeout: 5))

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
    let after = try await call("assets")
    XCTAssertTrue(NSArray(array: visible).isEqual(to: after["items"] as? [Any] ?? []))
    app.terminate()
    app.launch()
    XCTAssertTrue(app.tabBars.buttons["文件"].waitForExistence(timeout: 8))
    app.tabBars.buttons["相册"].tap()
    let tile = app.descendants(matching: .any)["loaded-photo"].firstMatch
    XCTAssertTrue(tile.waitForExistence(timeout: 20))
    capture("photos")
    tile.tap()
    XCTAssertTrue(app.images["照片预览"].waitForExistence(timeout: 10))
    XCTAssertGreaterThan(app.images["照片预览"].frame.height, 170)
    XCTAssertTrue(app.images["照片预览"].isHittable)
    capture("detail")
    app.staticTexts["收藏"].tap()
    XCTAssertTrue(app.staticTexts["取消收藏"].waitForExistence(timeout: 5))
  }
}
