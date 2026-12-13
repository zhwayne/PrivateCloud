import CryptoKit
import Photos
import UIKit
import XCTest

@testable import PrivateCloud

final class CloudTests: XCTestCase {
  @MainActor func testGalleryPageOverlap() {
    var sections = [Gallery.Section]()
    var seen = Set<String>()
    let rows: [JSON] = (0..<10000).map { ["id": String($0)] }
    for offset in stride(from: 0, to: rows.count, by: 89) {
      Gallery.appendPage(
        Array(rows.dropFirst(offset).prefix(90)), album: true, sections: &sections, seen: &seen)
    }
    XCTAssertEqual(sections.count, 1)
    XCTAssertEqual(sections.first?.items.map { $0.string("id") }, rows.map { $0.string("id") })
    sections = []
    seen = []
    Gallery.appendPage([rows[2]], album: false, sections: &sections, seen: &seen)
    Gallery.appendPage([rows[2], rows[0]], album: false, sections: &sections, seen: &seen)
    XCTAssertEqual(sections.first?.items.map { $0.string("id") }, ["2", "0"])
  }
  @MainActor func testInterfaceAssets() throws {
    for symbol in ["folder", "photo.stack", "gearshape", "trash"] {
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
    // 选择态同时有勾选形状和描边，非仅颜色；破坏性菜单使用系统属性。
    tile.mark(true)
    XCTAssertFalse(tile.check.isHidden)
    XCTAssertEqual(tile.layer.borderWidth, 3)
    tile.mark(false)
    XCTAssertTrue(tile.check.isHidden)
    XCTAssertEqual(tile.layer.borderWidth, 0)
    let destructive = action("删除", "trash", destructive: true) {}
    XCTAssertTrue(destructive.attributes.contains(.destructive))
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
    _ = try directory(job.folder(queueFolder))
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
    XCTAssertFalse(FileManager.default.fileExists(atPath: job.folder(queueFolder).path))
    let mismatch = temp.appendingPathComponent("mismatch")
    do {
      try await cloud.download(
        try XCTUnwrap(job.path), to: mismatch, size: size, sum: String(repeating: "0", count: 64))
      XCTFail("If-Range 变化不能拼接 200 响应")
    } catch let error as Problem { XCTAssertTrue(error.localizedDescription.contains("原件已变化")) }
    XCTAssertEqual(try mismatch.resourceValues(forKeys: [.fileSizeKey]).fileSize, 0)
    let backup = try Backup(cloud, temp, findAsset: { _ in nil })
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
    let restarted = try Backup(cloud, temp, findAsset: { _ in nil })
    let saved = try XCTUnwrap(Backup.read(pending))
    try await restarted.retry(saved)
    XCTAssertFalse(FileManager.default.fileExists(atPath: pending.path))
    // 服务端已提交但客户端没收到应答：崩溃发生在清理前，暂存件仍在，重放只产生一个版本。
    _ = try directory(dir)
    try FileManager.default.copyItem(at: file, to: dir.appendingPathComponent("r0"))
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
    let independent = try await cloud.api(
      "albums/" + moved.string("id") + "/copies", "POST", ["title": "独立副本"],
      revision: moved.int("revision"))
    let copyID = independent.string("id")
    let item: JSON = ["id": published.string("id"), "revision": published.int("revision")]
    let cover: JSON = ["action": "cover", "album": copyID, "revision": 1, "items": [item]]
    let coverKey = UUID().uuidString
    for _ in 0..<2 { try await cloud.api("photo-actions", "POST", cover, key: coverKey) }
    let copied = try await cloud.api("albums/" + copyID)
    XCTAssertEqual(copied.string("cover"), published.string("id"))
    XCTAssertEqual(copied.int("revision"), 2)
    try await cloud.api(
      "photo-actions", "POST",
      ["action": "remove", "album": copyID, "revision": 2, "items": [item]])
    let empty = try await cloud.api("albums/" + copyID)
    XCTAssertEqual(empty.int("asset_count"), 0)
    try await cloud.api("albums/" + copyID, "DELETE", revision: empty.int("revision"))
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

  func testJobNamesPreserveOriginalFile() throws {
    let root = try directory(URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: root) }
    let job = Job(name: "旅行/东京:01.jpg", parent: "root", size: 3, sum: "x")
    let url = job.url(root)
    XCTAssertEqual(url.lastPathComponent, "旅行_东京_01.jpg")
    XCTAssertEqual(url.deletingLastPathComponent().lastPathComponent, job.id)
    XCTAssertEqual(job.folder(root).lastPathComponent, job.id)
    XCTAssertEqual(
      Job(name: "..", parent: "root", size: 1, sum: "").url(root).lastPathComponent, "file")
  }

  func testLocalDayGrouping() throws {
    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let date = try XCTUnwrap(iso.date(from: "2026-12-13T23:30:00.000Z"))
    let key = DateFormatter()
    key.locale = Locale(identifier: "en_US_POSIX")
    key.dateFormat = "yyyy-MM-dd"
    key.timeZone = .current
    let expected = key.string(from: date)
    let day = Gallery.day("2026-12-13T23:30:00.000Z")
    XCTAssertEqual(day.0, expected)
    // 分组按设备时区，标题与图库的中文界面一致，不依赖模拟器的系统语言。
    key.dateFormat = "yyyy年M月d日"
    XCTAssertEqual(day.1, key.string(from: date))
    key.dateFormat = "yyyy-MM-dd"
    XCTAssertEqual(Gallery.day("").0, "")
    let noon = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-13T10:00:00Z"))
    XCTAssertEqual(Gallery.day("2026-12-13T10:00:00+00:00").0, key.string(from: noon))
    XCTAssertEqual(Gallery.duration(0), "")
    XCTAssertEqual(Gallery.duration(65), "1:05")
    XCTAssertEqual(Gallery.duration(3661), "1:01:01")
  }

  func testStampTracksVisibleMetadata() {
    let base = Backup.stampKey(
      modification: 10, favorite: false, names: ["a.heic"], creation: 5, location: "1,2")
    XCTAssertEqual(
      base,
      Backup.stampKey(
        modification: 10, favorite: false, names: ["a.heic"], creation: 5, location: "1,2"))
    XCTAssertNotEqual(
      base,
      Backup.stampKey(
        modification: 11, favorite: false, names: ["a.heic"], creation: 5, location: "1,2"))
    XCTAssertNotEqual(
      base,
      Backup.stampKey(
        modification: 10, favorite: true, names: ["a.heic"], creation: 5, location: "1,2"))
    XCTAssertNotEqual(
      base,
      Backup.stampKey(
        modification: 10, favorite: false, names: ["b.heic"], creation: 5, location: "1,2"))
    XCTAssertNotEqual(
      base,
      Backup.stampKey(
        modification: 10, favorite: false, names: ["a.heic"], creation: 6, location: "1,2"))
    XCTAssertNotEqual(
      base,
      Backup.stampKey(
        modification: 10, favorite: false, names: ["a.heic"], creation: 5, location: "3,4"))
  }

  func testAlbumMembershipDiffKeepsHistory() {
    let old: [JSON] = [
      ["album": "A", "asset": "p", "position": 0], ["album": "B", "asset": "p", "position": 2],
      ["album": "A", "asset": "q", "position": 1], ["album": "gone", "asset": "p", "position": 0],
      ["album": "B", "asset": "deleted", "position": 0],
    ]
    // 一图多相册：只有位置变化的 B 会重发，未变化的 A 不重复提交。
    let current: [JSON] = [
      ["album": "A", "asset": "p", "position": 0], ["album": "B", "asset": "p", "position": 0],
      ["album": "A", "asset": "q", "position": 1],
    ]
    let changes = Backup.memberChanges(
      old, current, visible: ["p", "q"], albums: ["A", "B"])
    XCTAssertEqual(
      changes.filter { $0.string("asset") == "p" && $0.string("album") == "B" }.count, 1)
    XCTAssertTrue(
      changes.contains {
        $0.string("album") == "B" && $0.string("asset") == "p" && $0.int("position") == 0
      })
    // 缺失资产、缺失相册的关系一律保留；只有仍可见的双方才解绑。
    XCTAssertFalse(
      changes.contains { $0.string("album") == "B" && $0.string("asset") == "deleted" })
    XCTAssertFalse(changes.contains { $0.string("album") == "gone" })
    XCTAssertFalse(changes.contains { ($0["removed"] as? Bool) == true })
    // 相册仍在、资产仍可见但从相册移出：只提交解绑。
    let removed = Backup.memberChanges(
      old, current.filter { !($0.string("album") == "A" && $0.string("asset") == "q") },
      visible: ["p", "q"], albums: ["A", "B"])
    XCTAssertTrue(
      removed.contains {
        $0.string("album") == "A" && $0.string("asset") == "q" && $0["removed"] as? Bool == true
      })
  }

  func testBackupProgressRestart() async throws {
    let cloud = try offlineCloud()
    let temp = try directory(URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: temp) }
    let library = temp.appendingPathComponent("library")
    _ = try directory(library)
    var rows = (0..<250).map {
      BackupTask(id: "a\($0)", name: "照片 \($0)", kind: "photo", state: .waiting)
    }
    rows[3].state = .failed
    rows[3].message = "网络失败"
    rows[4].state = .uploading
    rows[5].state = .verifying
    rows[6].state = .done
    try JSONEncoder().encode(rows).write(to: library.appendingPathComponent("progress.json"))
    let backup = try Backup(cloud, temp, findAsset: { _ in nil })
    let (total, first) = await backup.page(nil, 0, 100)
    XCTAssertEqual(total, 250)
    XCTAssertEqual(first.count, 100)
    let (_, tail) = await backup.page(nil, 200, 100)
    XCTAssertEqual(tail.count, 50)
    let (failedTotal, failed) = await backup.page(.failed, 0, 10)
    XCTAssertEqual(failedTotal, 1)
    XCTAssertEqual(failed.first?.message, "网络失败")
    // 中断状态不能算完成：两个临时态都回到待处理。
    let (waitingTotal, waiting) = await backup.page(.waiting, 0, 4)
    XCTAssertEqual(waitingTotal, 248)
    XCTAssertTrue(waiting.contains { $0.message == "上次中断，等待重新扫描" })
    let status = await backup.status
    XCTAssertEqual(status.failed, 1)
    XCTAssertEqual(status.total, 250)
  }

