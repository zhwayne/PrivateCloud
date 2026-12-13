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
            self.ask("退出后重新登录会登记新设备，无法接续此来源。继续？", destructive: true) { _ in
              self.performCloud {
                try await self.hub.cloud.api("sessions/current", "DELETE")
                NotificationCenter.default.post(name: .expired, object: a.device)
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
  var polling: Task<Void, Never>?
  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)
    title = "照片备份"
    polling = Task { [self] in
      while !Task.isCancelled {
        let s = await hub.backup.status
        let p = await hub.backup.policy
        var rows = [
          Row(
            s.message, "icloud",
            "本轮已处理 \(s.processed) / \(s.total) · 最近完成 " + (s.last?.formatted() ?? "暂无"))
        ]
        rows.append(
          Row(s.active ? "暂停" : "开始或继续", s.active ? "pause" : "play") { [weak self] in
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
        rows += s.failures.prefix(20).map { Row($0, "exclamationmark.triangle") }
        let options: [(String, WritableKeyPath<Policy, Bool>)] = [
          ("自动备份", \.automatic), ("仅 Wi-Fi", \.wifi), ("包含视频", \.videos),
          ("允许下载 iCloud 原件", \.icloud),
        ]
        groups = [
          ("当前状态", rows),
          (
            "备份选项",
            options.map { name, key in
              Row(
                name, p[keyPath: key] ? "checkmark.circle.fill" : "circle",
                key == \Policy.icloud && p.wifi ? "仅 Wi-Fi 时请先在系统照片中下载原件" : ""
              ) { [weak self] in
                guard let self else { return }
                self.performCloud {
                  var updated = p
                  updated[keyPath: key].toggle()
                  if updated.automatic {
                    _ = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
                  }
                  try await self.hub.backup.configure(updated)
                }
              }
            }
          ),
          (
            "系统决定后台运行时间",
            [
              Row("图库访问权限", "hand.raised", "在系统设置中管理") {
                UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
              }
            ]
          ),
        ]
        try? await Task.sleep(for: .seconds(1))
      }
    }
  }
  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    polling?.cancel()
  }
}
