import BackgroundTasks
import CryptoKit
import Network
import Photos
import UIKit
import UniformTypeIdentifiers

struct Policy: Codable, Equatable {
  var automatic = false, wifi = true, videos = true, icloud = false
}

/// 逐项状态只用于展示和重试，服务端已确认的提交才是完成依据。
/// 重启后处于获取中、上传中、校验中的项一律回到待处理，避免把中断误报为成功。
enum BackupState: String, Codable, CaseIterable {
  case waiting = "待处理"
  case fetching = "获取中"
  case uploading = "上传中"
  case verifying = "校验中"
  case done = "已完成"
  case failed = "失败"
  case skipped = "跳过"

  var transient: Bool { self == .fetching || self == .uploading || self == .verifying }
}

struct BackupTask: Codable, Equatable {
  var id: String, name: String, kind: String
  var state = BackupState.waiting
  var message = ""
  var version = 0
}

/// 需要用户明确处置的中断状态。任何一项都不会自动删除云端历史或本地原件。
enum BackupBlocker: Equatable {
  case none
  case pending
  case sequence(local: Int, server: Int)
}

struct BackupStatus: Equatable {
  var message = "待扫描"
  var total = 0, processed = 0, failed = 0
  var last: Date?, active = false
  var failures = [BackupTask]()
  var warning = ""
  var blocker = BackupBlocker.none
  var seconds = 0.0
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
  private let cloud: Cloud, root: URL, pending: URL, work: URL, settings: URL, progress: URL
  private var pauseFlag: URL { root.appendingPathComponent("paused") }
  private var index: JSON
  private var epoch: String
  private var runner: Task<Void, Never>?
  private(set) var status = BackupStatus(), policy: Policy
  // 逐项清单按图库枚举顺序保存，页面查询按状态过滤，避免每次重建整表。
  private var order = [String]()
  private var byID = [String: BackupTask]()
  private var dirty = 0
  private var activeID = ""
  private var fresh = false
  /// 测试可注入无法命中的查找，避免在无权限宿主里访问 PhotoKit。
  private let findAsset: (String) -> PHAsset?

