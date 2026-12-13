import BackgroundTasks
import CryptoKit
import Network
import Photos
import UIKit
import UniformTypeIdentifiers

struct Policy: Codable, Equatable {
  var automatic = false, wifi = true, videos = true, icloud = false
}
struct BackupStatus: Equatable {
  var failures = [String]()
  var message = "待扫描", total = 0, processed = 0, last: Date?, active = false
}
actor Backup {
  static let identifier = "com.zhwayne.privatecloud.iphone.backup"
  static func register() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
      let work = Task { @MainActor in
        do {
          guard let a = try Account.load() else { throw CancellationError() }
          let hub = try Hub.shared(a)
          let success = await hub.backup.automatic()
          task.setTaskCompleted(success: success)
        } catch { task.setTaskCompleted(success: false) }
      }
      task.expirationHandler = { work.cancel() }
    }
  }
  private let cloud: Cloud, root: URL, pending: URL, work: URL, settings: URL
  private var pauseFlag: URL { root.appendingPathComponent("paused") }
  private var index: JSON
  private let epoch: String
  private var runner: Task<Void, Never>?
  private(set) var status = BackupStatus(), policy: Policy
  init(_ cloud: Cloud, _ folder: URL) throws {
    self.cloud = cloud
    let base = try directory(folder.appendingPathComponent("library"))
    root = base
    work = base.appendingPathComponent("resources")
    pending = base.appendingPathComponent("pending.json")
    let prefs = base.appendingPathComponent("policy.json")
    settings = prefs
    policy =
      FileManager.default.fileExists(atPath: prefs.path)
      ? try JSONDecoder().decode(Policy.self, from: Data(contentsOf: prefs)) : Policy()
    let ledger = base.appendingPathComponent("index.json")
    let data = try Self.read(ledger) ?? ["epoch": UUID().uuidString, "sequence": 0]
    index = data
    epoch = try data.required("epoch")
    if let time = data["last"] as? Double { status.last = Date(timeIntervalSince1970: time) }
    if FileManager.default.fileExists(atPath: pending.path) { status.message = "待恢复上传" }
    if FileManager.default.fileExists(atPath: base.appendingPathComponent("paused").path) {
      status.message = "已暂停"
    }
  }
  static func read(_ url: URL) throws -> JSON? {
    guard FileManager.default.fileExists(atPath: url.path) else { return nil }
    guard let data = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? JSON else {
      throw Problem("本地备份记录损坏")
    }
    return data
  }
  func write(_ data: JSON, _ url: URL) throws {
    try JSONSerialization.data(withJSONObject: data, options: .sortedKeys).write(
      to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
  // 在同一次 actor 调用里只修改当前开关，避免相邻操作覆盖彼此。
  func toggle(_ key: WritableKeyPath<Policy, Bool>) throws {
    var value = policy
    value[keyPath: key].toggle()
    guard runner == nil else { throw Problem("请先暂停备份") }
    try JSONEncoder().encode(value).write(to: settings, options: .atomic)
    policy = value
    try schedule()
  }
  func schedule() throws {
    BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.identifier)
    guard policy.automatic, !FileManager.default.fileExists(atPath: pauseFlag.path) else { return }
    let request = BGProcessingTaskRequest(identifier: Self.identifier)
    request.requiresNetworkConnectivity = true
    request.earliestBeginDate = Date(timeIntervalSinceNow: 3600)
    try BGTaskScheduler.shared.submit(request)
  }
  @discardableResult func automatic() async -> Bool {
    guard policy.automatic, !FileManager.default.fileExists(atPath: pauseFlag.path) else {
      return true
    }
    do { try schedule() } catch { status.message = "后台调度不可用，前台仍可备份" }
    guard !ProcessInfo.processInfo.isLowPowerModeEnabled else {
      status.message = "等待退出低电量模式"
      return false
    }
    return await start()
  }
  func pause() {
    runner?.cancel()
    do {
      try Data().write(to: pauseFlag, options: .atomic)
      try schedule()
      status.message = "已暂停"
    } catch { status.message = error.localizedDescription }
  }
  @discardableResult func start() async -> Bool {
    guard runner == nil else { return false }
    if FileManager.default.fileExists(atPath: pauseFlag.path) {
      do {
        try FileManager.default.removeItem(at: pauseFlag)
        try schedule()
      } catch {
        status.message = error.localizedDescription
        return false
      }
    }
    status.failures = []
    status.active = true
    status.processed = 0
    status.total = 0
    let task = Task { await self.run() }
    runner = task
    await withTaskCancellationHandler(operation: { await task.value }, onCancel: { task.cancel() })
    runner = nil
    status.active = false
    return status.message == "已备份" || status.message.hasPrefix("权限受限")
      || status.message.hasPrefix("已备份所选范围")
  }
  func network() async throws {
    let monitor = NWPathMonitor()
    let path: NWPath = await withCheckedContinuation { continuation in
      monitor.pathUpdateHandler = { path in
        monitor.pathUpdateHandler = nil
        monitor.cancel()
        continuation.resume(returning: path)
      }
      monitor.start(queue: DispatchQueue(label: "cloud.network"))
    }
    guard path.status == .satisfied else { throw Problem("等待网络") }
    guard !policy.wifi || path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet)
    else { throw Problem("等待 Wi-Fi") }
  }
  private func run() async {
    do {
      let auth = PHPhotoLibrary.authorizationStatus(for: .readWrite)
      guard auth == .authorized || auth == .limited else { throw Problem("请允许访问照片图库") }
      try Task.checkCancellation()
      try await network()
      status.message = "正在核对服务器"
      let ledger = root.appendingPathComponent("index.json")
      try write(index, ledger)
      if let journal = try Self.read(pending) {
        // 限制为部分照片或关闭视频后，不能继续发送不再授权的本地暂存件。
        if let body = journal["body"] as? JSON, let asset = body.list("assets").first {
          guard policy.videos || asset.string("kind") != "video" else {
            throw Problem("待恢复批次含视频，请启用视频备份后继续")
          }
          if auth == .limited,
            PHAsset.fetchAssets(withLocalIdentifiers: [asset.string("local_id")], options: nil)
              .count == 0
          {
            throw Problem("待上传照片已不在授权范围")
          }
        }
        try await retry(journal)
      }
      let state = try await cloud.api("backup-state?epoch=" + epoch, cellular: !policy.wifi)
      guard state.int("sequence") == index.int("sequence") else {
        throw Problem("本地与服务器序号不一致，已停止写入")
      }
      status.message = "正在扫描"
      let result = PHAsset.fetchAssets(with: nil)
      status.total = result.count
      var visible = Set<String>()
      var skipped = 0
      for i in 0..<result.count {
        try Task.checkCancellation()
        let asset = result.object(at: i)
        guard asset.mediaType == .image || (asset.mediaType == .video && policy.videos) else {
          skipped += 1
          continue
        }
        do {
          try await process(asset, auth)
          visible.insert(asset.localIdentifier)
          status.processed += 1
        } catch let e as ResourceFailure {
          status.failures.append(e.message)
        }
      }
      guard auth == PHPhotoLibrary.authorizationStatus(for: .readWrite) else {
        throw Problem("图库权限发生变化，请重新扫描")
      }
      if auth == .authorized {
        var collections = [JSON]()
        var members = [JSON]()
        try collect(
          PHCollection.fetchTopLevelUserCollections(with: nil), nil, visible, &collections, &members
        )
        let snapshot = root.appendingPathComponent("albums.json")
        let previous = try Self.read(snapshot) ?? [:]
        let old = previous.list("members")
        let changes = Self.memberChanges(
          old, members, visible: visible, albums: Set(collections.map { $0.string("local_id") }))
        let before = Dictionary(
          uniqueKeysWithValues: previous.list("collections").map { ($0.string("local_id"), $0) })
        let cols = collections.filter {
          !NSDictionary(dictionary: $0).isEqual(to: before[$0.string("local_id")] ?? [:])
        }
        for offset in stride(from: 0, to: cols.count, by: 400) {
          var body = manifest(auth)
          body["collections"] = Array(cols.dropFirst(offset).prefix(400))
          try await commit(body)
        }
        for offset in stride(from: 0, to: changes.count, by: 2000) {
          var body = manifest(auth)
          body["members"] = Array(changes.dropFirst(offset).prefix(2000))
          try await commit(body)
        }
        try write(
          [
            "collections": collections,
            "members": members + old.filter { !visible.contains($0.string("asset")) },
          ], snapshot)
      }
      try Task.checkCancellation()
      guard auth == PHPhotoLibrary.authorizationStatus(for: .readWrite) else {
        throw Problem("图库权限发生变化")
      }
      var end = manifest(auth)
      end["assets_enumerated"] = true
      end["enumerated"] = auth == .authorized
      end["final_page"] = true
      end["unread"] = skipped
      end["failures"] = status.failures.count
      try await commit(end)
      if !status.failures.isEmpty {
        status.message = "有 \(status.failures.count) 项未备份"
        return
      }
      status.message =
        auth == .limited ? "权限受限，仅备份可见资产" : skipped > 0 ? "已备份所选范围，跳过 \(skipped) 项" : "已备份"
    } catch {
      status.message =
        Task.isCancelled
        ? "已暂停" : (error is URLError ? "等待服务器 · " : "备份未完成 · ") + error.localizedDescription
    }
  }
  static func memberChanges(_ old: [JSON], _ new: [JSON], visible: Set<String>, albums: Set<String>)
    -> [JSON]
  {
    func key(_ row: JSON) -> [String] { [row.string("album"), row.string("asset")] }
    let previous = Dictionary(
      old.map { (key($0), $0.int("position")) }, uniquingKeysWith: { a, _ in a })
    let current = Set(new.map(key))
    var diff = new.filter { previous[key($0)] != $0.int("position") }
    // 只解绑仍可见的双方，缺失资产和缺失相册均保留历史。
    for var m in old
    where albums.contains(m.string("album")) && visible.contains(m.string("asset"))
      && !current.contains(key(m))
    {
      m["removed"] = true
      diff.append(m)
    }
    return diff
  }
  func collect(
    _ result: PHFetchResult<PHCollection>, _ parent: String?, _ visible: Set<String>,
    _ cols: inout [JSON], _ members: inout [JSON]
  ) throws {
    for i in 0..<result.count {
      try Task.checkCancellation()
      let item = result.object(at: i)
      let id = item.localIdentifier
      var row: JSON = ["local_id": id, "title": item.localizedTitle ?? "未命名", "position": i]
      row["parent"] = parent
      if let folder = item as? PHCollectionList, folder.collectionListType == .folder {
        row["kind"] = "folder"
        cols.append(row)
        try collect(
          PHCollection.fetchCollections(in: folder, options: nil), id, visible, &cols, &members)
      } else if let album = item as? PHAssetCollection, album.assetCollectionType == .album,
        album.assetCollectionSubtype == .albumRegular
      {
        row["kind"] = "album"
        cols.append(row)
        let assets = PHAsset.fetchAssets(in: album, options: nil)
        for j in 0..<assets.count {
          let asset = assets.object(at: j).localIdentifier
          if visible.contains(asset) {
            members.append(["album": id, "asset": asset, "position": j])
          }
        }
      }
    }
  }
  func manifest(_ auth: PHAuthorizationStatus) -> JSON {
    [
      "batch_id": UUID().uuidString, "epoch": epoch, "base_sequence": index.int("sequence"),
      "access": auth == .authorized ? "full" : "limited", "enumerated": false,
      "assets_enumerated": false, "final_page": false, "unread": 0, "failures": 0,
    ]
  }
  func marker(_ id: String) -> URL {
    root.appendingPathComponent(SHA256.hash(data: Data(id.utf8)).hex)
  }
  struct ResourceFailure: Error { let message: String }
  func process(_ asset: PHAsset, _ auth: PHAuthorizationStatus) async throws {
    let id = asset.localIdentifier
    let old = try Self.read(marker(id)) ?? [:]
    let resources = PHAssetResource.assetResources(for: asset)
    let stamp =
      "\(asset.modificationDate?.timeIntervalSince1970 ?? 0)|\(asset.isFavorite)|\(resources.map{$0.originalFilename})|\(asset.creationDate?.timeIntervalSince1970 ?? 0)|\(String(describing:asset.location?.coordinate))"
    if old.string("stamp") == stamp, asset.modificationDate != nil { return }
    guard !resources.isEmpty else { throw ResourceFailure(message: "照片没有可读取的资源") }
    status.message = "正在获取原始资源"
    if FileManager.default.fileExists(atPath: work.path) {
      try FileManager.default.removeItem(at: work)
    }
    _ = try directory(work)
    let live = asset.mediaSubtypes.contains(.photoLive)
    var kind = live ? "live" : asset.mediaType == .video ? "video" : "photo"
    var rows = [JSON]()
    for (i, r) in resources.enumerated() {
      try Task.checkCancellation()
      let key = "r\(i)"
      let url = work.appendingPathComponent(key)
      let options = PHAssetResourceRequestOptions()
      options.isNetworkAccessAllowed = policy.icloud && !policy.wifi
      let role: String
      switch r.type {
      case .photo: role = "photo"
      case .video: role = "video"
      case .pairedVideo: role = "pairedVideo"
      case .adjustmentData: role = "adjustmentData"
      default: role = "resource\(r.type.rawValue)"
      }
      let type = UTType(r.uniformTypeIdentifier)
      if !live, type?.conforms(to: .rawImage) == true { kind = "raw" }
      do {
        try await PHAssetResourceManager.default().writeData(for: r, toFile: url, options: options)
      } catch {
        try Task.checkCancellation()
        throw ResourceFailure(message: r.originalFilename + " · " + error.localizedDescription)
      }
      let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
      guard size > 0 else { throw Problem("资源为空，无法备份") }
      rows.append([
        "role": role, "key": key, "name": r.originalFilename,
        "media_type": type?.preferredMIMEType ?? "application/octet-stream", "size": size,
        "sha256": try checksum(url),
      ])
    }
    var metadata: JSON = [
      "width": asset.pixelWidth, "height": asset.pixelHeight, "favorite": asset.isFavorite,
      "duration": asset.duration, "resource_types": resources.map { $0.type.rawValue },
      "uti": resources.map { $0.uniformTypeIdentifier },
    ]
    if let location = asset.location {
      metadata["latitude"] = location.coordinate.latitude
      metadata["longitude"] = location.coordinate.longitude
    }
    let unchanged =
      NSArray(array: rows).isEqual(to: old.list("resources")) && old.string("kind") == kind
    var item: JSON = [
      "local_id": id, "version": old.int("version") + (unchanged ? 0 : 1), "kind": kind,
      "metadata": metadata, "resources": rows,
    ]
    if let date = asset.creationDate { item["taken"] = ISO8601DateFormatter().string(from: date) }
    var body = manifest(auth)
    body["assets"] = [item]
    try await commit(body, stamp: stamp)
  }
  func commit(_ body: JSON, stamp: String = "") async throws {
    try Task.checkCancellation()
    let journal: JSON = ["body": body, "stamp": stamp]
    try write(journal, pending)
    try await retry(journal)
  }
  // 只重放已落盘的同一清单。重新询问缺件与权威偏移，不能盲目重发上次的块。
  func retry(_ journal: JSON) async throws {
    for attempt in 0...2 {
      do {
        try await publish(journal)
        return
      } catch {
        let code = (error as? Problem)?.status ?? 0
        guard attempt < 2, error is URLError || [500, 502, 503, 504].contains(code) else {
          throw error
        }
        status.message = "等待服务器，准备重试"
        try await Task.sleep(for: .seconds(2 << attempt))
      }
    }
  }
  private func progress(_ name: String, _ offset: Int, _ size: Int) {
    status.message = "正在上传 " + name + " · " + bytes(offset) + " / " + bytes(size)
  }
  // 清单先持久化，所有槽位完整发布后才能移动本地检查点。
  func publish(_ journal: JSON) async throws {
    guard let body = journal["body"] as? JSON, body.string("epoch") == epoch else {
      throw Problem("待恢复清单损坏")
    }
    let full = body.string("access") == "full"
    guard !full || PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
      throw Problem("请恢复完整权限后继续原批次")
    }
    status.message = "待上传"
    let report = try await cloud.api("backup-batches", "POST", body, cellular: !policy.wifi)
    let path = "backup-batches/" + (try report.required("id"))
    for slot in report.list("slots") {
      status.message = "正在上传"
      let key = slot.string("resource_key")
      guard
        let resource = body.list("assets").first?.list("resources").first(where: {
          $0.string("key") == key
        }), key.range(of: "^r[0-9]+$", options: .regularExpression) != nil
      else { throw Problem("资源未匹配") }
      let file = work.appendingPathComponent(key)
      let upload = try await cloud.api(
        path + "/slots/" + slot.string("id"), "POST", [:], cellular: !policy.wifi)
      let name = resource.string("name")
      let size = resource.int("size")
      _ = try await cloud.upload(
        file, session: upload, sum: resource.string("sha256"), cellular: !policy.wifi
      ) { [weak self] offset in
        await self?.progress(name, offset, size)
      }
    }
    status.message = "正在校验"
    let final = try await cloud.api(path + "/complete", "POST", [:], cellular: !policy.wifi)
    guard final.int("sequence") == body.int("base_sequence") + 1, final["slots"] as? [JSON] != nil,
      final.list("slots").isEmpty
    else { throw Problem("服务器未确认完整提交") }
    if let item = body.list("assets").first {
      try write(
        [
          "stamp": journal.string("stamp"), "version": item.int("version"),
          "kind": item.string("kind"), "resources": item.list("resources"),
        ], marker(item.string("local_id")))
    }
    if body["final_page"] as? Bool == true {
      if full, body.int("unread") == 0, body.int("failures") == 0,
        final["coverage_complete"] as? Bool != true
      {
        throw Problem("服务器未确认扫描覆盖")
      }
      if body.int("failures") == 0 {
        status.last = Date()
        index["last"] = status.last?.timeIntervalSince1970
      }
    }
    index["sequence"] = final.int("sequence")
    try write(index, root.appendingPathComponent("index.json"))
    try FileManager.default.removeItem(at: pending)
    try? FileManager.default.removeItem(at: work)
  }
}
