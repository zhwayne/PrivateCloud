import AVKit
import ImageIO
import PhotosUI
import UIKit

/// 同时加载的预览请求有上限，快速滚动时不会堆积无界请求。
actor Gate {
  private let limit: Int
  private var active = 0
  private var waiters = [CheckedContinuation<Void, Never>]()
  init(_ limit: Int) { self.limit = limit }
  func enter() async {
    if active < limit {
      active += 1
      return
    }
    await withCheckedContinuation { waiters.append($0) }
  }
  func leave() {
    if let next = waiters.first {
      waiters.removeFirst()
      next.resume()
    } else {
      active -= 1
    }
  }
}
actor Thumbnails {
  let cache = NSCache<NSString, UIImage>()
  let cloud: Cloud
  var tasks = [String: Task<UIImage, Error>]()
  private let gate = Gate(4)
  init(_ cloud: Cloud) {
    self.cloud = cloud
    cache.totalCostLimit = 48 * 1024 * 1024
  }
  // 预取只利用空闲并发，快速反向滚动时不把离屏请求排在可见图片前面。
  func prefetch(_ item: JSON) async {
    guard tasks.count < 4, !Task.isCancelled else { return }
    _ = try? await load(item)
  }
  func load(_ item: JSON, pixels: Int = 420) async throws -> UIImage {
    let id = item.string("id")
    let key = id + "-" + String(item.int("version")) + "-" + String(pixels)
    if let image = cache.object(forKey: key as NSString) { return image }
    if let task = tasks[key] { return try await task.value }
    let task = Task<UIImage, Error> { [cloud, cache, gate] in
      await gate.enter()
      do {
        let image = try await Thumbnails.fetch(cloud, id, pixels, key, cache)
        await gate.leave()
        return image
      } catch {
        await gate.leave()
        throw error
      }
    }
    tasks[key] = task
    defer { tasks[key] = nil }
    return try await task.value
  }
  /// 202 表示服务端仍在派生，网络失败做有限退避重试；取消立即生效。
  private static func fetch(
    _ cloud: Cloud, _ id: String, _ pixels: Int, _ key: String,
    _ cache: NSCache<NSString, UIImage>
  ) async throws -> UIImage {
    var last: Error = Problem("无缩略图")
    for attempt in 0..<3 {
      try Task.checkCancellation()
      do {
        for _ in 0..<8 {
          let (data, r) = try await cloud.send("assets/" + id + "/preview")
          if r.statusCode == 202 {
            try await Task.sleep(for: .seconds(1))
            continue
          }
          guard r.mimeType == "image/jpeg",
            let src = CGImageSourceCreateWithData(data as CFData, nil),
            let cg = CGImageSourceCreateThumbnailAtIndex(
              src, 0,
              [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: pixels,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
              ] as CFDictionary)
          else { throw Problem("无缩略图") }
          let image = UIImage(cgImage: cg)
          cache.setObject(image, forKey: key as NSString, cost: cg.bytesPerRow * cg.height)
          return image
        }
        throw Problem("缩略图生成中")
      } catch is CancellationError {
        throw CancellationError()
      } catch {
        last = error
        guard attempt < 2, error is URLError else { break }
        try await Task.sleep(for: .milliseconds(400 << attempt))
      }
    }
    throw last
  }
}
final class Tile: UICollectionViewCell {
  override var isHighlighted: Bool {
    didSet { image.alpha = isHighlighted ? 0.65 : 1 }
  }
  let image = UIImageView()
  let badge = UILabel()
  let play = UIImageView()
  let check = UIImageView()
  var task: Task<Void, Never>?
  var itemID = ""
  override init(frame: CGRect) {
    super.init(frame: frame)
    contentView.backgroundColor = .secondarySystemBackground
    image.frame = contentView.bounds
    image.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    image.clipsToBounds = true
    image.contentMode = .center
    contentView.addSubview(image)
    play.image = UIImage(systemName: "play.circle.fill")
    play.tintColor = .white
    play.contentMode = .scaleAspectFit
    play.layer.shadowColor = UIColor.black.cgColor
    play.layer.shadowOpacity = 0.35
    play.layer.shadowRadius = 2
    play.isHidden = true
    contentView.addSubview(play)
    badge.font = .preferredFont(forTextStyle: .caption2)
    badge.adjustsFontForContentSizeCategory = true
    badge.textColor = .white
    badge.textAlignment = .center
    badge.backgroundColor = UIColor.black.withAlphaComponent(0.55)
    badge.layer.cornerRadius = 4
    badge.layer.cornerCurve = .continuous
    badge.clipsToBounds = true
    badge.isHidden = true
    contentView.addSubview(badge)
    // 选择态同时用勾选形状和描边表达，避免只靠颜色区分。
    check.image = UIImage(
      systemName: "checkmark.circle.fill",
      withConfiguration: UIImage.SymbolConfiguration(paletteColors: [.white, .systemIndigo]))
    check.contentMode = .scaleAspectFit
    check.layer.shadowColor = UIColor.black.cgColor
    check.layer.shadowOpacity = 0.4
    check.layer.shadowRadius = 2
    check.isHidden = true
    contentView.addSubview(check)
    isAccessibilityElement = true
    accessibilityTraits = .button
  }
  required init?(coder: NSCoder) { fatalError() }
  override func layoutSubviews() {
    super.layoutSubviews()
    let size = CGSize(width: 30, height: 30)
    play.frame = CGRect(
      x: contentView.bounds.midX - size.width / 2, y: contentView.bounds.midY - size.height / 2,
      width: size.width, height: size.height)
    badge.sizeToFit()
    let height = max(18, badge.bounds.height)
    let width = max(28, badge.bounds.width + 10)
    badge.frame = CGRect(
      x: contentView.bounds.maxX - width - 6, y: contentView.bounds.maxY - height - 6, width: width,
      height: height)
    check.frame = CGRect(x: contentView.bounds.maxX - 34, y: 6, width: 28, height: 28)
  }
  override func prepareForReuse() {
    super.prepareForReuse()
    task?.cancel()
    task = nil
    itemID = ""
    accessibilityIdentifier = nil
    accessibilityHint = nil
    image.image = nil
    image.contentMode = .center
    badge.isHidden = true
    play.isHidden = true
    mark(false)
  }
  func mark(_ on: Bool) {
    check.isHidden = !on
    layer.borderWidth = on ? 3 : 0
    layer.borderColor = UIColor.systemIndigo.cgColor
  }
  func placeholder(_ video: Bool) {
    image.contentMode = .center
    image.image = UIImage(systemName: video ? "play.rectangle" : "photo")
    image.tintColor = .tertiaryLabel
  }
  func show(_ photo: UIImage) {
    image.contentMode = .scaleAspectFill
    image.image = photo
  }
  func failed() {
    placeholder(false)
    image.image = UIImage(systemName: "exclamationmark.triangle")
    accessibilityHint = "缩略图暂不可用，点按查看详情"
  }
  func configure(_ item: JSON, video: Bool) {
    itemID = item.string("id")
    let taken = Gallery.day(item.string("taken")).1
    let favorite = item.int("favorite") == 1
    if video {
      let seconds = (item["metadata"] as? JSON)?.double("duration") ?? 0
      let length = Gallery.duration(seconds)
      badge.text = length
      badge.isHidden = length.isEmpty
      play.isHidden = false
      placeholder(true)
      accessibilityLabel =
        "视频" + (length.isEmpty ? "" : " · 时长 " + length) + (taken.isEmpty ? "" : " · " + taken)
        + (favorite ? " · 已收藏" : "")
      accessibilityHint = "封面暂不可用，点按查看详情"
    } else {
      placeholder(false)
      accessibilityLabel = "照片" + (taken.isEmpty ? "" : " · " + taken) + (favorite ? " · 已收藏" : "")
      accessibilityHint = "点按查看详情"
    }
  }
}
final class Day: UICollectionReusableView {
  let label = UILabel()
  override init(frame: CGRect) {
    super.init(frame: frame)
    label.frame = bounds.insetBy(dx: 16, dy: 0)
    label.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    label.font = .preferredFont(forTextStyle: .headline)
    label.adjustsFontForContentSizeCategory = true
    label.accessibilityTraits = .header
    addSubview(label)
  }
  required init?(coder: NSCoder) { fatalError() }
}
final class Gallery: UICollectionViewController, UICollectionViewDataSourcePrefetching {
  let hub: Hub, thumbs: Thumbnails
  var album = "", cursor = ""
  typealias Section = (key: String, title: String, items: [JSON])
  var sections = [Section]()
  private var displayedIDs = Set<String>()

