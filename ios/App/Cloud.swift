import Foundation
import Security

typealias JSON = [String: Any]
extension Dictionary where Key == String, Value == Any {
  func string(_ k: String) -> String { self[k] as? String ?? "" }
  func int(_ k: String) -> Int { self[k] as? Int ?? 0 }
  func double(_ k: String) -> Double { (self[k] as? NSNumber)?.doubleValue ?? 0 }
  func list(_ k: String = "items") -> [JSON] { self[k] as? [JSON] ?? [] }
  func required(_ k: String) throws -> String {
    guard !string(k).isEmpty else { throw Problem("服务器缺少字段 \(k)") }
    return string(k)
  }
}
struct Problem: LocalizedError {
  let errorDescription: String?
  let status: Int
  init(_ message: String, _ code: Int = 0) {
    errorDescription = message
    status = code
  }
}
struct Account: Codable {
  let base: URL, user: String, device: String, access: String, refresh: String
  init(_ base: URL, _ user: String, _ data: JSON) throws {
    self.base = base
    self.user = user
    device = try data.required("device_id")
    access = try data.required("access_token")
    refresh = try data.required("refresh_token")
  }
  static let query: JSON = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: "com.zhwayne.privatecloud.iphone",
    kSecAttrAccount as String: "session",
  ]
  static func load() throws -> Account? {
    var result: CFTypeRef?
    let status = SecItemCopyMatching(
      query.merging([kSecReturnData as String: true]) { $1 } as CFDictionary, &result)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let data = result as? Data else { throw Problem("请解锁设备后重试") }
    return try JSONDecoder().decode(Self.self, from: data)
  }
  func save() throws {
    let changes: JSON = [
      kSecValueData as String: try JSONEncoder().encode(self),
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
    ]
    var status = SecItemUpdate(Self.query as CFDictionary, changes as CFDictionary)
    if status == errSecItemNotFound {
      status = SecItemAdd(Self.query.merging(changes) { $1 } as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw Problem("无法保存登录凭证") }
  }
  static func clear() throws {
    let s = SecItemDelete(query as CFDictionary)
    guard s == errSecSuccess || s == errSecItemNotFound else { throw Problem("无法清除登录凭证") }
  }
}
final class Direct: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession, task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) { completionHandler(nil) }
}
actor Cloud {
  static let session: URLSession = {
    let c = URLSessionConfiguration.ephemeral
    c.httpShouldSetCookies = false
    c.httpCookieStorage = nil
    c.urlCache = nil
    c.httpMaximumConnectionsPerHost = 4
    // 超时让故障尽快可见，而不是长时间停在“正在上传”。大文件整体时限单独放宽。
    c.timeoutIntervalForRequest = 30
    c.timeoutIntervalForResource = 1800
    return URLSession(configuration: c, delegate: Direct(), delegateQueue: nil)
  }()
  private var account: Account
  private var renewal: Task<Account, Error>?
  private var closed = false
  let device: String
  init(_ value: Account) {
    account = value
    device = value.device
  }
  static func address(_ raw: String) throws -> URL {
    guard let u = URLComponents(string: raw.trimmingCharacters(in: .whitespacesAndNewlines)),
      let host = u.host, !host.isEmpty, u.user == nil, u.password == nil, u.query == nil,
      u.fragment == nil, ["", "/"].contains(u.path), let url = u.url
    else { throw Problem("请输入服务器地址，不含路径和账号") }
    #if DEBUG && targetEnvironment(simulator)
      if host == "127.0.0.1", u.scheme == "http" { return url }
    #endif
    guard u.scheme == "https" else { throw Problem("请使用受信任的 HTTPS 地址") }
    return url
  }
  static func decode(_ data: Data, _ response: URLResponse) throws -> JSON {
    guard let r = response as? HTTPURLResponse else { throw Problem("无效响应") }
    if r.statusCode == 204 { return [:] }
    if r.statusCode == 202 { return ["pending": true] }
    guard r.statusCode == 200 else {
      let errors = [
        401: "登录已失效或账号密码错误", 403: "没有操作权限", 409: "内容冲突，请刷新后重试", 410: "上传已过期", 412: "内容已更改，请刷新",
        429: "操作过于频繁，请稍后重试", 507: "服务器空间不足",
      ]
      throw Problem(errors[r.statusCode] ?? "请求失败（\(r.statusCode)）", r.statusCode)
    }
    guard let value = try JSONSerialization.jsonObject(with: data) as? JSON else {
      throw Problem("无法读取服务器响应")
    }
    return value
  }
  static func auth(_ base: URL, _ path: String, _ body: JSON? = nil) async throws -> JSON {
    var request = URLRequest(url: base.appendingPathComponent("api/v1/" + path))
    if let body {
      request.httpMethod = "POST"
      request.httpBody = try JSONSerialization.data(withJSONObject: body)
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    }
    let (data, r) = try await session.data(for: request)
    return try decode(data, r)
  }
  static func login(_ raw: String, _ user: String, _ password: String) async throws -> Account {
    let base = try address(raw)
    guard try await auth(base, "health").string("status") == "ok" else {
      throw Problem("未找到 PrivateCloud 服务")
    }
    let a = try await Account(
      base, user,
      auth(base, "device-sessions", ["username": user, "password": password, "label": "iPhone"]))
    try a.save()
    return a
  }
  // 多个请求同时过期时只能轮换一次，防止旧令牌覆盖新凭证。
  private func renew(_ old: Account) async throws {
    guard account.access == old.access else { return }
    if let renewal {
      account = try await renewal.value
      return
    }
    let t = Task<Account, Error> {
      let data = try await Self.auth(
        old.base, "device-sessions/refresh",
        ["device_id": old.device, "refresh_token": old.refresh])
      let a = try Account(old.base, old.user, data)
      guard !closed, a.device == old.device else { throw CancellationError() }
      try a.save()
      return a
    }
    renewal = t
    defer { renewal = nil }
    do { account = try await t.value } catch let e as Problem where e.status == 401 {
      await MainActor.run { NotificationCenter.default.post(name: .expired, object: old.device) }
      throw e
    }
  }
  func moviePreview(_ id: String) async throws -> URL {
    for _ in 0..<50 {
      try Task.checkCancellation()
      let old = account
      guard !closed else { throw CancellationError() }
      var request = URLRequest(
        url: old.base.appendingPathComponent("api/v1/assets/" + id + "/preview"))
      request.setValue("Bearer " + old.access, forHTTPHeaderField: "Authorization")
      let (file, response) = try await Self.session.download(for: request)
      defer { try? FileManager.default.removeItem(at: file) }
      guard !closed, let r = response as? HTTPURLResponse else { throw CancellationError() }
      if r.statusCode == 401 {
        try await renew(old)
        continue
      }
      if r.statusCode == 202 {
        try await Task.sleep(for: .seconds(1))
        continue
      }
      guard r.statusCode == 200, r.mimeType == "video/mp4" else { throw Problem("该视频无法生成预览") }
      let local = URL.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mp4")
      try FileManager.default.moveItem(at: file, to: local)
      return local
    }
    throw Problem("视频仍在处理")
  }
  func close() {
    closed = true
    renewal?.cancel()
  }
  func send(
    _ path: String, _ method: String = "GET", body: Data? = nil, headers: [String: String] = [:],
    cellular: Bool = true, file: URL? = nil
  ) async throws -> (Data, HTTPURLResponse) {
    for attempt in 0...1 {
      try Task.checkCancellation()
      let old = account
      guard !closed,
        let url = URL(string: old.base.appendingPathComponent("api/v1").absoluteString + "/" + path)
      else { throw CancellationError() }
      var req = URLRequest(url: url)
      req.httpMethod = method
      req.allHTTPHeaderFields = headers
      req.allowsCellularAccess = cellular
      req.setValue("Bearer " + old.access, forHTTPHeaderField: "Authorization")
      let pair: (Data, URLResponse)
      if let file {
        pair = try await Self.session.upload(for: req, fromFile: file)
      } else if headers["Range"] != nil {
        // If-Range 不命中时服务器会回整件。先落临时文件，绝不把整件装进内存。
        let (url, response) = try await Self.session.download(for: req)
        defer { try? FileManager.default.removeItem(at: url) }
        if (response as? HTTPURLResponse)?.statusCode == 206 {
          let f = try FileHandle(forReadingFrom: url)
          defer { try? f.close() }
          let chunk = try f.read(upToCount: 4_194_305) ?? Data()
          guard chunk.count <= 4_194_304 else { throw Problem("下载块超过上限") }
          pair = (chunk, response)
        } else {
          pair = (Data(), response)
        }
      } else {
        req.httpBody = body
        pair = try await Self.session.data(for: req)
      }
      guard !closed, let r = pair.1 as? HTTPURLResponse else { throw CancellationError() }
      if r.statusCode == 401 && attempt == 0 {
        try await renew(old)
        continue
      }
      if !(200...299).contains(r.statusCode) { _ = try Self.decode(pair.0, r) }
      return (pair.0, r)
    }
    throw Problem("需要重新登录")
  }
  @discardableResult func api(
    _ path: String, _ method: String = "GET", _ body: JSON? = nil, revision: Int? = nil,
    key: String? = nil, cellular: Bool = true
  ) async throws -> JSON {
    var h = ["Content-Type": "application/json"]
    if let revision { h["If-Match"] = String(revision) }
    if method == "POST" { h["Idempotency-Key"] = key ?? UUID().uuidString }
    let (data, r) = try await send(
      path, method, body: try body.map { try JSONSerialization.data(withJSONObject: $0) },
      headers: h, cellular: cellular)
    return try Self.decode(data, r)
  }
}
extension Notification.Name { static let expired = Notification.Name("expired") }