  func testBackupRecoveryStates() async throws {
    let cloud = try offlineCloud()
    let temp = try directory(URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: temp) }
    let library = temp.appendingPathComponent("library")
    _ = try directory(library)
    let backup = try Backup(cloud, temp, findAsset: { _ in nil })
    var manifest = await backup.manifest(.limited)
    let epoch = manifest.string("epoch")
    manifest["assets"] = [
      [
        "local_id": "missing-asset", "version": 1, "kind": "photo",
        "resources": [
          [
            "key": "r0", "role": "photo", "name": "missing.jpg", "media_type": "image/jpeg",
            "size": 1, "sha256": String(repeating: "0", count: 64),
          ]
        ],
      ]
    ]
    do {
      try await backup.commit(manifest)
      XCTFail("暂存对应的照片已不在图库时必须停止提交")
    } catch {
      XCTAssertTrue(error.localizedDescription.contains("已不在图库"), error.localizedDescription)
    }
    // 待恢复清单保留，重启后必须显式处置，不能自动计为完成。
    let pending = library.appendingPathComponent("pending.json")
    XCTAssertTrue(FileManager.default.fileExists(atPath: pending.path))
    let restarted = try Backup(cloud, temp, findAsset: { _ in nil })
    let blocked = await restarted.status
    XCTAssertEqual(blocked.blocker, .pending)
    try await restarted.discardPending()
    XCTAssertFalse(FileManager.default.fileExists(atPath: pending.path))
    let cleared = await restarted.status
    XCTAssertEqual(cleared.blocker, .none)
    // 重建序列只改本地 epoch 与序号，不触碰云端历史。
    try await restarted.resetChain()
    let ledger = try XCTUnwrap(Backup.read(library.appendingPathComponent("index.json")))
    XCTAssertEqual(ledger.int("sequence"), 0)
    XCTAssertNotEqual(ledger.string("epoch"), epoch)
    // 本地记录损坏时保留原文件并另起序列，不能拒绝启动。
    try Data("not json".utf8).write(to: library.appendingPathComponent("index.json"))
    let recovered = try Backup(cloud, temp, findAsset: { _ in nil })
    let status = await recovered.status
    XCTAssertTrue(status.warning.contains("损坏"))
    XCTAssertTrue(
      FileManager.default.fileExists(
        atPath: library.appendingPathComponent("index.damaged.json").path))
  }

  func testSecondSourceIsIndependent() async throws {
    let env = ProcessInfo.processInfo.environment
    guard let url = env["PC_ISOLATED_URL"], let password = env["PC_FIXTURE"] else {
      throw XCTSkip("请运行 ios/verify.py")
    }
    let base = try Cloud.address(url)
    let temp = try directory(URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: temp) }
    func session(_ label: String) async throws -> Cloud {
      let data = try await Cloud.auth(
        base, "device-sessions", ["username": "admin", "password": password, "label": label])
      return Cloud(try Account(base, "admin", data))
    }
    let first = try await session("source-a")
    let second = try await session("source-b")
    let one = try Backup(first, temp.appendingPathComponent("a"), findAsset: { _ in nil })
    let two = try Backup(second, temp.appendingPathComponent("b"), findAsset: { _ in nil })
    var a = await one.manifest(.limited)
    a["collections"] = [["local_id": "album-x", "kind": "album", "title": "旧来源相册"]]
    try await one.commit(a)
    var b = await two.manifest(.limited)
    b["collections"] = [["local_id": "album-x", "kind": "album", "title": "新来源相册"]]
    try await two.commit(b)
    let albums = try await first.api("albums").list()
    let rows = albums.filter { ["旧来源相册", "新来源相册"].contains($0.string("title")) }
    XCTAssertEqual(rows.count, 2)
    XCTAssertEqual(Set(rows.map { $0.string("source") }).count, 2)
    // 新来源不会认领旧来源的集合：两者的来源标识必须不同且都不为空。
    let sources = Set(rows.map { $0.string("source") })
    XCTAssertEqual(sources.count, 2)
    XCTAssertFalse(sources.contains(""))
  }

  /// 在模拟器图库上真实增删相册成员、调整顺序、移动层级与切换收藏，验证差异规则。
  /// 资产本身不新建也不删除：系统对删除照片会弹确认，无法在自动化里稳定复现。
  func testAlbumStructureFollowsRealLibrary() async throws {
    guard PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
      throw XCTSkip("需要完整照片权限，请用 ios/verify.py 运行")
    }
    let images = PHAsset.fetchAssets(with: .image, options: nil)
    guard images.count >= 3 else { throw XCTSkip("合成图库不足 3 张照片") }
    let picked = (0..<3).map { images.object(at: $0) }
    let visible = Set(picked.map { $0.localIdentifier })
    // 系统删除相册和照片都会弹确认，自动化里无法应答；改用随机后缀避免同一模拟器重复运行时重名。
    let tag = String(UUID().uuidString.prefix(6))
    let folderTitle = "隔离-旅程-" + tag
    let tokyoTitle = "隔离-东京-" + tag
    let kyotoTitle = "隔离-京都-" + tag
    let nestedTitle = "隔离-关西-" + tag

    // 初始结构：一个文件夹下两个相册，照片 p0 同时属于两个相册。
    try await PHPhotoLibrary.shared().performChanges {
      let folder = PHCollectionListChangeRequest.creationRequestForCollectionList(
        withTitle: folderTitle)
      let tokyo = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(
        withTitle: tokyoTitle)
      let kyoto = PHAssetCollectionChangeRequest.creationRequestForAssetCollection(
        withTitle: kyotoTitle)
      folder.addChildCollections(
        [
          tokyo.placeholderForCreatedAssetCollection, kyoto.placeholderForCreatedAssetCollection,
        ] as NSArray)
      tokyo.addAssets(picked as NSArray)
      kyoto.addAssets([picked[0]] as NSArray)
    }
    let folder = try XCTUnwrap(Self.collectionList(folderTitle))
    let tokyo = try XCTUnwrap(Self.album(tokyoTitle))
    let kyoto = try XCTUnwrap(Self.album(kyotoTitle))
    // 收藏状态必须还原，否则后续人工核对会看到被改动的样本。
    let target = picked[0]
    addTeardownBlock {
      try await PHPhotoLibrary.shared().performChanges {
        let asset = PHAsset.fetchAssets(
          withLocalIdentifiers: [target.localIdentifier], options: nil
        ).firstObject
        if let asset { PHAssetChangeRequest(for: asset).isFavorite = false }
      }
    }

    func snapshot() throws -> (cols: [JSON], members: [JSON]) {
      var cols = [JSON]()
      var members = [JSON]()
      try Backup.collect(
        PHCollection.fetchTopLevelUserCollections(with: nil), nil, visible, &cols, &members)
      return (cols, members)
    }
    func ordered(_ album: String, _ rows: [JSON]) -> [String] {
      rows.filter { $0.string("album") == album }
        .sorted { $0.int("position") < $1.int("position") }
        .map { $0.string("asset") }
    }

    let first = try snapshot()
    let folderRow = try XCTUnwrap(first.cols.first { $0.string("title") == folderTitle })
    XCTAssertEqual(folderRow.string("kind"), "folder")
    XCTAssertTrue(folderRow.string("parent").isEmpty)
    XCTAssertEqual(
      first.cols.first { $0.string("title") == tokyoTitle }?.string("parent"),
      folderRow.string("local_id"))
    XCTAssertEqual(
      first.cols.first { $0.string("title") == kyotoTitle }?.string("parent"),
      folderRow.string("local_id"))
    XCTAssertEqual(Set(ordered(tokyo.localIdentifier, first.members)), visible)
    XCTAssertEqual(Set(ordered(tokyo.localIdentifier, first.members)).count, 3)
    // 一图多相册：同一资产在两处都按各自位置登记。
    XCTAssertEqual(ordered(kyoto.localIdentifier, first.members), [picked[0].localIdentifier])
    XCTAssertEqual(
      first.members.filter { $0.string("album") == tokyo.localIdentifier }
        .map { $0.int("position") }.sorted(), [0, 1, 2])
    let stampBefore = Backup.stamp(target, PHAssetResource.assetResources(for: target))

    // 调整相册内顺序：只重发位置变化的成员，资产指纹不变，原件不应重复上传。
    let order = ordered(tokyo.localIdentifier, first.members)
    try await PHPhotoLibrary.shared().performChanges {
      PHAssetCollectionChangeRequest(for: tokyo)?.moveAssets(at: IndexSet(integer: 1), to: 0)
    }
    let second = try snapshot()
    let moved = Backup.memberChanges(
      first.members, second.members, visible: visible,
      albums: [tokyo.localIdentifier, kyoto.localIdentifier])
    XCTAssertFalse(moved.isEmpty, "调整顺序必须产生位置差异")
    XCTAssertEqual(Set(ordered(tokyo.localIdentifier, second.members)), visible)
    let reordered = try XCTUnwrap(
      PHAsset.fetchAssets(withLocalIdentifiers: [order[0]], options: nil).firstObject)
    XCTAssertEqual(
      Backup.stamp(reordered, PHAssetResource.assetResources(for: reordered)), stampBefore,
      "相册顺序变化不是原件变化")

    // 成员从相册 A 移到相册 B：A 解绑，B 新增。
    let shifted = try XCTUnwrap(
      PHAsset.fetchAssets(withLocalIdentifiers: [order[2]], options: nil).firstObject)
    try await PHPhotoLibrary.shared().performChanges {
      PHAssetCollectionChangeRequest(for: tokyo)?.removeAssets([shifted] as NSArray)
      PHAssetCollectionChangeRequest(for: kyoto)?.addAssets([shifted] as NSArray)
    }
    let third = try snapshot()
    XCTAssertEqual(
      Set(ordered(tokyo.localIdentifier, third.members)), Set(order.prefix(2)))
    XCTAssertTrue(ordered(kyoto.localIdentifier, third.members).contains(order[2]))
    let diff = Backup.memberChanges(
      second.members, third.members, visible: visible,
      albums: [tokyo.localIdentifier, kyoto.localIdentifier])
    XCTAssertTrue(
      diff.contains {
        $0.string("album") == tokyo.localIdentifier && $0.string("asset") == order[2]
          && ($0["removed"] as? Bool) == true
      }, "从相册移出只解绑对应关系")
    XCTAssertTrue(
      diff.contains {
        $0.string("album") == kyoto.localIdentifier && $0.string("asset") == order[2]
          && $0["removed"] == nil
      })

    // 相册移动到新建的二级文件夹：层级应逐层反映，而不是拍平。
    try await PHPhotoLibrary.shared().performChanges {
      let nested = PHCollectionListChangeRequest.creationRequestForCollectionList(
        withTitle: nestedTitle)
      PHCollectionListChangeRequest(for: folder)?.addChildCollections(
        [
          nested.placeholderForCreatedCollectionList
        ] as NSArray)
      nested.addChildCollections([kyoto] as NSArray)
    }
    let fourth = try snapshot()
    let nested = try XCTUnwrap(Self.collectionList(nestedTitle))
    XCTAssertEqual(
      fourth.cols.first { $0.string("title") == nestedTitle }?.string("parent"),
      folder.localIdentifier)
    XCTAssertEqual(
      fourth.cols.first { $0.string("title") == kyotoTitle }?.string("parent"),
      nested.localIdentifier)
    XCTAssertEqual(ordered(kyoto.localIdentifier, fourth.members).contains(order[2]), true)

    // 收藏变化必须改变指纹（重新获取原件并递增版本），并同步反映到资产元数据来源。
    try await PHPhotoLibrary.shared().performChanges {
      PHAssetChangeRequest(for: target).isFavorite = true
    }
    let favored = try XCTUnwrap(
      PHAsset.fetchAssets(withLocalIdentifiers: [target.localIdentifier], options: nil).firstObject)
    XCTAssertTrue(favored.isFavorite)
    XCTAssertNotEqual(
      Backup.stamp(favored, PHAssetResource.assetResources(for: favored)), stampBefore,
      "收藏变化必须触发重新处理")
  }

  /// 队列与备份共用应用支持目录；队列启动清理不得删除备份记录，否则序列与指纹每次启动都丢失。
  func testQueueKeepsBackupState() async throws {
    let cloud = try offlineCloud()
    let root = try directory(URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
    defer { try? FileManager.default.removeItem(at: root) }
    let backup = try Backup(cloud, root, findAsset: { _ in nil })
    let ledger = root.appendingPathComponent("library/index.json")
    try await backup.write(["epoch": "kept", "sequence": 7], ledger)
    let marker = root.appendingPathComponent("library/pending.json")
    try await backup.write(["body": await backup.manifest(.limited)], marker)
    let orphan = try directory(root.appendingPathComponent(UUID().uuidString))
    _ = try Transfers(cloud, root)
    XCTAssertTrue(FileManager.default.fileExists(atPath: ledger.path), "队列清理删除了备份序列")
    XCTAssertTrue(FileManager.default.fileExists(atPath: marker.path), "队列清理删除了待恢复清单")
    XCTAssertFalse(FileManager.default.fileExists(atPath: orphan.path), "队列自己的孤儿目录必须清理")
    // 重新打开备份时仍能读到原序列，而不是被迫另起 epoch。
    let reopened = try Backup(cloud, root, findAsset: { _ in nil })
    let status = await reopened.status
    XCTAssertEqual(status.blocker, .pending)
    XCTAssertTrue(status.message.contains("待恢复"))
  }

  private static func album(_ title: String) -> PHAssetCollection? {
    let result = PHAssetCollection.fetchAssetCollections(
      with: .album, subtype: .albumRegular, options: nil)
    for i in 0..<result.count where result.object(at: i).localizedTitle == title {
      return result.object(at: i)
    }
    return nil
  }
  private static func collectionList(_ title: String) -> PHCollectionList? {
    let result = PHCollectionList.fetchCollectionLists(
      with: .folder, subtype: .any, options: nil)
    for i in 0..<result.count where result.object(at: i).localizedTitle == title {
      return result.object(at: i)
    }
    return nil
  }

  private func offlineCloud() throws -> Cloud {
    let account = try Account(
      URL(string: "https://example.org")!, "admin",
      ["device_id": "device", "access_token": "access", "refresh_token": "refresh"])
    return Cloud(account)
  }
}