  init(_ cloud: Cloud, _ folder: URL, findAsset: ((String) -> PHAsset?)? = nil) throws {
    self.cloud = cloud
    self.findAsset =
      findAsset ?? { PHAsset.fetchAssets(withLocalIdentifiers: [$0], options: nil).firstObject }
    let base = try directory(folder.appendingPathComponent("library"))
    root = base
    work = base.appendingPathComponent("resources")
    pending = base.appendingPathComponent("pending.json")
    progress = base.appendingPathComponent("progress.json")
    let prefs = base.appendingPathComponent("policy.json")
    settings = prefs
    policy =
      FileManager.default.fileExists(atPath: prefs.path)
      ? try JSONDecoder().decode(Policy.self, from: Data(contentsOf: prefs)) : Policy()
    let ledger = base.appendingPathComponent("index.json")
    // 记录损坏不能阻止启动。保留损坏文件供排查，另起序列继续，云端历史不受影响。
    var data: JSON
    var damaged = false
    do {
      data = try Self.read(ledger) ?? ["epoch": UUID().uuidString, "sequence": 0]
    } catch {
      try? FileManager.default.moveItem(
        at: ledger,
        to: ledger.deletingLastPathComponent().appendingPathComponent("index.damaged.json"))
      data = ["epoch": UUID().uuidString, "sequence": 0]
      damaged = true
    }
    index = data
    epoch = data.string("epoch")
    fresh = !FileManager.default.fileExists(atPath: ledger.path)
    let restored = Self.loadTasks(progress)
    order = restored.0
    byID = restored.1
    var snapshot = BackupStatus()
    snapshot.total = order.count
    if let time = data["last"] as? Double { snapshot.last = Date(timeIntervalSince1970: time) }
    if damaged {
      snapshot.warning = "本地备份记录损坏，已建立新的备份序列；云端历史不受影响"
    }
    if FileManager.default.fileExists(atPath: pending.path) {
      snapshot.message = "待恢复上传"
      snapshot.blocker = .pending
    } else {
      // 没有待恢复清单时，历史暂存件已无用途，避免长期占用空间。
      if FileManager.default.fileExists(atPath: work.path) {
        try? FileManager.default.removeItem(at: work)
      }
      if FileManager.default.fileExists(atPath: base.appendingPathComponent("paused").path) {
        snapshot.message = "已暂停"
      }
    }
    let failed = restored.0.compactMap { restored.1[$0] }.filter { $0.state == .failed }
    snapshot.failed = failed.count
    snapshot.failures = Array(failed.prefix(200))
    status = snapshot
  }
  /// 中断态一律回到待处理，避免把未确认的提交当成已完成。
  private static func loadTasks(_ url: URL) -> ([String], [String: BackupTask]) {
    guard let data = try? Data(contentsOf: url),
      let rows = try? JSONDecoder().decode([BackupTask].self, from: data)
    else { return ([], [:]) }
    var order = [String]()
    var byID = [String: BackupTask]()
    for var row in rows {
      if row.state.transient {
        row.state = .waiting
        row.message = "上次中断，等待重新扫描"
      }
      order.append(row.id)
      byID[row.id] = row
    }
    return (order, byID)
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
  private func saveProgress() {
    let rows = order.compactMap { byID[$0] }
    do {
      try JSONEncoder().encode(rows).write(
        to: progress, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      dirty = 0
    } catch {
      status.message = "无法保存备份明细 · " + error.localizedDescription
    }
  }
  private func syncFailures() {
    let failed = order.compactMap { byID[$0] }.filter { $0.state == .failed }
    status.failed = failed.count
    status.failures = Array(failed.prefix(200))
  }
  private func set(_ id: String, _ state: BackupState, _ message: String) {
    guard !id.isEmpty, var row = byID[id] else { return }
    if row.state != state || row.message != message { dirty += 1 }
    row.state = state
    row.message = message
    byID[id] = row
    if state == .failed || (state != .failed && status.failed > 0) { syncFailures() }
  }
  private func rename(_ id: String, _ name: String) {
    guard !id.isEmpty, var row = byID[id], !name.isEmpty, row.name != name else { return }
    row.name = name
    byID[id] = row
    dirty += 1
  }
  func page(_ state: BackupState?, _ offset: Int, _ limit: Int) -> (Int, [BackupTask]) {
    let rows = order.compactMap { byID[$0] }.filter { state == nil || $0.state == state }
    guard offset < rows.count, limit > 0 else { return (rows.count, []) }
    return (rows.count, Array(rows.dropFirst(offset).prefix(limit)))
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
      saveProgress()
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
    status.failed = 0
    status.failures = []
    status.warning = ""
    status.active = true
    status.processed = 0
    status.total = 0
    status.seconds = 0
    let began = Date()
    let task = Task { await self.run() }
    runner = task
    await withTaskCancellationHandler(operation: { await task.value }, onCancel: { task.cancel() })
    runner = nil
    status.active = false
    status.seconds = Date().timeIntervalSince(began)
    saveProgress()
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
  /// 新安装或重新登录会得到新来源，不能假定旧来源可接续。
  private func noteSource() async {
    guard fresh else { return }
    do {
      let page = try await cloud.api("assets?limit=1", cellular: !policy.wifi)
      if !page.list().isEmpty {
        status.warning = "服务器已有历史备份。本次登录登记为新来源，不会自动接续旧来源，可能重复备份；旧来源与独立相册保持不变。"
      }
    } catch { status.warning = "无法确认服务器是否已有历史备份，将在本次备份后更新来源" }
  }
  private func run() async {
    let began = Date()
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
        if let id = (journal["body"] as? JSON)?.list("assets").first?.string("local_id"),
          !id.isEmpty
        {
          set(id, .done, "已恢复并完成提交")
          status.processed += 1
        }
      }
      let state = try await cloud.api("backup-state?epoch=" + epoch, cellular: !policy.wifi)
      let server = state.int("sequence")
      guard server == index.int("sequence") else {
        status.blocker = .sequence(local: index.int("sequence"), server: server)
        throw Problem("本地与服务器序号不一致（本地 \(index.int("sequence"))，服务器 \(server)），已停止写入")
      }
      try Task.checkCancellation()
      await noteSource()
      status.message = "正在扫描"
      let result = PHAsset.fetchAssets(with: nil)
      status.total = result.count
      prepare(result)
      var visible = Set<String>()
      let excluded = Set(state.list("excluded").map { $0.string("local_id") })
      var skipped = 0
      for i in 0..<result.count {
        try Task.checkCancellation()
        let asset = result.object(at: i)
        if excluded.contains(asset.localIdentifier) {
          skipped += 1
          set(asset.localIdentifier, .skipped, "已在云端删除，保留手机原件")
          continue
        }
        guard asset.mediaType == .image || (asset.mediaType == .video && policy.videos) else {
          skipped += 1
          set(asset.localIdentifier, .skipped, "未纳入所选备份范围")
          continue
        }
        do {
          try await process(asset, auth)
          set(asset.localIdentifier, .done, "已备份")
          visible.insert(asset.localIdentifier)
          status.processed += 1
        } catch let e as ResourceFailure {
          try Task.checkCancellation()
          set(asset.localIdentifier, .failed, e.message)
        }
        if dirty >= 50 { saveProgress() }
      }
      guard auth == PHPhotoLibrary.authorizationStatus(for: .readWrite) else {
        throw Problem("图库权限发生变化，请重新扫描")
      }
      if auth == .authorized {
        var collections = [JSON]()
        var members = [JSON]()
        try Self.collect(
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
      end["failures"] = status.failed
      try await commit(end)
      if status.failed > 0 {
        status.message = "有 \(status.failed) 项未备份，可在明细中查看原因"
        status.blocker = .none
        return
      }
      status.message =
        auth == .limited ? "权限受限，仅备份可见资产" : skipped > 0 ? "已备份所选范围，跳过 \(skipped) 项" : "已备份"
      status.blocker = .none
    } catch {
      if status.blocker == .none, FileManager.default.fileExists(atPath: pending.path) {
        status.blocker = .pending
      }
      status.message =
        Task.isCancelled
        ? "已暂停" : (error is URLError ? "等待服务器 · " : "备份未完成 · ") + error.localizedDescription
    }
    if dirty > 0 { saveProgress() }
    status.seconds = Date().timeIntervalSince(began)
  }
  /// 重新开始枚举前重建清单，所有项先标为待处理；已完成项只有服务端确认后才会再次出现。
  private func prepare(_ result: PHFetchResult<PHAsset>) {
    order = []
    byID = [:]
    status.failed = 0
    status.failures = []
    let format = DateFormatter()
    format.dateFormat = "yyyy-MM-dd HH:mm"
    format.locale = Locale(identifier: "zh_CN")
    for i in 0..<result.count {
      let asset = result.object(at: i)
      let kind = asset.mediaType == .video ? "video" : "photo"
      let name =
        (kind == "video" ? "视频" : "照片") + " · "
        + (asset.creationDate.map { format.string(from: $0) } ?? "时间未知")
      let row = BackupTask(id: asset.localIdentifier, name: name, kind: kind)
      order.append(row.id)
      byID[row.id] = row
    }
    dirty += 1
  }
  /// 只把仍可见的双方解绑；缺失资产或缺失相册的关系保留，避免把权限收窄当成删除。
  static func memberChanges(_ old: [JSON], _ new: [JSON], visible: Set<String>, albums: Set<String>)
    -> [JSON]
  {
    func key(_ row: JSON) -> [String] { [row.string("album"), row.string("asset")] }
    let previous = Dictionary(
      old.map { (key($0), $0.int("position")) }, uniquingKeysWith: { a, _ in a })
    let current = Set(new.map(key))
    var diff = new.filter { previous[key($0)] != $0.int("position") }
    for var m in old
    where albums.contains(m.string("album")) && visible.contains(m.string("asset"))
      && !current.contains(key(m))
    {
      m["removed"] = true
      diff.append(m)
    }
    return diff
  }
  /// 只读取相册层级与成员，不依赖 actor 状态；拆成纯函数便于在真实图库上直接验证。
  static func collect(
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
        try Self.collect(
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
  /// 只记录与备份内容有关的可见元数据，任一变化都会重新获取原件并递增版本。
  static func stamp(_ asset: PHAsset, _ resources: [PHAssetResource]) -> String {
    stampKey(
      modification: asset.modificationDate?.timeIntervalSince1970 ?? 0, favorite: asset.isFavorite,
      names: resources.map { $0.originalFilename },
      creation: asset.creationDate?.timeIntervalSince1970 ?? 0,
      location: String(describing: asset.location?.coordinate))
  }
  /// 拆出纯函数便于验证：收藏、定位、文件名、拍摄或修改时间任一变化都必须重新处理。
  static func stampKey(
    modification: Double, favorite: Bool, names: [String], creation: Double, location: String
  ) -> String {
    "\(modification)|\(favorite)|\(names)|\(creation)|\(location)"
  }
  func process(_ asset: PHAsset, _ auth: PHAuthorizationStatus) async throws {
    let id = asset.localIdentifier
    activeID = id
    defer { activeID = "" }
    let old = try Self.read(marker(id)) ?? [:]
    let resources = PHAssetResource.assetResources(for: asset)
    // 明细优先显示原始文件名；未变化的资产也保留可识别的名称。
    if let first = resources.first { rename(id, first.originalFilename) }
    if old.string("stamp") == Self.stamp(asset, resources), asset.modificationDate != nil {
      set(id, .done, "未变化，已跳过")
      return
    }
    guard !resources.isEmpty else { throw ResourceFailure(message: "照片没有可读取的资源") }
    status.message = "正在获取原始资源"
    set(id, .fetching, "正在获取原始资源")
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
      try ensureSpace()
      rows.append([
        "role": role, "key": key, "name": r.originalFilename,
        "media_type": type?.preferredMIMEType ?? "application/octet-stream", "size": size,
        "sha256": try checksum(url),
      ])
    }
    var metadata: JSON = [
      "screenshot": asset.mediaSubtypes.contains(.photoScreenshot),
      "panorama": asset.mediaSubtypes.contains(.photoPanorama),
      "burst": asset.burstIdentifier != nil,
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
    set(id, .uploading, "正在上传")
    try await commit(body, stamp: Self.stamp(asset, resources))
  }
  /// 暂存件可能被系统清理或用户删除；重新获取后必须与清单摘要一致才允许继续。
  private func staging(_ body: JSON) async throws {
    guard let item = body.list("assets").first else { return }
    let id = item.string("local_id")
    var resources: [PHAssetResource]?
    _ = try directory(work)
    for row in item.list("resources") {
      let key = row.string("key")
      let url = work.appendingPathComponent(key)
      let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? -1
      if size == row.int("size"), size > 0 { continue }
      // 只有暂存件缺失或长度不符时才重新询问图库；正常重放不重复读取原件。
      guard key.hasPrefix("r"), let index = Int(key.dropFirst()) else {
        throw Problem("暂存记录与图库资源不一致，已停止提交")
      }
      if resources == nil {
        guard
          let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil)
            .firstObject
        else {
          throw Problem("暂存原件对应的照片已不在图库，无法继续提交。可放弃本次上传，云端历史不受影响。")
        }
        resources = PHAssetResource.assetResources(for: asset)
      }
      guard let list = resources, index < list.count else {
        throw Problem("暂存记录与图库资源不一致，已停止提交")
      }
      try? FileManager.default.removeItem(at: url)
      let options = PHAssetResourceRequestOptions()
      options.isNetworkAccessAllowed = policy.icloud && !policy.wifi
      do {
        try await PHAssetResourceManager.default().writeData(
          for: list[index], toFile: url, options: options)
      } catch {
        try Task.checkCancellation()
        throw Problem("无法重新获取原件：" + error.localizedDescription)
      }
      let got = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
      guard got == row.int("size"), try checksum(url) == row.string("sha256") else {
        throw Problem("原件内容已变化，已停止提交。请放弃本次上传后重新开始备份，云端历史不受影响。")
      }
      try ensureSpace()
    }
  }
  /// 剩余空间低于安全余量时停止，避免写满后留下无法提交的暂存件。
  private func ensureSpace() throws {
    // 部分环境不提供容量估算；只有明确低于余量时才停止，不能把未知当成不足。
    let values = try root.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey])
    if let free = values.volumeAvailableCapacityForImportantUsage, free <= 64 * 1024 * 1024 {
      throw Problem("设备存储空间不足，已停止备份")
    }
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
    let text = "正在上传 " + name + " · " + bytes(offset) + " / " + bytes(size)
    status.message = text
    set(activeID, .uploading, text)
  }
  // 清单先持久化，所有槽位完整发布后才能移动本地检查点。
  func publish(_ journal: JSON) async throws {
    guard let body = journal["body"] as? JSON, body.string("epoch") == epoch else {
      throw Problem("待恢复清单与当前备份序列不符，请在备份明细中处置")
    }
    let full = body.string("access") == "full"
    guard !full || PHPhotoLibrary.authorizationStatus(for: .readWrite) == .authorized else {
      throw Problem("请恢复完整权限后继续原批次")
    }
    // 暂存件先核对，避免在本地缺件时于服务端留下无法完成的空批次。
    try await staging(body)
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
    set(activeID, .verifying, "正在校验")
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
    status.blocker = .none
  }
  /// 放弃当前未完成的上传。只清理本地清单与暂存件，服务端已有历史保持不变。
  func discardPending() throws {
    guard runner == nil else { throw Problem("请先暂停备份") }
    guard FileManager.default.fileExists(atPath: pending.path) else {
      status.blocker = .none
      return
    }
    let journal: JSON? = try? Self.read(pending)
    if let id = journal?.list("assets").first?.string("local_id"), !id.isEmpty {
      set(id, .failed, "已放弃未完成的上传")
    }
    try FileManager.default.removeItem(at: pending)
    try? FileManager.default.removeItem(at: work)
    status.blocker = .none
    status.message = "已放弃未完成的上传，云端历史不受影响"
    saveProgress()
  }
  /// 只剩序号不一致时使用：建立新的备份序列，不删除任何云端资产或相册。
  func resetChain() throws {
    guard runner == nil else { throw Problem("请先暂停备份") }
    try? FileManager.default.removeItem(at: pending)
    try? FileManager.default.removeItem(at: work)
    epoch = UUID().uuidString
    index = ["epoch": epoch, "sequence": 0]
    try write(index, root.appendingPathComponent("index.json"))
    for id in order where byID[id]?.state != .done {
      set(id, .waiting, "新的备份序列，等待重新扫描")
    }
    status.blocker = .none
    status.message = "已建立新的备份序列，请重新开始备份"
    saveProgress()
  }
  /// 单项重试只提交这一项，不推进其他未处理资源。
  func retry(_ id: String) async {
    guard runner == nil else {
      status.message = "请先暂停当前备份再重试单项"
      return
    }
    guard !FileManager.default.fileExists(atPath: pending.path) else {
      status.message = "有待恢复的上传，请先继续备份或放弃后再重试"
      return
    }
    let auth = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    guard auth == .authorized || auth == .limited else {
      status.message = "请允许访问照片图库"
      return
    }
    guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject
    else {
      set(id, .failed, "这项资源已不在图库中")
      saveProgress()
      return
    }
    status.active = true
    defer { status.active = false }
    do {
      try await network()
      try await process(asset, auth)
      set(id, .done, "已备份")
      status.processed += 1
      saveProgress()
    } catch let e as ResourceFailure {
      set(id, .failed, e.message)
      saveProgress()
    } catch {
      set(id, .failed, error.localizedDescription)
      saveProgress()
    }
  }
}
