import CryptoKit
import Foundation

extension Digest { var hex: String { map { String(format: "%02x", $0) }.joined() } }
func checksum(_ url: URL) throws -> String {
  let f = try FileHandle(forReadingFrom: url)
  defer { try? f.close() }
  var hash = SHA256()
  while let data = try f.read(upToCount: 1024 * 1024), !data.isEmpty {
    try Task.checkCancellation()
    hash.update(data: data)
  }
  return hash.finalize().hex
}
func directory(_ url: URL) throws -> URL {
  var folder = url
  try FileManager.default.createDirectory(
    at: folder, withIntermediateDirectories: true,
    attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
  var v = URLResourceValues()
  v.isExcludedFromBackup = true
  try folder.setResourceValues(v)
  return folder
}
typealias ProgressBlock = @Sendable (Int) async -> Void
extension Cloud {
  func upload(
    _ file: URL, session: JSON, sum: String, cellular: Bool = true,
    progress: ProgressBlock = { _ in }
  ) async throws -> JSON {
    let id = try session.required("id")
    let path = "uploads/" + id
    let input = try FileHandle(forReadingFrom: file)
    defer { try? input.close() }
    let length = Int(try input.seekToEnd())
    var offset = session.int("offset")
    guard length == session.int("size"), offset >= 0, offset <= length,
      session.int("max_chunk_size") > 0
    else { throw Problem("上传状态不匹配") }
    try input.seek(toOffset: UInt64(offset))
    await progress(offset)
    let tmp = file.deletingLastPathComponent().appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: tmp) }
    while offset < length {
      try Task.checkCancellation()
      guard let d = try input.read(upToCount: min(4_194_304, session.int("max_chunk_size"))),
        !d.isEmpty
      else { throw Problem("原件读取中断") }
      try d.write(to: tmp, options: .atomic)
      let (_, r) = try await send(
        path, "PATCH",
        headers: [
          "Content-Type": "application/octet-stream", "Upload-Offset": String(offset),
          "Upload-Checksum": SHA256.hash(data: d).hex,
        ], cellular: cellular, file: tmp)
      offset += d.count
      guard r.statusCode == 204, r.value(forHTTPHeaderField: "Upload-Offset") == String(offset)
      else { throw Problem("分块偏移异常") }
      await progress(offset)
    }
    let result = try await api(
      path + "/complete", "POST", ["sha256": sum], key: id, cellular: cellular)
    guard result.string("sha256") == sum, result.int("size") == length else {
      throw Problem("上传校验失败")
    }
    return result
  }
  func download(
    _ path: String, to file: URL, size: Int, sum: String, progress: ProgressBlock = { _ in }
  ) async throws {
    let fm = FileManager.default
    guard sum.count == 64, size >= 0 else { throw Problem("缺少原件摘要") }
    if !fm.fileExists(atPath: file.path) { try Data().write(to: file) }
    let output = try FileHandle(forWritingTo: file)
    defer { try? output.close() }
    var start = Int(try output.seekToEnd())
    if start > size {
      try output.truncate(atOffset: 0)
      start = 0
    }
    let etag = "\"" + sum + "\""
    while start < size {
      let end = min(size - 1, start + 4_194_303)
      let (data, r) = try await send(
        path, headers: ["If-Range": etag, "Range": "bytes=\(start)-\(end)"])
      guard r.statusCode == 206, r.value(forHTTPHeaderField: "ETag") == etag,
        r.value(forHTTPHeaderField: "Content-Range") == "bytes \(start)-\(end)/\(size)",
        data.count == end - start + 1
      else { throw Problem("原件已变化，请重新下载") }
      try output.write(contentsOf: data)
      start += data.count
      await progress(start)
    }
    guard try checksum(file) == sum else {
      try output.truncate(atOffset: 0)
      throw Problem("下载校验失败")
    }
  }
}
struct Job: Codable, Identifiable, Equatable {
  var id = UUID().uuidString
  var name: String, parent: String? = nil, path: String? = nil, size: Int, sum: String
  var offset = 0, state = "等待中", remote: String?, key = UUID().uuidString
  var done: Bool { state == "已完成" }
  /// 每个任务单独占用一个目录，文件名保持原名，Quick Look 与导出不再显示 UUID。
  func folder(_ root: URL) -> URL { root.appendingPathComponent(id) }
  func url(_ root: URL) -> URL {
    let cleaned =
      name
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: ":", with: "_")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let safe = cleaned.isEmpty || cleaned == "." || cleaned == ".." ? "file" : cleaned
    return folder(root).appendingPathComponent(String(safe.prefix(200)))
  }
}
actor Transfers {
  let api: Cloud, root: URL
  var jobs: [Job] = []
  private var running: Task<Void, Never>?
  private var current: String?
  var isRunning: Bool { current != nil }
  init(_ api: Cloud, _ root: URL) throws {
    self.api = api
    self.root = try directory(root)
    let url = root.appendingPathComponent("queue.json")
    if FileManager.default.fileExists(atPath: url.path) {
      jobs = try JSONDecoder().decode([Job].self, from: Data(contentsOf: url))
      for i in jobs.indices where ["传输中", "等待网络重试"].contains(jobs[i].state) {
        jobs[i].state = "等待中"
      }
    }
    // 队列与备份共用应用支持目录：只清理本队列生成的任务目录（UUID 命名）。
    // 不得删除其他模块的状态文件，否则备份序列、待恢复清单和指纹会在每次启动时丢失。
    let keep = Set(jobs.map(\.id)).union(["queue.json", "library"])
    let items =
      (try? FileManager.default.contentsOfDirectory(
        at: root, includingPropertiesForKeys: nil, options: [.skipsHiddenFiles])) ?? []
    for item in items
    where !keep.contains(item.lastPathComponent)
      && UUID(uuidString: item.lastPathComponent) != nil
    {
      try? FileManager.default.removeItem(at: item)
    }
  }
  func save() throws {
    try JSONEncoder().encode(jobs).write(
      to: root.appendingPathComponent("queue.json"),
      options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
  func add(_ url: URL, parent: String) throws {
    let scope = url.startAccessingSecurityScopedResource()
    defer { if scope { url.stopAccessingSecurityScopedResource() } }
    guard try url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
      throw Problem("请选择普通文件")
    }
    let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    let values = try root.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    if let free = values.volumeAvailableCapacityForImportantUsage,
      free < Int64(size) + 64 * 1024 * 1024
    {
      throw Problem("设备存储空间不足，无法暂存这个文件")
    }
    var j = Job(name: url.lastPathComponent, parent: parent, size: 0, sum: "")
    let local = j.url(root)
    _ = try directory(j.folder(root))
    try FileManager.default.copyItem(at: url, to: local)
    try FileManager.default.setAttributes(
      [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
      ofItemAtPath: local.path)
    j.size = try local.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
    jobs.append(j)
    try save()
    start()
  }
  func fetch(_ item: JSON, path: String) throws -> String {
    let job = Job(
      name: try item.required("name"), path: path, size: item.int("size"),
      sum: try item.required("sha256"))
    jobs.append(job)
    try save()
    start()
    return job.id
  }
  func change(_ id: String, _ state: String) throws {
    guard let i = jobs.firstIndex(where: { $0.id == id }) else { return }
    if current == id { running?.cancel() }
    if state == "移除" {
      try? FileManager.default.removeItem(at: jobs[i].folder(root))
      jobs.remove(at: i)
    } else {
      jobs[i].state = state
    }
    try save()
    start()
  }
  func stop() {
    running?.cancel()
    for i in jobs.indices where !jobs[i].done { jobs[i].state = "已暂停" }
  }
  func start() {
    guard current == nil, let i = jobs.firstIndex(where: { $0.state == "等待中" }) else { return }
    jobs[i].state = "传输中"
    let job = jobs[i]
    current = job.id
    running = Task { await run(job) }
  }
  private func update(_ id: String, _ value: Int) {
    if let i = jobs.firstIndex(where: { $0.id == id }) { jobs[i].offset = value }
  }
  private func run(_ initial: Job) async {
    defer {
      current = nil
      running = nil
      start()
    }
    for attempt in 0...2 {
      guard !Task.isCancelled, let job = jobs.first(where: { $0.id == initial.id }) else { return }
      do {
        try await transfer(job)
        return
      } catch {
        guard !Task.isCancelled, let index = jobs.firstIndex(where: { $0.id == job.id }) else {
          return
        }
        let code = (error as? Problem)?.status ?? 0
        let temporary = error is URLError || [500, 502, 503, 504].contains(code)
        if temporary && attempt < 2 {
          jobs[index].state = "等待网络重试"
          do { try await Task.sleep(for: .seconds(2 << attempt)) } catch { return }
          guard !Task.isCancelled, let i = jobs.firstIndex(where: { $0.id == job.id }) else {
            return
          }
          jobs[i].state = "传输中"
        } else {
          jobs[index].state = error.localizedDescription
          do { try save() } catch { jobs[index].state = error.localizedDescription }
          return
        }
      }
    }
  }
  private func transfer(_ j: Job) async throws {
    let local = j.url(root)
    let progress: ProgressBlock = { [weak self] n in await self?.update(j.id, n) }
    if let path = j.path {
      try await api.download(path, to: local, size: j.size, sum: j.sum, progress: progress)
    } else if let parent = j.parent {
      let hasher = Task.detached(priority: .utility) { try checksum(local) }
      let hash = try await withTaskCancellationHandler(
        operation: { try await hasher.value }, onCancel: { hasher.cancel() })
      try Task.checkCancellation()
      let data: JSON = ["parent_id": parent, "name": j.name, "size": j.size, "sha256": hash]
      var upload: JSON
      do {
        if let remote = j.remote {
          upload = try await api.api("uploads/" + remote)
        } else {
          upload = try await api.api("uploads", "POST", data, key: j.key)
        }
      } catch let e as Problem where e.status == 410 { upload = ["state": "expired"] }
      guard let i = jobs.firstIndex(where: { $0.id == j.id }) else { return }
      if upload.string("state") == "expired" || upload.string("state") == "cancelled" {
        jobs[i].remote = nil
        jobs[i].key = UUID().uuidString
        try save()
        upload = try await api.api("uploads", "POST", data, key: jobs[i].key)
      }
      try Task.checkCancellation()
      guard let index = jobs.firstIndex(where: { $0.id == j.id }) else { return }
      jobs[index].remote = try upload.required("id")
      try save()
      _ = try await api.upload(local, session: upload, sum: hash, progress: progress)
    }
    try Task.checkCancellation()
    if let i = jobs.firstIndex(where: { $0.id == j.id }) {
      jobs[i].state = "已完成"
      try save()
      if j.parent != nil { try? FileManager.default.removeItem(at: j.folder(root)) }
    }
  }
}
