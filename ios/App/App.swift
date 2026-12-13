import BackgroundTasks
import CryptoKit
import QuickLook
import UIKit

@main final class App: UIResponder, UIApplicationDelegate {
  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    Backup.register()
    return true
  }
}
@MainActor final class Hub {
  // BGProcessing 唤醒和前台恢复必须共享同一个令牌轮换器和备份写入者。
  static weak var active: Hub?
  static func shared(_ account: Account) throws -> Hub {
    if let active, active.account.device == account.device, active.account.base == account.base,
      active.account.user == account.user
    {
      return active
    }
    let hub = try Hub(account)
    active = hub
    return hub
  }
  let thumbnails: Thumbnails
  let cloud: Cloud, account: Account, queue: Transfers, backup: Backup
  private init(_ a: Account) throws {
    account = a
    cloud = Cloud(a)
    thumbnails = Thumbnails(cloud)
    let root = URL.applicationSupportDirectory.appendingPathComponent(
      SHA256.hash(data: try JSONEncoder().encode([a.base.absoluteString, a.user, a.device])).hex)
    queue = try Transfers(cloud, root)
    backup = try Backup(cloud, root)

  }
}
final class Scene: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?
  var hub: Hub?
  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let ws = scene as? UIWindowScene else { return }
    window = UIWindow(windowScene: ws)
    window?.tintColor = .systemIndigo
    NotificationCenter.default.addObserver(
      self, selector: #selector(expired), name: .expired, object: nil)
    do { try show(Account.load()) } catch { login(error.localizedDescription) }
    window?.makeKeyAndVisible()
  }
  func sceneDidBecomeActive(_ scene: UIScene) {
    if let hub { Task { await hub.backup.automatic() } }
  }
  private var backgroundID = UIBackgroundTaskIdentifier.invalid
  private func finishBackground() {
    if backgroundID != .invalid {
      UIApplication.shared.endBackgroundTask(backgroundID)
      backgroundID = .invalid
    }
  }
  func sceneDidEnterBackground(_ scene: UIScene) {
    guard let hub, backgroundID == .invalid else { return }
    backgroundID = UIApplication.shared.beginBackgroundTask(withName: "提交正在传输的资源") { [weak self] in
      self?.finishBackground()
    }
    let id = backgroundID
    Task {
      while backgroundID == id && id != .invalid {
        let busy = await hub.backup.status.active
        let transferring = await hub.queue.isRunning
        if !busy && !transferring {
          finishBackground()
          return
        }
        try? await Task.sleep(for: .seconds(1))
      }
    }
  }
  func sceneWillEnterForeground(_ scene: UIScene) { finishBackground() }
  func login(_ reason: String = "") {
    hub = nil
    let vc = Login()
    vc.message.text = reason
    vc.connected = { [weak self] a in try self?.show(a) }
    window?.rootViewController = vc
  }
  func show(_ a: Account?) throws {
    guard let a else {
      login()
      return
    }
    let h = try Hub.shared(a)
    hub = h
    Task { await h.queue.start() }
    let tabs = UITabBarController()
    tabs.viewControllers = [
      (Drive(h) as UIViewController, "文件", "folder"), (Gallery(h), "相册", "photo.stack"),
      (Settings(h), "设置", "gearshape"),
    ].map { vc, title, symbol in
      vc.title = title
      let nav = UINavigationController(rootViewController: vc)
      nav.navigationBar.prefersLargeTitles = true
      nav.tabBarItem = UITabBarItem(
        title: title, image: CloudIcon.image(symbol),
        selectedImage: CloudIcon.image(symbol, selected: true))
      return nav
    }
    window?.rootViewController = tabs
  }
  @objc func expired(_ notification: Notification) {
    guard let hub, hub.account.device == notification.object as? String else { return }
    Task {
      await hub.queue.stop()
      await hub.backup.pause()
      await hub.cloud.close()
      do {
        try Account.clear()
        login(notification.userInfo?["logout"] as? Bool == true ? "" : "登录已失效，请重新连接")
      } catch { login(error.localizedDescription) }
    }
  }
}
final class Login: UIViewController {
  let address = UITextField(), user = UITextField(), password = UITextField(), message = UILabel(),
    button = UIButton(configuration: .filled())
  var connected: ((Account) throws -> Void)?
  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .systemGroupedBackground
    let scroll = UIScrollView()
    scroll.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(scroll)
    let stack = UIStackView()
    stack.axis = .vertical
    stack.spacing = 14
    stack.translatesAutoresizingMaskIntoConstraints = false
    scroll.addSubview(stack)
    let guide = view.keyboardLayoutGuide
    NSLayoutConstraint.activate([
      scroll.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
      scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      scroll.bottomAnchor.constraint(equalTo: guide.topAnchor),
      stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor, constant: -56),
      stack.leadingAnchor.constraint(
        equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 28),
      stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 64),
      stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -32),
    ])
    let logo = UIImageView(image: UIImage(named: "CloudUpload"))
    logo.contentMode = .scaleAspectFit
    logo.heightAnchor.constraint(equalToConstant: 64).isActive = true
    let title = UILabel()
    let hint = UILabel()
    title.text = "PrivateCloud"
    title.font = .preferredFont(forTextStyle: .largeTitle)
    hint.text = "连接你的私人云服务器"
    hint.font = .preferredFont(forTextStyle: .body)
    hint.textColor = .secondaryLabel
    message.textColor = .systemRed
    message.font = .preferredFont(forTextStyle: .footnote)
    for label in [title, hint, message] {
      label.textAlignment = .center
      label.numberOfLines = 0
      label.adjustsFontForContentSizeCategory = true
    }
    [logo, title, hint].forEach(stack.addArrangedSubview)
    stack.setCustomSpacing(32, after: hint)
    for (field, name) in [(address, "服务器地址"), (user, "用户名"), (password, "密码")] {
      field.placeholder = name
      field.accessibilityLabel = name
      field.autocapitalizationType = .none
      field.autocorrectionType = .no
      field.backgroundColor = .secondarySystemGroupedBackground
      field.layer.cornerRadius = 12
      field.layer.cornerCurve = .continuous
      field.font = .preferredFont(forTextStyle: .body)
      field.adjustsFontForContentSizeCategory = true
      field.leftView = UIView(frame: CGRect(x: 0, y: 0, width: 16, height: 1))
      field.leftViewMode = .always
      field.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
      stack.addArrangedSubview(field)
    }
    for (field, name) in [(address, "https://服务器地址"), (user, "用户名"), (password, "密码")] {
      field.attributedPlaceholder = NSAttributedString(
        string: name, attributes: [.foregroundColor: UIColor.secondaryLabel])
    }
    for (field, next) in [(address, user), (user, password)] {
      field.returnKeyType = .next
      field.addAction(
        UIAction { [weak next] _ in next?.becomeFirstResponder() }, for: .editingDidEndOnExit)
    }
    password.returnKeyType = .go
    address.keyboardType = .URL
    address.text = UserDefaults.standard.string(forKey: "server")
    user.textContentType = .username
    password.isSecureTextEntry = true
    password.textContentType = .password
    button.configuration?.title = "连接并登录"
    button.configuration?.cornerStyle = .medium
    button.heightAnchor.constraint(greaterThanOrEqualToConstant: 52).isActive = true
    button.addTarget(self, action: #selector(connect), for: .touchUpInside)
    password.addTarget(self, action: #selector(connect), for: .editingDidEndOnExit)
    stack.addArrangedSubview(button)
    stack.addArrangedSubview(message)
  }
  @objc func connect() {
    guard button.isEnabled else { return }
    view.endEditing(true)
    button.isEnabled = false
    button.configuration?.showsActivityIndicator = true
    message.text = nil
    Task {
      defer {
        button.isEnabled = true
        button.configuration?.showsActivityIndicator = false
      }
      do {
        let a = try await Cloud.login(address.text ?? "", user.text ?? "", password.text ?? "")
        password.text = nil
        UserDefaults.standard.set(a.base.absoluteString, forKey: "server")
        try connected?(a)
      } catch {
        message.text = error.localizedDescription
        announce(error.localizedDescription)
      }
    }
  }
}
extension UIViewController {
  func report(_ text: String) {
    let a = UIAlertController(title: "PrivateCloud", message: text, preferredStyle: .alert)
    a.addAction(UIAlertAction(title: "好", style: .default))
    present(a, animated: true)
  }
  func performCloud(_ work: @escaping @MainActor () async throws -> Void) {
    Task {
      do { try await work() } catch is CancellationError {} catch {
        report(error.localizedDescription)
      }
    }
  }
  func ask(
    _ title: String, value: String? = nil, destructive: Bool = false,
    _ action: @escaping (String) -> Void
  ) {
    let a = UIAlertController(title: title, message: nil, preferredStyle: .alert)
    if let value { a.addTextField { $0.text = value } }
    a.addAction(UIAlertAction(title: "取消", style: .cancel))
    a.addAction(
      UIAlertAction(title: "确定", style: destructive ? .destructive : .default) { [weak a] _ in
        action(a?.textFields?.first?.text ?? "")
      })
    present(a, animated: true)
  }
  func push(_ vc: UIViewController) { navigationController?.pushViewController(vc, animated: true) }
  func empty(_ text: String?, _ icon: String = "tray") {
    guard #available(iOS 17, *) else {
      let background = text.map { EmptyBackground(text: $0, icon: icon) }
      (self as? UITableViewController)?.tableView.backgroundView = background
      (self as? UICollectionViewController)?.collectionView.backgroundView = background
      return
    }
    var c = UIContentUnavailableConfiguration.empty()
    c.text = text
    c.image = CloudIcon.image(icon)
    contentUnavailableConfiguration = text == nil ? nil : c
  }
}
final class EmptyBackground: UIView {
  init(text: String, icon: String) {
    super.init(frame: .zero)
    isUserInteractionEnabled = false
    let image = UIImageView(image: CloudIcon.image(icon))
    image.contentMode = .scaleAspectFit
    image.tintColor = .secondaryLabel
    image.isAccessibilityElement = false
    let label = UILabel()
    label.text = text
    label.textAlignment = .center
    label.numberOfLines = 0
    label.font = .preferredFont(forTextStyle: .title2)
    label.adjustsFontForContentSizeCategory = true
    let stack = UIStackView(arrangedSubviews: [image, label])
    stack.axis = .vertical
    stack.spacing = 12
    stack.translatesAutoresizingMaskIntoConstraints = false
    addSubview(stack)
    NSLayoutConstraint.activate([
      image.heightAnchor.constraint(equalToConstant: 44),
      stack.centerYAnchor.constraint(equalTo: centerYAnchor),
      stack.leadingAnchor.constraint(equalTo: layoutMarginsGuide.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: layoutMarginsGuide.trailingAnchor),
    ])
  }
  required init?(coder: NSCoder) { fatalError() }
}
/// 只在旁白开启时播报，避免正常使用时抢占焦点。
func announce(_ text: String) {
  guard UIAccessibility.isVoiceOverRunning, !text.isEmpty else { return }
  UIAccessibility.post(notification: .announcement, argument: text)
}
func bytes(_ n: Int) -> String {
  ByteCountFormatter.string(fromByteCount: Int64(n), countStyle: .file)
}
enum CloudIcon {
  private static let assets = [
    "trash": "trash", "folder": "folder", "folder.fill": "folder", "doc": "file",
    "photo.stack": "gallery", "rectangle.stack": "album", "gearshape": "settings",
    "person.crop.circle": "user-circle", "externaldrive": "hard-drive",
    "arrow.up.arrow.down": "transfer-v", "rectangle.portrait.and.arrow.right": "logout",
  ]
  static func image(_ symbol: String, selected: Bool = false) -> UIImage? {
    if symbol == "icloud.and.arrow.up" { return UIImage(named: "CloudUpload") }
    // 只有切换态图标才配有 Filled 变体，动作类图标（如删除）只有 Outline。
    // 缺失时回退到 Outline，避免选中语义把资源图标悄悄降级成系统符号。
    let filled = selected || symbol == "folder.fill"
    if let name = assets[symbol],
      let image = UIImage(named: name + (filled ? "Filled" : "Outline"))
        ?? UIImage(named: name + "Outline")
    {
      // 个别矢量图标的透明边界不同，统一到 24 点，避免列表内图标大小不一。
      let size = CGSize(width: 24, height: 24)
      guard image.size != size else { return image }
      return UIGraphicsImageRenderer(size: size).image { _ in
        image.draw(in: CGRect(origin: .zero, size: size))
      }.withRenderingMode(.alwaysTemplate)
    }
    return UIImage(systemName: symbol)
  }
}
struct Row {
  let name: String, icon: String, detail: String
  var menu: UIMenu?
  var toggle: Bool?
  var enabled: Bool
  var hint = ""
  let action: () -> Void
  init(
    _ name: String, _ icon: String, _ detail: String = "", menu: UIMenu? = nil, toggle: Bool? = nil,
    enabled: Bool = true, hint: String = "",
    action: @escaping () -> Void = {}
  ) {
    self.name = name
    self.icon = icon
    self.detail = detail
    self.menu = menu
    self.toggle = toggle
    self.enabled = enabled
    self.hint = hint
    self.action = action
  }
}
class List: UITableViewController {
  let hub: Hub
  var groups: [(String, [Row])] = [] { didSet { tableView.reloadData() } }
  init(_ hub: Hub) {
    self.hub = hub
    super.init(style: .insetGrouped)
  }
  required init?(coder: NSCoder) { fatalError() }
  override func viewDidLoad() {
    super.viewDidLoad()
    tableView.rowHeight = UITableView.automaticDimension
    tableView.estimatedRowHeight = 60
    refreshControl = UIRefreshControl()
    refreshControl?.addTarget(self, action: #selector(refresh), for: .valueChanged)
  }
  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    refresh()
  }
  @objc func refresh() { refreshControl?.endRefreshing() }
  override func numberOfSections(in tableView: UITableView) -> Int { groups.count }
  override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int {
    groups[section].1.count
  }
  override func tableView(_ tableView: UITableView, titleForHeaderInSection section: Int) -> String?
  { groups[section].0 }
  /// 分组标题在辅助字号下不随正文增高，按实际文本计算，避免压住首行内容。
  override func tableView(_ tableView: UITableView, heightForHeaderInSection section: Int)
    -> CGFloat
  {
    let title = groups[section].0
    guard tableView.traitCollection.preferredContentSizeCategory.isAccessibilityCategory,
      !title.isEmpty
    else { return UITableView.automaticDimension }
    let font = UIFont.preferredFont(forTextStyle: .footnote)
    let width = max(1, tableView.bounds.width - 40)
    let height = (title as NSString).boundingRect(
      with: CGSize(width: width, height: .greatestFiniteMagnitude),
      options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: font],
      context: nil
    ).height
    return ceil(height) + 24
  }
  override func tableView(_ tableView: UITableView, cellForRowAt p: IndexPath) -> UITableViewCell {
    let row = groups[p.section].1[p.row]
    let c =
      tableView.dequeueReusableCell(withIdentifier: "item")
      ?? UITableViewCell(style: .subtitle, reuseIdentifier: "item")
    var content = c.defaultContentConfiguration()
    content.text = row.name
    content.image = CloudIcon.image(row.icon)
    content.imageProperties.reservedLayoutSize = CGSize(width: 26, height: 26)
    content.imageProperties.tintColor = .systemIndigo
    content.directionalLayoutMargins.top = 12
    content.directionalLayoutMargins.bottom = 12
    let logout = row.icon == "rectangle.portrait.and.arrow.right"
    if logout {
      content.imageProperties.tintColor = .systemRed
      content.textProperties.color = .systemRed
    }
    content.secondaryText = row.detail.isEmpty ? nil : row.detail
    content.secondaryTextProperties.color = .secondaryLabel
    // 最大辅助字号下说明可能占多行，必须让单元格连同标题一起自适应。
    content.secondaryTextProperties.numberOfLines = 0
    content.textProperties.numberOfLines =
      traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? 0 : 2
    c.contentConfiguration = content
    c.accessibilityHint = row.hint.isEmpty ? nil : row.hint
    c.accessoryView = nil
    c.accessoryType =
      ["icloud.and.arrow.up", "arrow.up.arrow.down"].contains(row.icon) && self is Settings
      ? .disclosureIndicator : .none
    c.selectionStyle = row.toggle == nil ? .default : .none
    if let value = row.toggle {
      let control = UISwitch()
      control.accessibilityLabel = row.name
      control.isOn = value
      control.onTintColor = .systemIndigo
      control.isEnabled = row.enabled
      control.addAction(UIAction { _ in row.action() }, for: .valueChanged)
      c.accessoryView = control
    } else if let menu = row.menu {
      let b = UIButton(type: .system)
      b.frame = CGRect(x: 0, y: 0, width: 44, height: 44)
      b.setImage(UIImage(systemName: "ellipsis.circle"), for: .normal)
      b.accessibilityLabel = "更多操作"
      b.menu = menu
      b.showsMenuAsPrimaryAction = true
      c.accessoryView = b
    }
    return c
  }
  override func tableView(_ tableView: UITableView, didSelectRowAt p: IndexPath) {
    tableView.deselectRow(at: p, animated: true)
    let row = groups[p.section].1[p.row]
    if row.toggle == nil { row.action() }
  }
}
func action(
  _ text: String, _ icon: String, destructive: Bool = false, _ work: @escaping () -> Void
) -> UIAction {
  UIAction(title: text, image: CloudIcon.image(icon), attributes: destructive ? .destructive : []) {
    _ in work()
  }
}
final class Preview: QLPreviewController, QLPreviewControllerDataSource {
  var file: URL!
  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
  func previewController(_ controller: QLPreviewController, previewItemAt index: Int)
    -> QLPreviewItem
  { file as NSURL }
}
final class Jobs: List {
  var polling: Task<Void, Never>?
  var previewID: String?
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    title = "传输任务"
    polling = Task { [self] in
      var previous: [Job]?
      while !Task.isCancelled {
        let jobs = await hub.queue.jobs
        if previous == jobs || tableView.isTracking {
          try? await Task.sleep(for: .milliseconds(450))
          continue
        }
        previous = jobs
        empty(jobs.isEmpty ? "暂无传输任务" : nil)
        groups = [
          (
            "",
            jobs.reversed().map { job in
              Row(
                job.name, job.parent == nil ? "arrow.down.circle" : "arrow.up.circle",
                "\(job.state) · \(bytes(job.offset)) / \(bytes(job.size))"
              ) { [weak self] in self?.options(job) }
            }
          )
        ]
        if let job = jobs.first(where: { $0.id == previewID && $0.done }) {
          previewID = nil
          open(job)
        }
        try? await Task.sleep(for: .milliseconds(650))
      }
    }
  }
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    polling?.cancel()
  }
  func open(_ j: Job) {
    let p = Preview()
    p.file = j.url(hub.queue.root)
    p.dataSource = p
    present(p, animated: true)
  }
  func options(_ j: Job) {
    let a = UIAlertController(title: j.name, message: j.state, preferredStyle: .actionSheet)
    if j.done && j.path != nil {
      a.addAction(
        UIAlertAction(title: "系统分享", style: .default) { _ in
          self.present(
            UIActivityViewController(
              activityItems: [j.url(self.hub.queue.root)], applicationActivities: nil),
            animated: true)
        })
      a.addAction(UIAlertAction(title: "预览与分享", style: .default) { _ in self.open(j) })
      a.addAction(
        UIAlertAction(title: "存储到文件", style: .default) { _ in
          self.present(
            UIDocumentPickerViewController(
              forExporting: [j.url(self.hub.queue.root)], asCopy: true), animated: true)
        })
    }
    let pause = ["等待中", "传输中", "等待网络重试"].contains(j.state)
    for option in j.done ? ["移除"] : [pause ? "暂停" : "继续或重试", "取消传输"] {
      a.addAction(
        UIAlertAction(title: option, style: option == "取消传输" ? .destructive : .default) { _ in
          self.performCloud {
            let remove = ["移除", "取消传输"].contains(option)
            if remove, !j.done, let id = j.remote {
              try await self.hub.queue.change(j.id, "已暂停")
              do { try await self.hub.cloud.api("uploads/" + id, "DELETE") } catch let e as Problem
                where e.status == 410
              {
                // 已过期的服务端会话无需再次取消，可以移除本地副本。
              }
            }
            try await self.hub.queue.change(j.id, remove ? "移除" : pause ? "已暂停" : "等待中")
          }
        })
    }
    a.addAction(UIAlertAction(title: "关闭", style: .cancel))
    present(a, animated: true)
  }
}
extension UIViewController {
  func retrieve(_ hub: Hub, _ item: JSON, _ path: String) {
    performCloud {
      let jobs = Jobs(hub)
      jobs.previewID = try await hub.queue.fetch(item, path: path)
      self.push(jobs)
    }
  }
}
