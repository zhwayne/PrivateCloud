import CryptoKit
import UIKit
import XCTest

@testable import PrivateCloud

final class CloudTests: XCTestCase {
  @MainActor func testInterfaceAssets() throws {
    for symbol in ["folder", "photo.stack", "gearshape"] {
      for selected in [false, true] {
        let icon = try XCTUnwrap(CloudIcon.image(symbol, selected: selected))
        XCTAssertFalse(icon.isSymbolImage)
        XCTAssertEqual(icon.size, CGSize(width: 24, height: 24))
      }
    }
    let tile = Tile(frame: .zero)
    tile.isHighlighted = true
    XCTAssertLessThan(tile.image.alpha, 1)
    tile.isHighlighted = false
    XCTAssertEqual(tile.image.alpha, 1)
  }

  @MainActor func testLegacyEmptyBackground() throws {
    let background = EmptyBackground(text: "暂无照片", icon: "photo.on.rectangle")
    background.frame = CGRect(x: 0, y: 0, width: 320, height: 400)
    background.layoutIfNeeded()
    let stack = try XCTUnwrap(background.subviews.first as? UIStackView)
    let label = try XCTUnwrap(stack.arrangedSubviews.last as? UILabel)
    XCTAssertEqual(label.text, "暂无照片")
    XCTAssertTrue(label.adjustsFontForContentSizeCategory)
    XCTAssertTrue(background.bounds.contains(stack.frame))
    XCTAssertGreaterThan(label.frame.height, 0)
    XCTAssertFalse(background.isUserInteractionEnabled)
  }

