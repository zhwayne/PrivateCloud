import Photos
import UIKit

final class Settings: List {
  override func refresh() {
    super.refresh()
    let a = hub.account
    groups = [
      ("当前连接", [Row(a.user, "person.crop.circle", a.base.absoluteString)]),
      (
        "服务",
        [
          Row("照片备份", "icloud.and.arrow.up") { [weak self] in
            if let self { self.push(BackupPanel(self.hub)) }
          },
          Row("传输任务", "arrow.up.arrow.down") { [weak self] in
            if let self { self.push(Jobs(self.hub)) }
          },
        ]
      ),
      (
        "",
        [
          Row("退出登录", "rectangle.portrait.and.arrow.right") { [weak self] in
            guard let self else { return }
            self.ask(
              "退出后重新登录会登记新设备，无法接续此来源，照片可能重复备份。云端历史与独立相册不受影响。继续？",
              destructive: true
            ) { _ in
              self.performCloud {
                try await self.hub.cloud.api("sessions/current", "DELETE")
                NotificationCenter.default.post(
                  name: .expired, object: a.device, userInfo: ["logout": true])
              }
            }
          }
        ]
      ),
    ]
    Task {
      do {
        let data = try await hub.cloud.api("status")
        groups[0].1 = [
          groups[0].1[0],
          Row(
            "服务器空间", "externaldrive",
            "可用 " + bytes(data.int("free")) + " / " + bytes(data.int("total"))),
        ]
      } catch {
        groups[0].1 = [
          groups[0].1[0], Row("无法连接", "wifi.exclamationmark", error.localizedDescription),
        ]
      }
    }
  }
}
final class BackupPanel: List {
  var refreshOptions = false
  var polling: Task<Void, Never>?
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    title = "照片备份"
    polling = Task { [self] in
      var lastStatus: BackupStatus?
      var lastPolicy: Policy?
      var lastAuth: PHAuthorizationStatus?
      var announced = ""
      while !Task.isCancelled {
        let s = await hub.backup.status
        let p = await hub.backup.policy
        let auth = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        // 不在手指按下时重建整张表，也不为相同的状态重复触发旁白焦点变化。
        if tableView.isTracking
          || (!refreshOptions && s == lastStatus && p == lastPolicy && auth == lastAuth)
        {
          try? await Task.sleep(for: .milliseconds(450))
          continue
        }
        refreshOptions = false
        lastStatus = s
        // 只在进入终态或需要处置时播报一次，进度更新不反复抢占旁白焦点。
        let terminal =
          s.message == "已备份" || s.message.hasPrefix("权限受限")
          || s.message.hasPrefix("已备份所选范围") || s.message.hasPrefix("有 ")
          || s.message.hasPrefix("备份未完成") || s.message.hasPrefix("本地与服务器序号不一致")
        if terminal, s.message != announced {
          announced = s.message
          announce(s.message)
        }
        lastPolicy = p
        lastAuth = auth
        var rows = [
          Row(
            s.message, "icloud.and.arrow.up",
            "本轮已处理 \(s.processed) / \(s.total) · 最近完成 " + (s.last?.formatted() ?? "暂无")
              + (s.seconds > 0 ? " · 用时 " + String(format: "%.1f 秒", s.seconds) : "")
          )
        ]
        rows.append(
          Row(
            s.active ? "暂停" : "开始或继续", s.active ? "pause" : "play",
            hint: s.active ? "暂停后已上传的部分会保留，可继续" : "重新扫描图库并继续未完成的上传"
          ) { [weak self] in
            guard let backup = self?.hub.backup else { return }
            Task {
              if s.active {
                await backup.pause()
                return
              }
              _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
              await backup.start()
            }
          })
        if let summary = BackupPanel.summary(s) {
          rows.append(
            Row("备份明细", "list.bullet.rectangle", summary) { [weak self] in
              if let self { self.push(BackupItems(self.hub)) }
            })
        }
        rows += s.failures.prefix(20).map { task in
          Row(task.name, "exclamationmark.triangle", task.message) { [weak self] in
            guard let self else { return }
            let items = BackupItems(self.hub)
            items.filter = .failed
            self.push(items)
          }
        }
        var groups = [("当前状态", rows)]
        if !s.warning.isEmpty {
          groups[0].1.append(Row("来源提示", "info.circle", s.warning))
        }
        if let action = blocker(s) {
          groups.append(("需要处置", [action]))
        }
        let options: [(String, String, WritableKeyPath<Policy, Bool>)] = [
          ("自动备份", "arrow.triangle.2.circlepath", \.automatic), ("仅 Wi-Fi", "wifi", \.wifi),
          ("包含视频", "video", \.videos),
          ("允许下载 iCloud 原件", "icloud.and.arrow.down", \.icloud),
        ]
        groups.append(
          (
            s.active ? "备份选项 · 暂停后可修改" : "备份选项",
            options.map { name, icon, key in
              Row(
                name, icon,
                key == \Policy.icloud && p.wifi ? "需先在系统照片下载原件" : "",
                toggle: p[keyPath: key], enabled: !s.active
              ) { [weak self] in
                guard let self else { return }
                self.performCloud {
                  defer { self.refreshOptions = true }
                  if key == \Policy.automatic && !p.automatic {
                    _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
                  }
                  try await self.hub.backup.toggle(key)
                }
              }
            }
          ))
        groups.append(
          (
            "系统决定后台运行时间",
            [
              Row(
                "图库访问权限", "hand.raised",
                auth == .notDetermined
                  ? "首次开始备份时请求授权" : auth == .authorized ? "已允许完全访问" : "在系统设置中管理"
              ) { [weak self] in
                guard auth != .notDetermined else { return }
                self?.ask("前往系统设置管理照片权限？") { _ in
                  UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
                }
              }
            ]
          ))
        self.groups = groups
        try? await Task.sleep(for: .seconds(1))
      }
    }
  }
  /// 数量摘要避免在状态行里堆叠全部项目。
  static func summary(_ s: BackupStatus) -> String? {
    guard s.total > 0 || s.failed > 0 else { return nil }
    return "共 \(s.total) 项 · 已完成 \(s.processed) · 失败 \(s.failed)"
  }
  private func blocker(_ s: BackupStatus) -> Row? {
    switch s.blocker {
    case .none:
      return nil
    case .pending:
      return Row(
        "处理未完成的上传", "exclamationmark.arrow.triangle.2.circlepath",
        "只清理本地待恢复清单与暂存件，云端历史不受影响"
      ) { [weak self] in
        guard let self else { return }
        self.ask("放弃未完成的上传？已提交的历史不会被删除。", destructive: true) { _ in
          self.performCloud { try await self.hub.backup.discardPending() }
        }
      }
    case .sequence(let local, let server):
      return Row(
        "重建备份序列", "arrow.triangle.2.circlepath", "本地 \(local) / 服务器 \(server) · 不删除云端资产或相册"
      ) { [weak self] in
        guard let self else { return }
        self.ask("本地与服务器序号不一致，已停止写入。建立新的备份序列会重新扫描，但不会删除云端历史。继续？") {
          _ in
          self.performCloud { try await self.hub.backup.resetChain() }
        }
      }
    }
  }
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    polling?.cancel()
  }
}
/// 逐项明细按状态筛选和分页，只在本页可见时轮询，避免后台持续刷新大列表。
final class BackupItems: List {
  var filter: BackupState?
  var offset = 0, total = 0
  let pageSize = 200
  var polling: Task<Void, Never>?
  private var snapshot = [BackupTask]()
  override func viewDidLoad() {
    super.viewDidLoad()
    title = filter?.rawValue ?? "备份明细"
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      image: UIImage(systemName: "line.3.horizontal.decrease.circle"), menu: nil)
    filters()
  }
  private func filters() {
    let all: [UIAction] = [filterAction(nil)] + BackupState.allCases.map { filterAction($0) }
    navigationItem.rightBarButtonItem?.menu = UIMenu(children: all)
  }
  private func filterAction(_ state: BackupState?) -> UIAction {
    let item = UIAction(title: state?.rawValue ?? "全部") { [weak self] _ in
      self?.filter = state
      self?.title = state?.rawValue ?? "备份明细"
      self?.refresh()
    }
    item.state = filter == state ? .on : .off
    return item
  }
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    polling = Task { [self] in
      while !Task.isCancelled {
        // 已翻过页时轮询只刷新第一页会截断列表并跳动滚动位置；此时交给下拉刷新。
        if !tableView.isTracking, snapshot.count <= pageSize { await load(append: false) }
        try? await Task.sleep(for: .seconds(1))
      }
    }
  }
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    polling?.cancel()
  }
  override func refresh() {
    super.refresh()
    Task { await load(append: false) }
  }
  @MainActor private func load(append: Bool) async {
    let start = append ? snapshot.count : 0
    let (count, rows) = await hub.backup.page(filter, start, pageSize)
    total = count
    if append {
      snapshot += rows
    } else {
      snapshot = rows
    }
    offset = snapshot.count
    var content = snapshot.map { task in
      Row(
        task.name, icon(task.state),
        task.state.rawValue + (task.message.isEmpty ? "" : " · " + task.message),
        hint: "查看详情与重试"
      ) { [weak self] in self?.show(task) }
    }
    if snapshot.count < total {
      content.append(
        Row("加载更多（\(snapshot.count) / \(total)）", "chevron.down") { [weak self] in
          guard let self else { return }
          Task { await self.load(append: true) }
        })
    }
    groups = [("", content)]
    empty(snapshot.isEmpty ? "暂无备份明细" : nil, "list.bullet.rectangle")
  }
  private func icon(_ state: BackupState) -> String {
    switch state {
    case .done: return "checkmark.circle"
    case .failed: return "exclamationmark.triangle"
    case .skipped: return "minus.circle"
    case .fetching: return "arrow.down.circle"
    case .uploading: return "arrow.up.circle"
    case .verifying: return "checkmark.shield"
    case .waiting: return "clock"
    }
  }
  private func show(_ task: BackupTask) {
    let action = UIAlertController(
      title: task.name, message: task.message, preferredStyle: .actionSheet)
    if task.state == .failed || task.state == .waiting || task.state == .skipped {
      action.addAction(
        UIAlertAction(title: "只重试这一项", style: .default) { [weak self] _ in
          self?.performCloud {
            guard let self else { return }
            await self.hub.backup.retry(task.id)
          }
        })
    }
    action.addAction(
      UIAlertAction(title: "复制本地标识", style: .default) { _ in
        UIPasteboard.general.string = task.id
      })
    action.addAction(UIAlertAction(title: "关闭", style: .cancel))
    present(action, animated: true)
  }
}