  // 并发改序可能把上一页的成员移到游标之后。保留首次出现的位置，刷新时重新取序。
  static func appendPage(
    _ rows: [JSON], album: Bool, sections: inout [Section], seen: inout Set<String>
  ) {
    for row in rows where seen.insert(row.string("id")).inserted {
      let day = album ? ("album", "相册内容") : Gallery.day(row.string("taken"))
      if sections.last?.key != day.0 { sections.append((day.0, day.1, [])) }
      sections[sections.count - 1].items.append(row)
    }
  }
  var loading: Task<Void, Never>?
  private static let isoFractional: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return f
  }()
  private static let isoPlain: ISO8601DateFormatter = {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime]
    return f
  }()
  private static let keyFormat: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "en_US_POSIX")
    f.dateFormat = "yyyy-MM-dd"
    return f
  }()
  private static let dayTitle: DateFormatter = {
    let f = DateFormatter()
    f.locale = Locale(identifier: "zh_CN")
    f.setLocalizedDateFormatFromTemplate("yMMMd")
    return f
  }()
  /// 日期按设备本地时区归组；服务端按拍摄瞬间倒序返回，本地日期因此单调，不会重复小节。
  static func day(_ taken: String) -> (String, String) {
    guard let date = isoFractional.date(from: taken) ?? isoPlain.date(from: taken) else {
      return ("", "日期未知")
    }
    let key = keyFormat.string(from: date)
    let title = dayTitle.string(from: date)
    return (key, title)
  }
  static func duration(_ seconds: Double) -> String {
    guard seconds.isFinite, seconds > 0 else { return "" }
    let total = Int(seconds.rounded())
    return total >= 3600
      ? String(format: "%d:%02d:%02d", total / 3600, total % 3600 / 60, total % 60)
      : String(format: "%d:%02d", total / 60, total % 60)
  }
  init(_ hub: Hub) {
    self.hub = hub
    thumbs = hub.thumbnails
    let layout = UICollectionViewFlowLayout()
    layout.minimumLineSpacing = 2
    layout.minimumInteritemSpacing = 2
    super.init(collectionViewLayout: layout)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidLoad() {
    super.viewDidLoad()
    collectionView.backgroundColor = .systemBackground
    collectionView.register(Tile.self, forCellWithReuseIdentifier: "tile")
    collectionView.register(
      Day.self, forSupplementaryViewOfKind: UICollectionView.elementKindSectionHeader,
      withReuseIdentifier: "day")
    collectionView.prefetchDataSource = self
    collectionView.refreshControl = UIRefreshControl()
    collectionView.refreshControl?.addTarget(self, action: #selector(refresh), for: .valueChanged)
    controls()
  }
  private var selecting = false
  private var chosen = [JSON]()
  private var selection: JSON?
  private var excluded = Set<String>()
  private var selectionID = UUID()
  private var scope: String {
    var parts = [String]()
    if !album.isEmpty { parts.append("album=" + album) }
    if !filter.isEmpty { parts.append(filter + "=1") }
    if !criteria.query.isEmpty { parts.append(criteria.query) }
    return parts.joined(separator: "&")
  }
  private var selectedCount: Int {
    if let selection { return selection.int("count") - excluded.count }
    return chosen.count
  }
  // 已加载项与总数一致时不提示「含未加载项」，避免小相册出现无意义的说明。
  private var loadedCount: Int { sections.reduce(0) { $0 + $1.items.count } }
  private func clearSelection() {
    selectionID = UUID()
    selection = nil
    excluded.removeAll()
    chosen.removeAll()
  }
  private func selectAll(then action: String? = nil) {
    selecting = true
    if selection != nil {
      clearSelection()
      controls()
      collectionView.reloadData()
      return
    }
    let requestID = UUID()
    selectionID = requestID
    let query = scope
    navigationItem.prompt = "正在统计所有匹配项…"
    performCloud { [self] in
      defer { if selectionID == requestID { controls() } }
      let result = try await hub.cloud.api("photo-selection?" + query)
      guard selectionID == requestID, selecting, query == scope else { return }
      guard result.int("count") > 0 else {
        refresh()
        return
      }
      chosen.removeAll()
      selection = result
      collectionView.reloadData()
      if let action { applySelection(action) }
    }
  }
  private func applySelection(_ name: String) {
    guard let selection, selectedCount > 0 else { return }
    let query = scope
    let body: JSON = [
      "action": name, "snapshot": selection.string("snapshot"),
      "count": selectedCount, "exclude": Array(excluded),
    ]
    let area =
      !album.isEmpty
      ? "相册「" + info.string("title") + "」"
      : (!criteria.query.isEmpty ? "当前筛选结果" : (filter.isEmpty ? "时间轴" : (title ?? "当前列表")))
    let verb =
      name == "purge"
      ? "永久删除原件及所有历史版本，无法撤销"
      : name == "remove"
        ? "从相册移出，保留云端照片" : (name == "restore" ? "从相册回收站恢复" : "从所有云端相册移到相册回收站，手机原件保留")
    let requestID = selectionID
    let amount =
      filter == "trash" && excluded.isEmpty ? "（" + bytes(selection.int("bytes")) + "）" : ""
    ask(
      area + amount + "中选中的 " + String(selectedCount) + " 项（含未加载项）将" + verb + "，继续？",
      destructive: name != "restore"
    ) { [weak self] _ in
      guard let self, requestID == self.selectionID else { return }
      self.performCloud {
        defer {
          self.clearSelection()
          self.refresh()
        }
        try await self.hub.cloud.api("photo-selection?" + query, "POST", body)
      }
    }
  }
  var info = JSON(), filter = ""
  private var criteria = LibraryCriteria()
  private func controls() {
    if album.isEmpty && filter.isEmpty {
      let button = UIBarButtonItem(
        image: UIImage(named: "Filter"),
        primaryAction: UIAction { [weak self] _ in
          guard let self else { return }
          let page = LibraryFilters()
          page.criteria = self.criteria
          page.apply = { [weak self] value in
            guard let self else { return }
            self.criteria = value
            self.sections.removeAll()
            self.cursor = ""
            self.collectionView.reloadData()
            self.controls()
            self.refresh()
          }
          self.present(UINavigationController(rootViewController: page), animated: true)
        })
      button.accessibilityLabel = "筛选图库"
      navigationItem.leftBarButtonItem = selecting ? nil : button
    }
    let trash = filter == "trash"
    let editable = info.string("source").hasPrefix("cloud:")
    var actions = [UIAction]()
    func add(_ title: String, _ icon: String, _ name: String, destructive: Bool = false) {
      actions.append(
        action(title, icon, destructive: destructive) { [weak self] in self?.applyBatch(name) })
    }
    if trash && selectedCount == 0 && selection == nil {
      navigationItem.prompt = "相册回收站 · 清空后无法撤销"
      navigationItem.rightBarButtonItems = [
        UIBarButtonItem(
          title: "清空", primaryAction: UIAction { [weak self] _ in self?.selectAll(then: "purge") }),
        UIBarButtonItem(
          title: "恢复全部",
          primaryAction: UIAction { [weak self] _ in self?.selectAll(then: "restore") }),
        UIBarButtonItem(
          title: "全选", primaryAction: UIAction { [weak self] _ in self?.selectAll() }),
      ]
      navigationItem.rightBarButtonItems?.forEach { $0.isEnabled = loadedCount > 0 }
      return
    }
    if selecting {
      navigationItem.prompt =
        "已选 \(selectedCount) 项" + (selectedCount > loadedCount ? " · 含未加载项" : "")
      if selection != nil {
        if trash {
          add("恢复", "arrow.uturn.backward", "restore")
          add("永久删除", "trash", "purge", destructive: true)
        } else {
          if editable { add("移出当前相册", "minus.circle", "remove") }
          add("移到云端回收站", "trash", "trash", destructive: true)
        }
      } else if trash {
        add("恢复", "arrow.uturn.backward", "restore")
        add("永久删除", "trash", "purge", destructive: true)
      } else {
        add("加入相册", "plus", "add")
        add("用所选项目新建相册", "rectangle.stack.badge.plus", "create_album")
        if editable {
          add("移动到其他相册", "folder", "move")
          add("移出当前相册", "minus.circle", "remove")
          add("调整顺序", "arrow.up.arrow.down", "order")
          if chosen.count == 1 { add("设为封面", "photo", "cover") }
        }
        add("调整拍摄时间", "calendar", "set_taken")
        add("恢复来源时间", "clock.arrow.circlepath", "reset_taken")
        add("收藏", "heart", "favorite")
        add("取消收藏", "heart.slash", "unfavorite")
        if filter == "hidden" {
          add("取消隐藏", "eye", "unhide")
        } else {
          add("隐藏（不加密）", "eye.slash", "hide")
        }
        if filter == "archived" {
          add("取消归档", "tray", "unarchive")
        } else {
          add("归档（保留在相册）", "archivebox", "archive")
        }
        add("移到云端回收站", "trash", "trash")
      }
      let menu = UIBarButtonItem(title: "操作", menu: UIMenu(children: actions))
      menu.isEnabled = selectedCount > 0
      navigationItem.rightBarButtonItems = [
        UIBarButtonItem(
          title: "取消", primaryAction: UIAction { [weak self] _ in self?.toggleSelection() }),
        UIBarButtonItem(
          title: selection == nil ? "全选" : "清空选择",
          primaryAction: UIAction { [weak self] _ in self?.selectAll() }), menu,
      ]
    } else {
      navigationItem.prompt =
        album.isEmpty
        ? (criteria.query.isEmpty ? nil : "已筛选 · 点左上角修改")
        : "\(info.int("asset_count")) 项 · \(info.int("video_count")) 个视频 · \(bytes(info.int("byte_count")))"
      var buttons = [
        UIBarButtonItem(
          title: "选择", primaryAction: UIAction { [weak self] _ in self?.toggleSelection() })
      ]
      if editable {
        buttons.append(
          UIBarButtonItem(
            title: "自动封面",
            primaryAction: UIAction { [weak self] _ in
              guard let self else { return }
              self.performCloud {
                try await self.hub.cloud.api(
                  "albums/" + self.album + "/cover", "DELETE", revision: self.info.int("revision"))
                self.refresh()
              }
            }))
      }
      if album.isEmpty && filter.isEmpty {
        let backup = UIBarButtonItem(
          image: UIImage(named: "CloudUpload"),
          primaryAction: UIAction { [weak self] _ in
            if let self { self.push(BackupPanel(self.hub)) }
          })
        backup.accessibilityLabel = "照片备份"
        buttons.insert(
          UIBarButtonItem(
            title: "相册簿",
            primaryAction: UIAction { [weak self] _ in if let self { self.push(Albums(self.hub)) } }
          ), at: 0)
        buttons.append(backup)
      }
      navigationItem.rightBarButtonItems = buttons
    }
  }
  private func toggleSelection() {
    selecting.toggle()
    clearSelection()
    controls()
    collectionView.reloadData()
  }
  private func applyBatch(_ name: String) {
    if selection != nil {
      applySelection(name)
      return
    }
    var body: JSON = [
      "action": name,
      "items": chosen.map { ["id": $0.string("id"), "revision": $0.int("revision")] as JSON },
    ]
    if !album.isEmpty {
      body["album"] = album
      body["revision"] = info.int("revision")
    }
    let submit: (JSON) -> Void = { [weak self] request in
      guard let self else { return }
      self.performCloud {
        try await self.hub.cloud.api("photo-actions", "POST", request)
        self.refresh()
      }
    }
    switch name {
    case "create_album":
      ask("用所选 " + String(chosen.count) + " 项新建相册", value: "") { [weak self] title in
        guard !title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
          self?.report("请输入相册名称")
          return
        }
        body["title"] = title
        submit(body)
      }
    case "add", "move":
      let picker = Albums(hub)
      picker.pick = { [weak self] dest in
        self?.dismiss(animated: true)
        let target = name == "move"
        body[target ? "target" : "album"] = dest.string("id")
        body[target ? "target_revision" : "revision"] = dest.int("revision")
        submit(body)
      }
      present(UINavigationController(rootViewController: picker), animated: true)
    case "set_taken":
      let page = CaptureTime()
      page.title = "统一设置所选 " + String(chosen.count) + " 项"
      page.save = { date in
        body["taken"] = ISO8601DateFormatter().string(from: date)
        submit(body)
      }
      let nav = UINavigationController(rootViewController: page)
      nav.sheetPresentationController?.detents = [.medium(), .large()]
      present(nav, animated: true)
    case "reset_taken":
      ask("将所选 " + String(chosen.count) + " 项恢复为来源时间？") { _ in submit(body) }
    case "order":
      ask("输入起始位置，从 0 开始", value: "0") { [weak self] value in
        guard let pos = Int(value), pos >= 0 else {
          self?.report("位置应为非负整数")
          return
        }
        body["position"] = pos
        submit(body)
      }
    case "trash", "purge":
      ask(name == "trash" ? "从所有云端相册移到回收站？手机原件保留" : "永久删除所选原件及所有历史版本？无法撤销", destructive: true) {
        _ in submit(body)
      }
    default: submit(body)
    }
  }
  private var needsReload = false
  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    if needsReload || sections.reduce(0, { $0 + $1.items.count }) <= 90 { refresh() }
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    let w = collectionView.bounds.width
    if let flow = collectionViewLayout as? UICollectionViewFlowLayout {
      let side = floor((w - 4) / 3)
      if side > 0 {
        flow.itemSize = CGSize(width: side, height: side)
        flow.headerReferenceSize = CGSize(
          width: w, height: max(48, UIFont.preferredFont(forTextStyle: .headline).lineHeight + 16))
      }
    }
  }
  @objc func refresh() {
    loading?.cancel()
    load("")
  }
  func load(_ token: String) {
    loading = Task { [self] in
      defer {
        if !Task.isCancelled {
          loading = nil
          collectionView.refreshControl?.endRefreshing()
        }
      }
      do {
        if token.isEmpty && !album.isEmpty {
          let detail = try await hub.cloud.api("albums/" + album)
          try Task.checkCancellation()
          info = detail
        }
        let result = try await hub.cloud.api(
          "assets?limit=90&cursor=" + token + "&" + scope)
        try Task.checkCancellation()
        if token.isEmpty {
          sections = []
          needsReload = false
          displayedIDs.removeAll(keepingCapacity: true)
          clearSelection()
          selecting = filter == "trash"
        }
        cursor = result.string("next_cursor")
        Self.appendPage(
          result.list(), album: !album.isEmpty, sections: &sections, seen: &displayedIDs)
        // 首屏填充后再判断回收站能否全选，避免将有内容的页面当作空列表。
        if token.isEmpty { controls() }
        collectionView.reloadData()
        empty(
          sections.isEmpty ? (criteria.query.isEmpty ? "暂无照片" : "没有匹配的照片或视频") : nil,
          "photo.on.rectangle")
      } catch { if !Task.isCancelled { report(error.localizedDescription) } }
    }
  }
  override func numberOfSections(in collectionView: UICollectionView) -> Int { sections.count }
  override func collectionView(
    _ collectionView: UICollectionView, numberOfItemsInSection section: Int
  ) -> Int { sections[section].items.count }
  override func collectionView(
    _ collectionView: UICollectionView, viewForSupplementaryElementOfKind kind: String,
    at p: IndexPath
  ) -> UICollectionReusableView {
    let v =
      collectionView.dequeueReusableSupplementaryView(
        ofKind: kind, withReuseIdentifier: "day", for: p) as! Day
    v.label.text = sections[p.section].title
    return v
  }
  override func collectionView(_ collectionView: UICollectionView, cellForItemAt p: IndexPath)
    -> UICollectionViewCell
  {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "tile", for: p) as! Tile
    let item = sections[p.section].items[p.item]
    let video = item.string("kind") == "video"
    cell.configure(item, video: video)
    let marked =
      selection != nil
      ? !excluded.contains(item.string("id"))
      : chosen.contains { $0.string("id") == item.string("id") }
    cell.mark(marked)
    cell.accessibilityTraits = marked ? [.button, .selected] : .button
    if selecting { cell.accessibilityHint = "点按切换选择" }
    let id = item.string("id")
    if !video {
      cell.task = Task { [thumbs, weak cell] in
        do {
          let image = try await thumbs.load(item)
          guard let cell, !Task.isCancelled, cell.itemID == id else { return }
          cell.show(image)
          cell.accessibilityIdentifier = "loaded-photo"
        } catch {
          guard let cell, !Task.isCancelled, cell.itemID == id else { return }
          cell.failed()
        }
      }
    }
    if p.section == sections.count - 1, p.item == sections[p.section].items.count - 1,
      !cursor.isEmpty, loading == nil
    {
      load(cursor)
    }
    return cell
  }
  func collectionView(_ collectionView: UICollectionView, prefetchItemsAt paths: [IndexPath]) {
    for p in paths.prefix(4) {
      // 刷新清空旧分页后，UIKit 可能仍传来旧位置。
      guard sections.indices.contains(p.section), sections[p.section].items.indices.contains(p.item)
      else { continue }
      let item = sections[p.section].items[p.item]
      if item.string("kind") != "video" { Task { [thumbs] in await thumbs.prefetch(item) } }
    }
  }
  override func collectionView(_ collectionView: UICollectionView, didSelectItemAt p: IndexPath) {
    if selecting || filter == "trash" {
      selecting = true
      let item = sections[p.section].items[p.item]
      selectionID = UUID()
      if selection != nil {
        let id = item.string("id")
        if !excluded.insert(id).inserted { excluded.remove(id) }
      } else if let i = chosen.firstIndex(where: { $0.string("id") == item.string("id") }) {
        chosen.remove(at: i)
      } else if chosen.count < 500 {
        chosen.append(item)
      } else {
        report("每次最多选择 500 项")
        return
      }
      controls()
      collectionView.reloadItems(at: [p])
      return
    }
    let page = PhotoDetail(hub)
    page.item = sections[p.section].items[p.item]
    page.changed = { [weak self] in self?.needsReload = true }
    push(page)
  }
}
final class Albums: List, UISearchResultsUpdating {
  private var catalog = [JSON]()
  private var covers = [IndexPath: String]()
  override func tableView(_ tableView: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell
  {
    let cell = super.tableView(tableView, cellForRowAt: path)
    if let id = covers[path] {
      Task { [weak self, weak cell] in
        guard let self, let image = try? await self.hub.thumbnails.load(["id": id], pixels: 96),
          let cell, tableView.indexPath(for: cell) == path, self.covers[path] == id,
          var content = cell.contentConfiguration as? UIListContentConfiguration
        else { return }
        content.image = image.withRenderingMode(.alwaysOriginal)
        content.imageProperties.maximumSize = CGSize(width: 36, height: 36)
        content.imageProperties.cornerRadius = 5
        cell.contentConfiguration = content
      }
    }
    return cell
  }
  private func copyAlbum(_ item: JSON) {
    ask("创建独立的云端副本", value: item.string("title")) { [weak self] title in
      guard let self else { return }
      self.performCloud {
        try await self.hub.cloud.api(
          "albums/" + item.string("id") + "/copies", "POST", ["title": title],
          revision: item.int("revision"))
        self.report("副本已保存到云端相册根目录")
        self.refresh()
      }
    }
  }
  func updateSearchResults(for searchController: UISearchController) { render() }
  private func system(_ filter: String, _ title: String) {
    let page = Gallery(hub)
    page.filter = filter
    page.title = title
    push(page)
  }
  var parentID = "", source = "", pick: ((JSON) -> Void)?, foldersOnly = false
  override func viewDidLoad() {
    super.viewDidLoad()
    if title == nil { title = "相册簿" }
    if parentID.isEmpty {
      let search = UISearchController(searchResultsController: nil)
      search.searchResultsUpdater = self
      search.obscuresBackgroundDuringPresentation = false
      search.searchBar.placeholder = "搜索相册或文件夹"
      navigationItem.searchController = search
    }
    if pick == nil && (parentID.isEmpty || source.hasPrefix("cloud:")) {
      navigationItem.rightBarButtonItem = UIBarButtonItem(
        image: UIImage(systemName: "plus"),
        menu: UIMenu(children: [
          action("新建相册", "rectangle.stack.badge.plus") { [weak self] in self?.edit(nil, false) },
          action("新建文件夹", "folder.badge.plus") { [weak self] in self?.edit(nil, true) },
        ]))
    }
  }
  override func refresh() {
    super.refresh()
    performCloud { [self] in
      let folders = try await self.hub.cloud.api("album-folders").list()
      let albums = try await self.hub.cloud.api("albums").list()
      self.catalog = folders + albums
      self.render()
    }
  }
  private func render() {
    let term = navigationItem.searchController?.searchBar.text ?? ""
    var rows = [(String, [Row])]()
    if parentID.isEmpty && pick == nil && term.isEmpty {
      rows.append(
        (
          "系统",
          [
            Row("我的收藏", "heart") { [weak self] in self?.system("favorite", "我的收藏") },
            Row("已归档", "archivebox") { [weak self] in self?.system("archived", "已归档") },
            Row("已隐藏", "eye.slash") { [weak self] in self?.system("hidden", "已隐藏") },
            Row("相册回收站", "trash") { [weak self] in self?.system("trash", "相册回收站") },
          ]
        ))
    }
    if self.foldersOnly {
      rows.append(
        (
          "",
          [
            Row("移到这里", "arrow.down.to.line") { [weak self] in
              self?.pick?(["id": self?.parentID ?? ""])
            }
          ]
        ))
    }
    covers.removeAll()
    for owner in [true, false] {
      let items = catalog.filter {
        $0.string("source").hasPrefix("cloud:") == owner
          && (term.isEmpty
            ? $0.string("parent") == self.parentID
            : $0.string("title").localizedCaseInsensitiveContains(term))
          && (!self.foldersOnly || $0.string("kind") == "folder") && (owner || self.pick == nil)
      }.sorted {
        // 位置相同是常态（历史数据、并发新建）；再用标题兜底，避免每次刷新顺序变化。
        if $0.int("position") != $1.int("position") {
          return $0.int("position") < $1.int("position")
        }
        return $0.string("title") < $1.string("title")
      }
      if items.isEmpty { continue }
      for (index, item) in items.enumerated() {
        covers[IndexPath(row: index, section: rows.count)] = item["cover"] as? String
      }
      rows.append(
        (
          owner ? "云端" : "手机备份 · 只读",
          items.map { item in
            let folder = item.string("kind") == "folder"
            let menu =
              owner && self.pick == nil
              ? UIMenu(children: [
                action("重命名", "pencil") { [weak self] in self?.edit(item, folder) },
                action("调整顺序", "arrow.up.arrow.down") { [weak self] in
                  self?.ask("输入位置，从 0 开始", value: String(item.int("position"))) { value in
                    guard let pos = Int(value), pos >= 0 else {
                      self?.report("位置应为非负整数")
                      return
                    }
                    var copy = item
                    copy["position"] = pos
                    self?.save(copy, folder, item.string("title"), item.string("parent"))
                  }
                },
                action("移动", "folder") { [weak self] in self?.move(item, folder) },
                action("删除", "trash", destructive: true) { [weak self] in self?.remove(item, folder)
                },
              ])
              : (!folder && self.pick == nil
                ? UIMenu(children: [
                  action("复制到云端", "doc.on.doc") { [weak self] in self?.copyAlbum(item) }
                ]) : nil)
            return Row(
              item.string("title"), folder ? "folder" : "rectangle.stack",
              folder ? "" : "\(item.int("asset_count")) 项", menu: menu
            ) {
              [weak self] in
              guard let self else { return }
              if folder {
                let next = Albums(self.hub)
                next.title = item.string("title")
                next.parentID = item.string("id")
                next.source = item.string("source")
                next.pick = self.pick
                next.foldersOnly = self.foldersOnly
                self.push(next)
              } else if let pick = self.pick {
                pick(item)
              } else {
                let next = Gallery(self.hub)
                next.title = item.string("title")
                next.album = item.string("id")
                next.info = item
                self.push(next)
              }
            }
          }
        ))
    }
    self.groups = rows
    self.empty(rows.isEmpty ? "暂无相册" : nil, "rectangle.stack")
  }
  func move(_ item: JSON, _ folder: Bool) {
    let picker = Albums(hub)
    picker.foldersOnly = true
    picker.pick = { [weak self] row in
      self?.dismiss(animated: true)
      self?.save(item, folder, item.string("title"), row.string("id"))
    }
    present(UINavigationController(rootViewController: picker), animated: true)
  }
  func edit(_ item: JSON?, _ folder: Bool) {
    ask(item == nil ? "输入名称" : "重命名", value: item?.string("title") ?? "") { name in
      self.save(item, folder, name, item?.string("parent") ?? self.parentID)
    }
  }
  func save(_ item: JSON?, _ folder: Bool, _ name: String, _ parentID: String) {
    // 新建不传位置，由服务器追加到末尾；固定传 0 会让所有相册位置相同、列表顺序不稳定。
    var body: JSON = ["title": name]
    if let item { body["position"] = item.int("position") }
    if !parentID.isEmpty { body["parent"] = parentID }
    let path = (folder ? "album-folders" : "albums") + (item.map { "/" + $0.string("id") } ?? "")
    performCloud {
      try await self.hub.cloud.api(
        path, item == nil ? "POST" : "PATCH", body, revision: item?.int("revision"))
      self.refresh()
    }
  }
  func remove(_ item: JSON, _ folder: Bool) {
    // 文件夹删除不会连带删除子项，先给出明确处置说明，服务端以 409 兜底。
    if folder, catalog.contains(where: { $0.string("parent") == item.string("id") }) {
      report("请先移走或删除其中的相册和文件夹。照片不会被删除。")
      return
    }
    ask("删除「" + item.string("title") + "」？原件将保留", destructive: true) { _ in
      self.performCloud {
        try await self.hub.cloud.api(
          (folder ? "album-folders/" : "albums/") + item.string("id"), "DELETE",
          revision: item.int("revision"))
        self.refresh()
      }
    }
  }
}
final class PhotoDetail: List {
  var changed: (() -> Void)?
  var item = JSON()
  private let canvas = UIImageView()
  private var mediaTask: Task<Void, Never>?
  private var player: AVPlayerViewController?
  private var movie: URL?
  override func viewDidLoad() {
    super.viewDidLoad()
    navigationItem.largeTitleDisplayMode = .never
    canvas.frame = CGRect(
      x: 0, y: 0, width: view.bounds.width,
      height: min(view.bounds.height * 0.42, view.bounds.width))
    canvas.contentMode = .scaleAspectFit
    canvas.backgroundColor = .secondarySystemGroupedBackground
    canvas.isAccessibilityElement = true
    canvas.accessibilityLabel = "正在加载预览"
    tableView.tableHeaderView = canvas
    let spinner = UIActivityIndicatorView(style: .medium)
    spinner.autoresizingMask = [
      .flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin,
    ]
    spinner.center = CGPoint(x: canvas.bounds.midX, y: canvas.bounds.midY)
    canvas.addSubview(spinner)
    spinner.startAnimating()
    mediaTask = Task { [weak self, hub, item] in
      defer { spinner.stopAnimating() }
      do {
        if item.string("kind") == "video" {
          let file = try await hub.cloud.moviePreview(item.string("id"))
          guard let self, !Task.isCancelled else {
            try? FileManager.default.removeItem(at: file)
            return
          }
          self.movie = file
          let control = AVPlayerViewController()
          self.player = control
          control.player = AVPlayer(url: file)
          self.addChild(control)
          control.view.frame = self.canvas.bounds
          control.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
          self.canvas.isAccessibilityElement = false
          self.canvas.isUserInteractionEnabled = true
          self.canvas.addSubview(control.view)
          control.didMove(toParent: self)
        } else {
          let image = try await hub.thumbnails.load(item, pixels: 1600)
          guard let self, !Task.isCancelled else { return }
          self.canvas.image = image
          self.canvas.accessibilityLabel = "照片预览"
          self.canvas.isUserInteractionEnabled = true
          self.canvas.addGestureRecognizer(
            UITapGestureRecognizer(target: self, action: #selector(self.zoom)))
        }
      } catch {
        guard let self, !Task.isCancelled else { return }
        self.canvas.accessibilityLabel = "预览不可用"
        let c = UILabel(frame: self.canvas.bounds)
        c.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        c.textAlignment = .center
        c.textColor = .secondaryLabel
        c.numberOfLines = 0
        c.text = "预览不可用，可在下方下载原件"
        self.canvas.addSubview(c)
      }
    }
  }
  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    // 首次 viewDidLoad 时表视图可能还没有最终尺寸，表头不会自动重算高度。
    let width = tableView.bounds.width
    let height = max(180, min(tableView.bounds.height * 0.44, width))
    if width > 0, abs(canvas.frame.height - height) > 0.5 {
      canvas.frame = CGRect(x: 0, y: 0, width: width, height: height)
      tableView.tableHeaderView = canvas
    }
  }
  @objc private func zoom() {
    guard let image = canvas.image else { return }
    let viewer = ZoomPhoto()
    viewer.photo.image = image
    present(viewer, animated: true)
  }
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    player?.player?.pause()
  }
  deinit {
    mediaTask?.cancel()
    if let movie { try? FileManager.default.removeItem(at: movie) }
  }