  func testAddress() throws {
    XCTAssertEqual(try Cloud.address("https://cloud.local:8443").port, 8443)
    for invalid in [
      "http://cloud.local", "https://user:password@example.com", "https://cloud.local/path",
      "https://cloud.local?token=a", "",
    ] { XCTAssertThrowsError(try Cloud.address(invalid)) }
  }
  func testMembership() {
    let old: [JSON] = [
      ["album": "A", "asset": "p", "position": 0], ["album": "B", "asset": "p", "position": 1],
    ]
    XCTAssertTrue(Backup.memberChanges(old, [], visible: [], albums: ["A", "B"]).isEmpty)
    XCTAssertTrue(Backup.memberChanges(old, [], visible: ["p"], albums: []).isEmpty)
    let changes = Backup.memberChanges(
      old, [["album": "B", "asset": "p", "position": 0]], visible: ["p"], albums: ["A", "B"])
    XCTAssertEqual(changes.count, 2)
    XCTAssertEqual(changes.last?["removed"] as? Bool, true)
  }
  func testTenThousandMemberships() {
    let original: [JSON] = (0..<10000).map { ["album": "A", "asset": String($0), "position": $0] }
    var current = original
    current[23]["position"] = 12345
    let visible = Set(original.map { $0.string("asset") })
    measure {
      let changes = Backup.memberChanges(original, current, visible: visible, albums: ["A"])
      XCTAssertEqual(changes.count, 1)
      XCTAssertEqual(changes.first?.string("asset"), "23")
    }
  }
  func testErrorMapping() throws {
    let r = HTTPURLResponse(
      url: URL(string: "https://example.org")!, statusCode: 507, httpVersion: nil, headerFields: nil
    )!
    XCTAssertThrowsError(try Cloud.decode(Data(), r)) {
      XCTAssertEqual(($0 as? Problem)?.status, 507)
    }
  }
  func testGo() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let url = env["PC_ISOLATED_URL"], let password = env["PC_FIXTURE"] else {
      throw XCTSkip("请运行 ios/verify.py")
    }
    let base = try Cloud.address(url)
    let credentials = try await Cloud.auth(
      base, "device-sessions", ["username": "admin", "password": password, "label": "fixture"])
    var stale = credentials
    stale["access_token"] = UUID().uuidString
    let account = try Account(base, "admin", stale)
    let cloud = Cloud(account)
    defer { try? Account.clear() }
    async let status = cloud.api("status")
    async let page = cloud.api("nodes")
    let (s, p) = try await (status, page)
    XCTAssertGreaterThan(s.int("total"), 0)
    let root = try p.required("root_id")
    let folder = try await cloud.api("nodes", "POST", ["name": "旅行资料", "parent_id": root])
    let copy = try await cloud.api(
      "nodes/" + folder.string("id") + "/copies", "POST", ["parent_id": root, "name": "工作文档"],
      revision: folder.int("revision"))
    XCTAssertNotEqual(folder.string("id"), copy.string("id"))
    do {
      try await cloud.api("nodes/" + folder.string("id"), "PATCH", ["name": "新名称"], revision: 999)
      XCTFail()
    } catch let e as Problem { XCTAssertEqual(e.status, 412) }
    // 同源 Web 会话与 iPhone 设备会话共享节点，旧 revision 必须失效。
    let web = URLSession(configuration: .ephemeral)
    defer { web.invalidateAndCancel() }
    func browser(_ path: String, _ method: String, _ body: JSON, _ headers: [String: String] = [:])
      async throws -> JSON
    {
      var request = URLRequest(url: base.appendingPathComponent("api/v1/" + path))
      request.httpMethod = method
      request.allHTTPHeaderFields = headers
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
      request.setValue(url, forHTTPHeaderField: "Origin")
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      let (value, r) = try await web.data(for: request)
      return try Cloud.decode(value, r)
    }
    let csrf = try await browser("sessions", "POST", ["username": "admin", "password": password])
      .required("csrf_token")
    let copyPath = "nodes/" + copy.string("id")
    let renamed = try await browser(
      copyPath, "PATCH", ["name": "共享文档"],
      ["X-CSRF-Token": csrf, "If-Match": String(copy.int("revision"))])
    do {
      try await cloud.api(copyPath, "PATCH", ["name": "不应覆盖"], revision: copy.int("revision"))
      XCTFail("应当拒绝过期版本")
    } catch let e as Problem { XCTAssertEqual(e.status, 412) }
    let remote = try await cloud.api(copyPath)
    XCTAssertEqual(remote.string("name"), renamed.string("name"))
    let trash = try await cloud.api(
      "node-actions", "POST",
      [
        "items": [
          ["node": remote.string("id"), "action": "trash", "revision": remote.int("revision")]
        ]
      ])
    XCTAssertEqual(trash.list().first?.int("status"), 200)
    let trashed = try await cloud.api("trash").list().first
    try await cloud.api(
      "trash/" + remote.string("id") + "/restore", "POST", [:],
      revision: try XCTUnwrap(trashed).int("revision"))
    let temp = try directory(URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: temp) }
    let file = temp.appendingPathComponent("fixture")
    let out = temp.appendingPathComponent("out")
    let first = Data(repeating: 47, count: 4_194_304)
    try first.write(to: file)
    let f = try FileHandle(forWritingTo: file)
    try f.seekToEnd()
    try f.write(contentsOf: Data("end".utf8))
    try f.close()
    let sum = try checksum(file)
    let size = first.count + 3
    let data: JSON = ["parent_id": root, "name": "合成样本.bin", "size": size, "sha256": sum]
    let key = UUID().uuidString
    let upload = try await cloud.api("uploads", "POST", data, key: key)
    let path = "uploads/" + upload.string("id")
    _ = try await cloud.send(
      path, "PATCH", body: first,
      headers: [
        "Content-Type": "application/octet-stream", "Upload-Offset": "0",
        "Upload-Checksum": SHA256.hash(data: first).hex,
      ])
    let resumed = try await cloud.api("uploads", "POST", data, key: key)
    XCTAssertEqual(resumed.int("offset"), first.count)
    let result = try await cloud.upload(file, session: resumed, sum: sum)
    let replay = try await cloud.upload(file, session: cloud.api(path), sum: sum)
    XCTAssertEqual(result.string("node_id"), replay.string("node_id"))
    try first.prefix(2).write(to: out)
    try await cloud.download(
      "nodes/" + result.string("node_id") + "/content", to: out, size: size, sum: sum)
    XCTAssertEqual(try checksum(out), sum)
    // 模拟进程退出前队列已持久化，下载片段留在磁盘。
    let queueFolder = try directory(temp.appendingPathComponent("queue"))
    var job = Job(
      name: "fixture.bin", path: "nodes/" + result.string("node_id") + "/content", size: size,
      sum: sum)
    job.state = "传输中"
    try first.prefix(10).write(to: job.url(queueFolder))
    try JSONEncoder().encode([job]).write(to: queueFolder.appendingPathComponent("queue.json"))
    let queue = try Transfers(cloud, queueFolder)
    try await queue.change(job.id, "已暂停")
    let restored = try Transfers(cloud, queueFolder)
    let waiting = await restored.jobs
    XCTAssertEqual(waiting.first?.state, "已暂停")
    try await restored.change(job.id, "等待中")
    for _ in 0..<100 {
      if await !restored.isRunning { break }
      try await Task.sleep(for: .milliseconds(100))
    }
    let completed = await restored.jobs
    XCTAssertEqual(completed.first?.state, "已完成")
    XCTAssertEqual(try checksum(job.url(queueFolder)), sum)
    try await restored.change(job.id, "移除")
    XCTAssertFalse(FileManager.default.fileExists(atPath: job.url(queueFolder).path))
    let mismatch = temp.appendingPathComponent("mismatch")
    do {
      try await cloud.download(
        try XCTUnwrap(job.path), to: mismatch, size: size, sum: String(repeating: "0", count: 64))
      XCTFail("If-Range 变化不能拼接 200 响应")
    } catch let error as Problem { XCTAssertTrue(error.localizedDescription.contains("原件已变化")) }
    XCTAssertEqual(try mismatch.resourceValues(forKeys: [.fileSizeKey]).fileSize, 0)
    let backup = try Backup(cloud, temp)
    let resource: JSON = [
      "key": "r0", "name": "fixture.bin", "media_type": "application/octet-stream", "role": "photo",
      "size": size, "sha256": sum,
    ]
    let asset: JSON = ["local_id": "p", "kind": "photo", "version": 1, "resources": [resource]]
    var m = await backup.manifest(.limited)
    m["assets"] = [asset]
    m["collections"] = [
      ["local_id": "folder", "kind": "folder", "title": "旅行"],
      ["local_id": "album", "kind": "album", "parent": "folder", "title": "东京"],
    ]
    m["members"] = [["asset": "p", "album": "album"]]
    let dir = try directory(temp.appendingPathComponent("library/resources"))
    try FileManager.default.copyItem(at: file, to: dir.appendingPathComponent("r0"))
    // 模拟应用在服务端留有未完成槽位时退出。重建 actor 后用同一清单恢复。
    let basePath = temp.appendingPathComponent("library")
    let ledger = basePath.appendingPathComponent("index.json")
    let pending = basePath.appendingPathComponent("pending.json")
    try await backup.write(["epoch": m.string("epoch"), "sequence": 0], ledger)
    let journal: JSON = ["body": m, "stamp": "test"]
    try await backup.write(journal, pending)
    let initial = try await cloud.api("backup-batches", "POST", m)
    let slot = try XCTUnwrap(initial.list("slots").first)
    let slotPath = "backup-batches/" + initial.string("id") + "/slots/" + slot.string("id")
    let uploadSlot = try await cloud.api(slotPath, "POST", [:])
    _ = try await cloud.send(
      "uploads/" + uploadSlot.string("id"), "PATCH", body: first,
      headers: [
        "Content-Type": "application/octet-stream", "Upload-Offset": "0",
        "Upload-Checksum": SHA256.hash(data: first).hex,
      ])
    let restarted = try Backup(cloud, temp)
    let saved = try XCTUnwrap(Backup.read(pending))
    try await restarted.retry(saved)
    XCTAssertFalse(FileManager.default.fileExists(atPath: pending.path))
    // 服务端已提交但客户端没收到应答，重放仍然只产生一个版本。
    try await backup.write(journal, pending)
    try await restarted.retry(saved)
    let state = try await cloud.api("backup-state?epoch=" + m.string("epoch"))
    XCTAssertEqual(state.int("sequence"), 1)
    XCTAssertEqual(state["coverage_complete"] as? Bool, false)
    let album = try await cloud.api("albums").list().first { $0.string("title") == "东京" }
    let timeline = try await cloud.api("assets?album=" + XCTUnwrap(album).string("id"))
    XCTAssertEqual(timeline.list().count, 1)
    let published = try XCTUnwrap(timeline.list().first)
    var changes = await restarted.manifest(.limited)
    changes["collections"] = [
      ["local_id": "folder2", "kind": "folder", "title": "日本", "parent": "folder"],
      ["local_id": "album2", "kind": "album", "title": "京都", "parent": "folder2"],
    ]
    changes["members"] = [["asset": "p", "album": "album2", "position": 5]]
    try await restarted.commit(changes)
    var move = await restarted.manifest(.limited)
    move["collections"] = [
      ["local_id": "album2", "kind": "album", "title": "关西", "parent": "folder"]
    ]
    try await restarted.commit(move)
    let albums = try await cloud.api("albums").list()
    let moved = try XCTUnwrap(albums.first { $0.string("title") == "关西" })
    XCTAssertEqual(moved.string("parent"), album?.string("parent"))
    let secondAlbum = try await cloud.api("assets?album=" + moved.string("id"))
    XCTAssertEqual(secondAlbum.list().first?.string("id"), published.string("id"))
    let detail = try await cloud.api("assets/" + published.string("id"))
    XCTAssertEqual(detail.list("resources").count, 1)
    XCTAssertEqual((detail["albums"] as? [String])?.count, 2)
    // 这里只测逻辑配对与角色保留，合成字节不证明系统能解码 Live Photo / RAW。
    for (kind, roles) in [
      ("live", ["photo", "pairedVideo"]), ("raw", ["photo", "resource4", "adjustmentData"]),
    ] {
      _ = try directory(dir)
      var resources = [JSON]()
      for (i, role) in roles.enumerated() {
        let data = Data((kind + role).utf8)
        let key = "r" + String(i)
        try data.write(to: dir.appendingPathComponent(key))
        resources.append([
          "key": key, "name": role + ".bin", "media_type": "application/octet-stream", "role": role,
          "size": data.count, "sha256": SHA256.hash(data: data).hex,
        ])
      }
      var manifest = await restarted.manifest(.limited)
      manifest["assets"] = [["local_id": kind, "version": 1, "kind": kind, "resources": resources]]
      if kind == "live" {
        try FileManager.default.removeItem(at: dir.appendingPathComponent("r1"))
        do {
          try await restarted.commit(manifest)
          XCTFail("缺件不能发布")
        } catch {
          let before = try await cloud.api("assets")
          XCTAssertFalse(before.list().contains { $0.string("kind") == kind })
        }
        try Data("livepairedVideo".utf8).write(to: dir.appendingPathComponent("r1"))
        try await restarted.retry(XCTUnwrap(Backup.read(pending)))
      } else {
        try await restarted.commit(manifest)
      }
      let page = try await cloud.api("assets")
      let id = try XCTUnwrap(page.list().first { $0.string("kind") == kind }).required("id")
      let restored = try await cloud.api("assets/" + id)
      XCTAssertEqual(restored.list("resources").map { $0.string("role") }, roles)
    }
    try await cloud.api("sessions/current", "DELETE")
    do {
      try await cloud.api("nodes")
      XCTFail()
    } catch let e as Problem { XCTAssertEqual(e.status, 401) }
  }
}
