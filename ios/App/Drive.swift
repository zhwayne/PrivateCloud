import UIKit
import UniformTypeIdentifiers

final class Drive: List, UISearchBarDelegate, UIDocumentPickerDelegate {
  var parentID = "", root = "", query = "", sort = "name", cursor = ""
  var trash = false
  var entries = [JSON]()
  var selected = Set<String>()
  var destination: ((String) -> Void)?
  var loading: Task<Void, Never>?
  override func viewDidLoad() {
    super.viewDidLoad()
    if destination != nil {
      navigationItem.rightBarButtonItem = UIBarButtonItem(
        title: "选择这里",
        primaryAction: UIAction { [weak self] _ in
          guard let self, !self.root.isEmpty else { return }
          self.destination?(self.parentID.isEmpty ? self.root : self.parentID)
        })
      return
    }
    if !trash {
      let search = UISearchController(searchResultsController: nil)
      search.obscuresBackgroundDuringPresentation = false
      search.searchBar.placeholder = "搜索所有文件"
      search.searchBar.delegate = self
      navigationItem.searchController = search
      definesPresentationContext = true
    }
    if trash {
      let restore = UIButton(
        configuration: .tinted(),
        primaryAction: UIAction(title: "恢复全部") { [weak self] _ in self?.manageTrash(false) })
      let purge = UIButton(
        configuration: .tinted(),
        primaryAction: UIAction(title: "清空回收站") { [weak self] _ in self?.manageTrash(true) })
      purge.tintColor = .systemRed
      let header = UIStackView(arrangedSubviews: [restore, purge])
      header.distribution = .fillEqually
      header.spacing = 12
      header.isLayoutMarginsRelativeArrangement = true
      header.directionalLayoutMargins = .init(top: 8, leading: 16, bottom: 8, trailing: 16)
      header.frame = CGRect(
        x: 0, y: 0, width: tableView.bounds.width,
        height: max(60, restore.intrinsicContentSize.height + 16))
      tableView.tableHeaderView = header
    }
    controls()
  }
  func controls() {
    var menu = [UIAction]()
    if !trash {
      menu = [
        action("新建文件夹", "folder.badge.plus") { [weak self] in self?.edit(nil) },
        action("上传文件", "arrow.up.doc") { [weak self] in
          let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.item], asCopy: true)
          picker.allowsMultipleSelection = true
          picker.delegate = self
          self?.present(picker, animated: true)
        },
        action("传输任务", "arrow.up.arrow.down") { [weak self] in
          if let self { self.push(Jobs(self.hub)) }
        }, action("回收站", "trash") { [weak self] in self?.child(nil) },
      ]
    }
    for (key, name) in [("name", "名称"), ("size", "大小"), ("created", "创建时间")] {
      let item = action("按" + name + "排序", "arrow.up") { [weak self] in
        self?.sort = key
        self?.refresh()
      }
      item.state = key == sort ? .on : .off
      menu.append(item)
    }
    navigationItem.rightBarButtonItems = [
      UIBarButtonItem(image: UIImage(systemName: "ellipsis.circle"), menu: UIMenu(children: menu)),
      UIBarButtonItem(title: "选择", primaryAction: UIAction { [weak self] _ in self?.select() }),
    ]
  }
  func select() {
    selected.removeAll()
    tableView.allowsMultipleSelectionDuringEditing = true
    tableView.tableHeaderView?.isUserInteractionEnabled = false
    tableView.tableHeaderView?.alpha = 0.45
    setEditing(true, animated: true)
    navigationItem.rightBarButtonItems = [
      UIBarButtonItem(title: "取消", primaryAction: UIAction { [weak self] _ in self?.finish() }),
      UIBarButtonItem(title: "操作", menu: UIMenu(children: operations(nil))),
    ]
  }
  func finish() {
    selected.removeAll()
    tableView.tableHeaderView?.isUserInteractionEnabled = true
    tableView.tableHeaderView?.alpha = 1
    setEditing(false, animated: true)
    controls()
  }
  // 编辑时只有和 entries 一一对应的数据行可选，分页和清除搜索始终在末尾。
  override func tableView(_ tableView: UITableView, willSelectRowAt p: IndexPath) -> IndexPath? {
    isEditing && !entries.indices.contains(p.row) ? nil : p
  }
  override func tableView(_ tableView: UITableView, didDeselectRowAt p: IndexPath) {
    if isEditing, p.row < entries.count { selected.remove(entries[p.row].string("id")) }
  }
  override func tableView(_ tableView: UITableView, didSelectRowAt p: IndexPath) {
    if isEditing {
      if p.row < entries.count { selected.insert(entries[p.row].string("id")) }
      return
    }
    super.tableView(tableView, didSelectRowAt: p)
  }
  func searchBarSearchButtonClicked(_ searchBar: UISearchBar) {
    query = searchBar.text ?? ""
    navigationItem.searchController?.isActive = false
    refresh()
  }
  func searchBarCancelButtonClicked(_ searchBar: UISearchBar) {
    query = ""
    refresh()
  }
  override func refresh() {
    super.refresh()
    if isEditing { finish() }
    cursor = ""
    loadPage()
  }
  func loadPage() {
    loading?.cancel()
    let token = cursor
    var c = URLComponents()
    c.queryItems = [
      "parent_id": parentID, "q": query, "sort": sort, "cursor": token, "limit": "100",
    ].map { URLQueryItem(name: $0.key, value: $0.value) }
    let path =
      (trash ? "trash" : "nodes") + "?"
      + (c.percentEncodedQuery ?? "").replacingOccurrences(of: "+", with: "%2B")
    loading = Task { [self] in
      do {
        let result = try await hub.cloud.api(path)
        try Task.checkCancellation()
        root = try result.required("root_id")
        cursor = result.string("next_cursor")
        if token.isEmpty { entries = [] }
        entries += result.list().filter { destination == nil || $0.string("kind") == "folder" }
        var rows = entries.map { item in
          let folder = item.string("kind") == "folder"
          return Row(
            item.string("name"), folder ? "folder.fill" : "doc",
            folder ? "文件夹" : bytes(item.int("size")),
            menu: destination == nil ? UIMenu(children: operations(item)) : nil
          ) { [weak self] in
            guard let self else { return }
            if self.trash {
              self.batch("restore", [item])
            } else if folder {
              self.child(item)
            } else {
              self.retrieve(self.hub, item, "nodes/" + item.string("id") + "/content")
            }
          }
        }
        if !cursor.isEmpty {
          rows.append(Row("加载更多", "chevron.down") { [weak self] in self?.loadPage() })
        }
        if !query.isEmpty {
          rows.append(
            Row("清除搜索 · " + query, "xmark.circle") { [weak self] in
              self?.query = ""
              self?.navigationItem.searchController?.searchBar.text = nil
              self?.refresh()
            })
        }
        groups = [("", rows)]
        empty(rows.isEmpty ? (trash ? "回收站为空" : "文件夹为空") : nil, "folder")
        if destination == nil { if isEditing { finish() } else { controls() } }
      } catch { if !Task.isCancelled { report(error.localizedDescription) } }
    }
  }
  func child(_ item: JSON?) {
    let page = Drive(hub)
    page.parentID = item?.string("id") ?? ""
    page.trash = item == nil
    page.title = item?.string("name") ?? "回收站"
    page.destination = destination
    push(page)
  }
  func edit(_ item: JSON?) {
    ask(item == nil ? "新建文件夹" : "重命名", value: item?.string("name") ?? "") { name in
      self.mutate {
        if let item {
          try await self.hub.cloud.api(
            "nodes/" + item.string("id"), "PATCH", ["name": name], revision: item.int("revision"))
        } else {
          try await self.hub.cloud.api(
            "nodes", "POST",
            ["name": name, "parent_id": self.parentID.isEmpty ? self.root : self.parentID])
        }
        self.refresh()
      }
    }
  }
  /// 版本冲突时先刷新列表再提示，避免用户在过期数据上重复操作。
  func mutate(_ work: @escaping @MainActor () async throws -> Void) {
    Task {
      do { try await work() } catch is CancellationError {
      } catch let e as Problem where [409, 412].contains(e.status) {
        self.refresh()
        self.report("\(e.localizedDescription)。列表已刷新，请重试")
      } catch { self.report(error.localizedDescription) }
    }
  }
  func operations(_ item: JSON?) -> [UIAction] {
    var actions = [UIAction]()
    if let item, !trash {
      if item.string("kind") == "file" {
        actions.append(
          action("加入云端相册时间轴", "photo.badge.plus") { [weak self] in self?.importAsset(item) })
      }
      actions.append(action("重命名", "pencil") { [weak self] in self?.edit(item) })
    }
    if trash, let item {
      let purge = action("永久删除", "trash.slash") { [weak self] in self?.confirmDeletion(item) }
      purge.attributes = .destructive
      actions.append(purge)
    }
    let ops =
      trash
      ? [("restore", "恢复", "arrow.uturn.backward")]
      : [("move", "移动", "folder"), ("copy", "复制", "doc.on.doc"), ("trash", "移到回收站", "trash")]
    for (op, label, icon) in ops {
      actions.append(
        action(label, icon) { [weak self] in
          guard let self else { return }
          let items =
            item.map { [$0] } ?? self.entries.filter { self.selected.contains($0.string("id")) }
          guard (1...100).contains(items.count) else {
            self.report("请选择 1 到 100 项")
            return
          }
          if op == "restore" {
            self.batch(op, items)
          } else if op == "trash" {
            self.ask("将 \(items.count) 项移到回收站？", destructive: true) { _ in self.batch(op, items) }
          } else {
            let target = Drive(self.hub)
            target.title = label + "到"
            target.destination = { [weak self] id in
              self?.dismiss(animated: true)
              self?.batch(op, items, id)
            }
            self.present(UINavigationController(rootViewController: target), animated: true)
          }
        })
    }
    return actions
  }
  private func importAsset(_ item: JSON) {
    mutate {
      let key = UUID().uuidString
      for _ in 0..<50 {
        let result = try await self.hub.cloud.api(
          "nodes/" + item.string("id") + "/import", "POST", [:], revision: item.int("revision"),
          key: key)
        if result["pending"] as? Bool != true {
          self.report("已加入相册时间轴")
          return
        }
        try await Task.sleep(for: .seconds(1))
      }
      throw Problem("预览仍在生成，请稍后再试")
    }
  }
  private func manageTrash(_ purge: Bool) {
    performCloud { [self] in
      let scope = try await hub.cloud.api(purge ? "trash/purge-scope" : "trash/summary")
      let count = scope.int(purge ? "count" : "nodes")
      guard count > 0 else {
        refresh()
        return
      }
      let token = purge ? try scope.required("confirmation") : ""
      let detail = "共 " + String(count) + " 项，" + bytes(scope.int("bytes"))
      let title = purge ? "永久删除文件回收站全部内容？" + detail + "，无法撤销。" : "恢复文件回收站全部内容？" + detail
      ask(title, destructive: purge) { [weak self] _ in
        guard let self else { return }
        self.mutate {
          if purge {
            _ = try await self.hub.cloud.send(
              "trash", "DELETE", headers: ["Confirm-Deletion": token])
          } else {
            let result = try await self.hub.cloud.api("trash/restore-all", "POST", [:])
            if let failed = result["failed"] as? [JSON], !failed.isEmpty {
              self.report(String(failed.count) + " 项存在冲突，已保留在回收站")
            }
          }
          self.refresh()
        }
      }
    }
  }
  private func confirmDeletion(_ item: JSON) {
    performCloud {
      let path = "trash/" + item.string("id")
      let revision = item.int("revision")
      let scope = try await self.hub.cloud.api(path + "/scope", revision: revision)
      let confirmation = try scope.required("confirmation")
      self.ask(
        "永久删除「" + item.string("name") + "」及其内容，共 " + String(scope.int("count")) + " 项？此操作无法撤销。",
        destructive: true
      ) { _ in
        self.mutate {
          _ = try await self.hub.cloud.send(
            path, "DELETE",
            headers: ["If-Match": String(revision), "Confirm-Deletion": confirmation])
          self.refresh()
        }
      }
    }
  }
  func batch(_ op: String, _ items: [JSON], _ target: String? = nil) {
    let list = items.map { item -> JSON in
      var data: JSON = ["action": op, "node": item.string("id"), "revision": item.int("revision")]
      if let target { data["destination"] = ["parent_id": target, "name": item.string("name")] }
      return data
    }
    mutate { [self] in
      let result = try await self.hub.cloud.api("node-actions", "POST", ["items": list])
      let failed = result.list().filter { $0.int("status") != 200 }
      self.refresh()
      if !failed.isEmpty {
        let conflict = failed.contains { [409, 412].contains($0.int("status")) }
        self.report(
          "\(failed.count) 项未完成" + (conflict ? "，部分内容已更改，列表已刷新" : "，请检查重名或版本变化"))
      }
    }
  }
  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL])
  {
    let id = parentID.isEmpty ? root : parentID
    performCloud {
      for url in urls { try await self.hub.queue.add(url, parent: id) }
      self.push(Jobs(self.hub))
    }
  }
}