  override func refresh() {
    super.refresh()
    performCloud { [self] in
      let data = try await self.hub.cloud.api("assets/" + self.item.string("id"))
      self.item = data
      self.title = ["live": "实况照片", "video": "视频", "raw": "RAW"][data.string("kind")] ?? "照片"
      let favorite = data.int("favorite") == 1
      var rows = [
        Row(favorite ? "取消收藏" : "收藏", favorite ? "heart.fill" : "heart") { [weak self] in
          guard let self else { return }
          self.performCloud {
            try await self.hub.cloud.api(
              "assets/" + data.string("id"), "PATCH", ["favorite": !favorite],
              revision: data.int("revision"))
            self.refresh()
          }
        }, Row("管理所属相册", "rectangle.stack.badge.plus") { [weak self] in self?.membership() },
      ]
      rows.append(
        Row("编辑说明", "pencil", data.string("caption")) { [weak self] in
          self?.ask("照片说明", value: data.string("caption")) { caption in
            guard let self else { return }
            self.performCloud {
              try await self.hub.cloud.api(
                "assets/" + data.string("id"), "PATCH", ["caption": caption],
                revision: data.int("revision"))
              self.refresh()
            }
          }
        })
      let archived = data.int("archived") == 1
      let hidden = data.int("hidden") == 1
      rows.append(
        Row(archived ? "取消归档" : "归档（保留相册）", "archivebox") { [weak self] in
          self?.organizeItem(data, archived ? "unarchive" : "archive")
        })
      rows.append(
        Row(hidden ? "取消隐藏" : "隐藏（不加密）", "eye.slash") { [weak self] in
          self?.organizeItem(data, hidden ? "unhide" : "hide")
        })
      rows.append(
        Row("移到云端回收站", "trash") { [weak self] in
          self?.ask("从所有相册移到云端回收站？手机原件保留", destructive: true) { _ in
            self?.organizeItem(data, "trash")
          }
        })
      let all = data.list("resources")
      let current = all.filter { $0.int("version") == data.int("version") }
      if data.string("kind") == "live" {
        rows.insert(
          Row("播放实况照片", "livephoto") { [weak self] in self?.originals(current, false) }, at: 0)
      }
      rows.append(
        Row("恢复至系统照片", "square.and.arrow.down") { [weak self] in
          self?.ask("将这项原件添加到系统图库？") { _ in self?.originals(current, true) }
        })
      let precise = ISO8601DateFormatter()
      precise.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
      let date =
        precise.date(from: data.string("taken"))
        ?? ISO8601DateFormatter().date(from: data.string("taken"))
      let meta = data["metadata"] as? JSON ?? [:]
      var details = [Row]()
      if meta.int("width") > 0 && meta.int("height") > 0 {
        details.append(
          Row("尺寸", "aspectratio", String(meta.int("width")) + " × " + String(meta.int("height"))))
      }
      if meta.double("duration") > 0 {
        details.append(Row("时长", "clock", Gallery.duration(meta.double("duration"))))
      }
      if let latitude = meta["latitude"] as? NSNumber,
        let longitude = meta["longitude"] as? NSNumber
      {
        details.append(
          Row(
            "拍摄坐标", "location",
            String(format: "%.5f, %.5f", latitude.doubleValue, longitude.doubleValue)))
      }
      let source = data.string("source")
      details.append(
        Row(
          "来源", "externaldrive",
          source.hasPrefix("cloud:") ? "云端导入" : "备份来源 · " + String(source.suffix(6))))
      if !data.string("adjusted_taken").isEmpty {
        details.append(
          Row(
            "来源时间", "calendar",
            data.string("original_taken").isEmpty ? "未知" : data.string("original_taken")))
      }
      self.groups = [
        (date?.formatted(date: .abbreviated, time: .shortened) ?? "日期未知", rows),
        ("照片信息", details),
        (
          "原始资源 · 点击下载和预览",
          all.map { r in
            Row(
              r.string("name"), "arrow.down.circle",
              "版本 \(r.int("version")) · " + r.string("role") + " · " + bytes(r.int("size"))
            ) { [weak self] in
              if let self {
                self.retrieve(self.hub, r, "asset-resources/" + r.string("id") + "/content")
              }
            }
          }
        ),
      ]
    }
  }
  private func organizeItem(_ data: JSON, _ action: String) {
    self.performCloud {
      let selected = ["id": data.string("id"), "revision": data.int("revision")] as JSON
      try await self.hub.cloud.api(
        "photo-actions", "POST", ["action": action, "items": [selected]])
      self.changed?()
      self.navigationController?.popViewController(animated: true)
    }
  }
  func membership() {
    let picker = Albums(hub)
    picker.pick = { [weak self] album in
      guard let self else { return }
      self.dismiss(animated: true)
      let id = album.string("id")
      let remove = (self.item["albums"] as? [String] ?? []).contains(id)
      self.ask((remove ? "移出" : "加入") + album.string("title") + "？") { _ in
        self.performCloud {
          // 加入时不指定位置，由服务器追加到相册末尾，保留原有成员顺序。
          try await self.hub.cloud.api(
            "albums/" + id + "/assets/" + self.item.string("id"), remove ? "DELETE" : "PUT",
            remove ? nil : [:], revision: album.int("revision"))
          self.refresh()
        }
      }
    }
    present(UINavigationController(rootViewController: picker), animated: true)
  }
  func originals(_ list: [JSON], _ restore: Bool) {
    performCloud { [self] in
      let selected = list.filter { ["photo", "pairedVideo", "video"].contains($0.string("role")) }
      let live = self.item.string("kind") == "live"
      guard selected.count == (live ? 2 : 1) else { throw Problem("资源组合不受支持，请单独导出") }
      let root = try directory(URL.temporaryDirectory.appendingPathComponent(UUID().uuidString))
      defer { try? FileManager.default.removeItem(at: root) }
      var urls = [URL]()
      for r in selected {
        _ = try directory(root)
        let url = Job(name: r.string("name"), size: 0, sum: "").url(root)
        try await self.hub.cloud.download(
          "asset-resources/" + r.string("id") + "/content", to: url, size: r.int("size"),
          sum: r.string("sha256"))
        urls.append(url)
      }
      if restore {
        guard await PHPhotoLibrary.requestAuthorization(for: .addOnly) == .authorized else {
          throw Problem("请授权添加照片")
        }
        let files = urls
        try await PHPhotoLibrary.shared().performChanges {
          let req = PHAssetCreationRequest.forAsset()
          for (i, url) in files.enumerated() {
            let role = selected[i].string("role")
            let options = PHAssetResourceCreationOptions()
            options.originalFilename = selected[i].string("name")
            req.addResource(
              with: role == "pairedVideo" ? .pairedVideo : role == "video" ? .video : .photo,
              fileURL: url, options: options)
          }
        }
        self.report("已保存到系统照片")
      } else {
        let photo: PHLivePhoto = try await withCheckedThrowingContinuation { c in
          PHLivePhoto.request(
            withResourceFileURLs: urls, placeholderImage: nil, targetSize: .zero,
            contentMode: .aspectFit
          ) { photo, info in
            if info[PHLivePhotoInfoIsDegradedKey] as? Bool == true { return }
            if let photo {
              c.resume(returning: photo)
            } else {
              c.resume(throwing: Problem("无法配对实况照片"))
            }
          }
        }
        let page = UIViewController()
        let view = PHLivePhotoView()
        page.view = view
        view.livePhoto = photo
        self.push(page)
        view.startPlayback(with: .full)
      }
    }
  }
}

final class ZoomPhoto: UIViewController, UIScrollViewDelegate {
  let photo = UIImageView()
  private let scroll = UIScrollView()
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    scroll.frame = view.bounds
    scroll.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    scroll.delegate = self
    scroll.maximumZoomScale = 5
    photo.frame = scroll.bounds
    photo.contentMode = .scaleAspectFit
    view.addSubview(scroll)
    scroll.addSubview(photo)
    let tap = UITapGestureRecognizer(target: self, action: #selector(toggle(_:)))
    tap.numberOfTapsRequired = 2
    scroll.addGestureRecognizer(tap)
  }
  func viewForZooming(in scrollView: UIScrollView) -> UIView? { photo }
  @objc private func toggle(_ tap: UITapGestureRecognizer) {
    if scroll.zoomScale > 1 {
      scroll.setZoomScale(1, animated: !UIAccessibility.isReduceMotionEnabled)
      return
    }
    let pt = tap.location(in: photo)
    let size = CGSize(width: scroll.bounds.width / 3, height: scroll.bounds.height / 3)
    scroll.zoom(
      to: CGRect(origin: CGPoint(x: pt.x - size.width / 2, y: pt.y - size.height / 2), size: size),
      animated: !UIAccessibility.isReduceMotionEnabled)
  }
}

private struct LibraryCriteria {
  var text = "", type = 0, unfiled = false, ascending = false
  var start: Date?, end: Date?
  var large = false, duplicates = false, subtype = 0
  var query: String {
    var parts = URLComponents()
    var items = [URLQueryItem]()
    func add(_ key: String, _ value: String) {
      items.append(URLQueryItem(name: key, value: value))
    }
    if !text.isEmpty { add("q", text) }
    if type > 0 { add("kind", ["", "photo", "video", "live", "raw"][type]) }
    if subtype > 0 { add("subtype", ["", "screenshot", "panorama", "burst"][subtype]) }
    if unfiled { add("unfiled", "1") }
    if large { add("min_bytes", "104857600") }
    if duplicates { add("duplicates", "1") }
    if ascending { add("sort", "asc") }
    let calendar = Calendar.current
    let iso = ISO8601DateFormatter()
    if let start { add("from", iso.string(from: calendar.startOfDay(for: start))) }
    if let end, let interval = calendar.dateInterval(of: .day, for: end) {
      add("until", iso.string(from: interval.end))
    }
    parts.queryItems = items
    return (parts.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
  }
}

private final class LibraryFilters: UIViewController {
  var criteria = LibraryCriteria()
  var apply: ((LibraryCriteria) -> Void)?
  private let field = UITextField()
  private let subtype = UISegmentedControl(items: ["不限属性", "截图", "全景", "连拍"])
  private let kind = UISegmentedControl(items: ["全部", "照片", "视频", "实况", "RAW"])
  private let unfiled = UISwitch(), ascending = UISwitch()
  private let start = UIDatePicker(), end = UIDatePicker()
  private let large = UISwitch(), duplicates = UISwitch()
  private let since = UISwitch(), through = UISwitch()

