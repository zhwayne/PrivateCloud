import CryptoKit
import XCTest

@testable import PrivateCloud

final class CloudTests: XCTestCase {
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
    try await backup.commit(m, stamp: "test")
    let state = try await cloud.api("backup-state?epoch=" + m.string("epoch"))
    XCTAssertEqual(state.int("sequence"), 1)
    XCTAssertEqual(state["coverage_complete"] as? Bool, false)
    let album = try await cloud.api("albums").list().first { $0.string("title") == "东京" }
    let timeline = try await cloud.api("assets?album=" + XCTUnwrap(album).string("id"))
    XCTAssertEqual(timeline.list().count, 1)
    try await cloud.api("sessions/current", "DELETE")
    do {
      try await cloud.api("nodes")
      XCTFail()
    } catch let e as Problem { XCTAssertEqual(e.status, 401) }
  }
}
