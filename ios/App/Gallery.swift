import AVKit
import ImageIO
import PhotosUI
import UIKit

actor Thumbnails {
  let cache = NSCache<NSString, UIImage>()
  let cloud: Cloud
  var tasks = [String: Task<UIImage, Error>]()
  init(_ cloud: Cloud) {
    self.cloud = cloud
    cache.totalCostLimit = 48 * 1024 * 1024
  }
  func load(_ item: JSON, pixels: Int = 420) async throws -> UIImage {
    let id = item.string("id")
    let key = id + "-" + String(item.int("version")) + "-" + String(pixels)
    if let image = cache.object(forKey: key as NSString) { return image }
    if let task = tasks[key] { return try await task.value }
    let task = Task<UIImage, Error> {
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
    }
    tasks[key] = task
    defer { tasks[key] = nil }
    return try await task.value
  }
}
final class Tile: UICollectionViewCell {
  override var isHighlighted: Bool {
    didSet { image.alpha = isHighlighted ? 0.65 : 1 }
  }
  let image = UIImageView()
  var task: Task<Void, Never>?
  override init(frame: CGRect) {
    super.init(frame: frame)
    image.frame = contentView.bounds
    image.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    image.clipsToBounds = true
    contentView.addSubview(image)
    backgroundColor = .secondarySystemBackground
    isAccessibilityElement = true
    accessibilityTraits = .button
  }
  required init?(coder: NSCoder) { fatalError() }
  override func prepareForReuse() {
    super.prepareForReuse()
    task?.cancel()
    accessibilityIdentifier = nil
    image.image = nil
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
    addSubview(label)
  }
  required init?(coder: NSCoder) { fatalError() }
}
final class Gallery: UICollectionViewController, UICollectionViewDataSourcePrefetching {
  let hub: Hub, thumbs: Thumbnails
  var album = "", cursor = "", sections = [(String, [JSON])]()
  var loading: Task<Void, Never>?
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
    if album.isEmpty {
      navigationItem.rightBarButtonItems = [
        UIBarButtonItem(
          title: "相册簿",
          primaryAction: UIAction { [weak self] _ in if let self { self.push(Albums(self.hub)) } }),
        UIBarButtonItem(
          image: UIImage(named: "CloudUpload"),
          primaryAction: UIAction { [weak self] _ in
            if let self { self.push(BackupPanel(self.hub)) }
          }),
      ]
      navigationItem.rightBarButtonItems?.last?.accessibilityLabel = "照片备份"
    }
  }
  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    if sections.reduce(0, { $0 + $1.1.count }) <= 90 { refresh() }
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
        let result = try await hub.cloud.api("assets?limit=90&album=" + album + "&cursor=" + token)
        try Task.checkCancellation()
        if token.isEmpty { sections = [] }
        cursor = result.string("next_cursor")
        for row in result.list() {
          let day = album.isEmpty ? String(row.string("taken").prefix(10)) : "相册内容"
          if sections.last?.0 != day { sections.append((day, [])) }
          sections[sections.count - 1].1.append(row)
        }
        collectionView.reloadData()
        empty(sections.isEmpty ? "暂无照片" : nil, "photo.on.rectangle")
      } catch { if !Task.isCancelled { report(error.localizedDescription) } }
    }
  }
  override func numberOfSections(in collectionView: UICollectionView) -> Int { sections.count }
  override func collectionView(
    _ collectionView: UICollectionView, numberOfItemsInSection section: Int
  ) -> Int { sections[section].1.count }
  override func collectionView(
    _ collectionView: UICollectionView, viewForSupplementaryElementOfKind kind: String,
    at p: IndexPath
  ) -> UICollectionReusableView {
    let v =
      collectionView.dequeueReusableSupplementaryView(
        ofKind: kind, withReuseIdentifier: "day", for: p) as! Day
    v.label.text = sections[p.section].0.isEmpty ? "日期未知" : sections[p.section].0
    return v
  }
  override func collectionView(_ collectionView: UICollectionView, cellForItemAt p: IndexPath)
    -> UICollectionViewCell
  {
    let cell = collectionView.dequeueReusableCell(withReuseIdentifier: "tile", for: p) as! Tile
    let item = sections[p.section].1[p.item]
    let video = item.string("kind") == "video"
    cell.accessibilityLabel = (video ? "视频" : "照片") + item.string("taken")
    cell.image.contentMode = .center
    cell.image.image = UIImage(systemName: video ? "play.rectangle" : "photo")
    if !video {
      cell.task = Task { [thumbs, weak cell] in
        if let image = try? await thumbs.load(item), !Task.isCancelled {
          cell?.image.contentMode = .scaleAspectFill
          cell?.image.image = image
          cell?.accessibilityIdentifier = "loaded-photo"
        }
      }
    }
    if p.section == sections.count - 1, p.item == sections[p.section].1.count - 1, !cursor.isEmpty,
      loading == nil
    {
      load(cursor)
    }
    return cell
  }
  func collectionView(_ collectionView: UICollectionView, prefetchItemsAt paths: [IndexPath]) {
    for p in paths.prefix(4) {
      let item = sections[p.section].1[p.item]
      if item.string("kind") != "video" { Task { [thumbs] in _ = try? await thumbs.load(item) } }
    }
  }
  override func collectionView(_ collectionView: UICollectionView, didSelectItemAt p: IndexPath) {
    let page = PhotoDetail(hub)
    page.item = sections[p.section].1[p.item]
    push(page)
  }
}
final class Albums: List {
  var parentID = "", source = "", pick: ((JSON) -> Void)?, foldersOnly = false
  override func viewDidLoad() {
    super.viewDidLoad()
    if title == nil { title = "相册簿" }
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
      var rows = [(String, [Row])]()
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
      let folders = try await self.hub.cloud.api("album-folders").list()
      let albums = try await self.hub.cloud.api("albums").list()
      for owner in [true, false] {
        let items = (folders + albums).filter {
          $0.string("source").hasPrefix("cloud:") == owner && $0.string("parent") == self.parentID
            && (!self.foldersOnly || $0.string("kind") == "folder") && (owner || self.pick == nil)
        }.sorted { $0.int("position") < $1.int("position") }
        if items.isEmpty { continue }
        rows.append(
          (
            owner ? "云端" : "手机备份 · 只读",
            items.map { item in
              let folder = item.string("kind") == "folder"
              let menu =
                owner && self.pick == nil
                ? UIMenu(children: [
                  action("重命名", "pencil") { [weak self] in self?.edit(item, folder) },
                  action("移动", "folder") { [weak self] in self?.move(item, folder) },
                  action("删除", "trash") { [weak self] in self?.remove(item, folder) },
                ]) : nil
              return Row(item.string("title"), folder ? "folder" : "rectangle.stack", menu: menu) {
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
                  self.push(next)
                }
              }
            }
          ))
      }
      self.groups = rows
      self.empty(rows.isEmpty ? "暂无相册" : nil, "rectangle.stack")
    }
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
      self.save(item, folder, name, self.parentID)
    }
  }
  func save(_ item: JSON?, _ folder: Bool, _ name: String, _ parentID: String) {
    var body: JSON = ["title": name, "position": item?.int("position") ?? 0]
    if !parentID.isEmpty { body["parent"] = parentID }
    let path = (folder ? "album-folders" : "albums") + (item.map { "/" + $0.string("id") } ?? "")
    performCloud {
      try await self.hub.cloud.api(
        path, item == nil ? "POST" : "PATCH", body, revision: item?.int("revision"))
      self.refresh()
    }
  }
  func remove(_ item: JSON, _ folder: Bool) {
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
      let date = ISO8601DateFormatter().date(from: data.string("taken"))
      self.groups = [
        (date?.formatted(date: .abbreviated, time: .shortened) ?? "日期未知", rows),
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
  func membership() {
    let picker = Albums(hub)
    picker.pick = { [weak self] album in
      guard let self else { return }
      self.dismiss(animated: true)
      let id = album.string("id")
      let remove = (self.item["albums"] as? [String] ?? []).contains(id)
      self.ask((remove ? "移出" : "加入") + album.string("title") + "？") { _ in
        self.performCloud {
          try await self.hub.cloud.api(
            "albums/" + id + "/assets/" + self.item.string("id"), remove ? "DELETE" : "PUT",
            remove ? nil : ["position": 0], revision: album.int("revision"))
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