  override func viewDidLoad() {
    super.viewDidLoad()
    title = "筛选图库"
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      title: "重置",
      primaryAction: UIAction { [weak self] _ in
        self?.finish(LibraryCriteria())
      })
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: "完成",
      primaryAction: UIAction { [weak self] _ in
        guard let self else { return }
        self.finish(
          LibraryCriteria(
            text: self.field.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "",
            type: self.kind.selectedSegmentIndex, unfiled: self.unfiled.isOn,
            ascending: self.ascending.isOn,
            start: self.since.isOn ? self.start.date : nil,
            end: self.through.isOn ? self.end.date : nil,
            large: self.large.isOn, duplicates: self.duplicates.isOn,
            subtype: self.subtype.selectedSegmentIndex))
      })
    view.backgroundColor = .systemGroupedBackground
    let scroll = UIScrollView()
    scroll.keyboardDismissMode = .interactive
    let stack = UIStackView()
    stack.axis = .vertical
    stack.spacing = 20
    view.addSubview(scroll)
    scroll.addSubview(stack)
    scroll.translatesAutoresizingMaskIntoConstraints = false
    stack.translatesAutoresizingMaskIntoConstraints = false
    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
      scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 20),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -20),
      stack.centerXAnchor.constraint(equalTo: scroll.frameLayoutGuide.centerXAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -36),
    ])
    field.borderStyle = .roundedRect
    field.placeholder = "文件名或说明"
    field.text = criteria.text
    field.clearButtonMode = .whileEditing
    field.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
    kind.selectedSegmentIndex = criteria.type
    stack.addArrangedSubview(field)
    stack.addArrangedSubview(kind)
    subtype.selectedSegmentIndex = criteria.subtype
    stack.addArrangedSubview(subtype)
    func row(_ title: String, _ toggle: UISwitch, _ on: Bool, _ picker: UIDatePicker? = nil) {
      let label = UILabel()
      label.text = title
      label.font = .preferredFont(forTextStyle: .body)
      label.adjustsFontForContentSizeCategory = true
      label.numberOfLines = 0
      toggle.accessibilityLabel = title
      toggle.isOn = on
      let line = UIStackView(arrangedSubviews: [label, toggle])
      line.alignment = .center
      if let picker {
        picker.datePickerMode = .date
        picker.isEnabled = on
        line.insertArrangedSubview(picker, at: 1)
        line.spacing = 8
        toggle.addAction(
          UIAction { [weak toggle] _ in picker.isEnabled = toggle?.isOn == true },
          for: .valueChanged)
      }
      stack.addArrangedSubview(line)
    }
    start.date = criteria.start ?? Date()
    end.date = criteria.end ?? Date()
    row("拍摄自", since, criteria.start != nil, start)
    row("截至", through, criteria.end != nil, end)
    row("未加入云端相册", unfiled, criteria.unfiled)
    row("至少 100 MiB", large, criteria.large)
    row("当前资源完全重复", duplicates, criteria.duplicates)
    row("最早拍摄优先", ascending, criteria.ascending)
  }

  private func finish(_ value: LibraryCriteria) {
    if let a = value.start, let b = value.end,
      Calendar.current.compare(a, to: b, toGranularity: .day) == .orderedDescending
    {
      navigationItem.prompt = "结束日期不能早于开始日期"
      return
    }
    apply?(value)
    dismiss(animated: true)
  }
}

private final class CaptureTime: UIViewController {
  var save: ((Date) -> Void)?
  private let picker = UIDatePicker()

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemBackground
    picker.datePickerMode = .dateAndTime
    picker.preferredDatePickerStyle = .compact
    picker.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(picker)
    NSLayoutConstraint.activate([
      picker.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      picker.centerYAnchor.constraint(equalTo: view.safeAreaLayoutGuide.centerYAnchor),
    ])
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      title: "取消",
      primaryAction: UIAction { [weak self] _ in
        self?.dismiss(animated: true)
      })
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      title: "保存",
      primaryAction: UIAction { [weak self] _ in
        guard let self else { return }
        let date = self.picker.date
        self.dismiss(animated: true) { self.save?(date) }
      })
  }
}
