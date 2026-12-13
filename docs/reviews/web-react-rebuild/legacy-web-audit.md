# 旧版 Vue Web 客户端审计（React + Semi 重构输入）

审计对象：`web/src`（66 个文件、9780 行）、`web/tests`（17 个 Playwright 场景）、`web/package.json`，与服务端相关契约实现。只读源码，未修改代码、未启动服务；运行结论引自 `docs/quality-review/README.md`、`docs/reviews/photo-workflows.md`、`docs/reviews/albums.md` 及现有测试。行号对应当前工作区；标「未验证」表示本轮没有运行或没有真实设备/浏览器证据。现状不是 Demo：页面都接真实 API，但存在未接线的半成品与能力缺口（见 §6）。

## 1. 路由与页面清单

| 路由 | 页面职责 | 主要 API | Demo/占位 |
|---|---|---|---|
| `/login` | 首次设置管理员、登录、错误提示 | `GET /setup`、`POST /setup`、`POST /sessions` | 否；设置失败重试路径有缺陷（§6） |
| `/files/:id?` | 网盘浏览、搜索、排序、分类、上传、批量操作、预览 | `GET /nodes`、`/nodes/{id}`、`POST /nodes`、`PATCH/DELETE /nodes/{id}`、`/nodes/{id}/copies`、`/node-actions`、`/uploads`、`/nodes/{id}/import`、`/nodes/{id}/preview|content`、`/node-export` | 否；无目录树/详情/下载任务 |
| `/recent` | 最近访问（本机 localStorage，20 条） | 无（`prefs.touch`） | 本地功能，非服务端能力 |
| `/photos` | 时间轴、照片回收站、收藏/隐藏/归档/重复/未入册视图、组合筛选、批量整理 | `GET /assets`、`/assets/{id}`、`/assets/{id}/preview`、`/asset-resources/{id}/preview|content`、`/photo-actions`、`GET/POST /photo-selection`、`/photo-selection/export`、`/photo-usage` | 否；无总数、无排序、无相册成员排序入口 |
| `/albums` | 云端相册/文件夹的浏览、创建、移动、重命名、复制、删除、封面 | `/albums`、`/album-folders`、`/albums/{id}/copies`、`/albums/{id}/cover` | 否；文件夹位置不入 URL（§6） |
| `/transfers` | 上传队列、进度、暂停/继续/取消/重试、冲突改名、恢复会话 | `GET/POST /uploads`、`PATCH /uploads/{id}`、`/complete`、`/retarget`、`DELETE /uploads/{id}`、`POST /asset-uploads` | 否；仅上传，无下载任务中心 |
| `/trash` | 文件回收站：汇总、逐项/全部恢复、范围预检、批量/整站永久删除 | `GET /trash`、`/trash/summary`、`/trash/restore-all`、`/trash/scope`、`/trash/purge`、`DELETE /trash` | 否 |
| `/status` | 容量、低空间、对账异常、备份校验（管理员）、设备批次、已授权设备撤销 | `GET /status`、`GET/DELETE /device-sessions` | 否；加载中误显空态 |
| `/users` | 管理员创建/重置/启停普通用户 | `GET/POST /admin/users`、`PATCH /admin/users/{id}` | 否 |
| `/account` | 本人角色、修改密码 | `PUT /account/password` | 否 |
| `/`、`*` | 重定向 `/files` | — | — |

`docs/web-design.md:7-13` 规划的 `/search` 与 `/assets/:id` 不存在：搜索拆成页内搜索与 Cmd+K 命令面板，资产详情用 `/photos?open=` 打开。无 404 页，所有未知路径静默落到网盘（`web/src/router/index.ts:22-35`）。

## 2. 业务能力清单（可直接作为重构验收清单）

### 网盘

- **目录浏览/面包屑**：`GET /nodes` 游标分页 + 逐级 `GET /nodes/{id}` 祖先链（`web/src/api/drive.ts:49-58`）；面包屑请求失败静默为空，无侧栏目录树。验收：根、五层、刷新、直接深链、无效 ID。
- **列表/网格/排序/分类**：两视图共用一个虚拟滚动容器（`web/src/components/drive/FileBrowser.vue:96-120`）；排序 `name/newest/created/size`，分类 6 类，搜索跨整棵树且忽略当前目录（`server-go/drive.go:157-162`）；无升降序切换、无类型列、无服务端“最近/收藏”（`web/src/views/FilesView.vue:477-499`）。验收：每种排序首尾、分类与搜索组合、空结果。
- **选择与批量**：客户端 `Set`，支持单击/Cmd/Shift/框选/全选按钮；Shift 与框选只覆盖已加载项，全选逐页拉全（`web/src/views/FilesView.vue:125-155,221-240`，`FileBrowser.vue:138-159`）；无服务端范围选择/反选/排除。验收：>500 项目录全选耗时、取消、翻页后 Shift。
- **上传**：拖入/选择、4 MiB 分块、逐块与整件 SHA-256、断点续传、409 冲突改名、暂停/继续/取消、刷新后恢复会话（`web/src/stores/transfers.ts:38,79-232`，`FileBrowser.vue:257-272`）；仅文件，无文件夹上传、无并发/限速设置、429 无自动退避（`web/src/api/transfers.ts:40-53`）。验收：断网、刷新、改内容重选、冲突改名、满盘 507。
- **下载**：单文件 `<a download>`；多文件 `node-export`（≤10000，受 URL 长度限制）；无下载队列、进度、续传、失败重试（`FilesView.vue:310-330`，`FileBrowser.vue:426-439`）。验收：1 个、100 个、10001 个、文件夹混选、断网。
- **文件操作**：新建、重命名、移动/复制（文件夹选择器 + 拖到文件夹行）、删除到回收站、撤销删除、失败项保留选择；无拖到面包屑/侧栏、无 Alt 复制、无剪贴板粘贴、无文件详情/版本（`FilesView.vue:252-358,387-475,736-772`）。
- **从网盘导入时间轴**：单文件、`If-Match`+幂等键、202 轮询 90 次、仅图片/视频扩展名；无批量导入（`FilesView.vue:360-379`，`api/drive.ts:195-201`）。

### 照片

- **时间轴与无限加载**：200/页游标、虚拟化、日/月/年分组、6 档缩略图密度、日期跳转（`seek`）与“回到最新”（`web/src/views/PhotosView.vue:179-352,832-836`）；无总数、无排序方向、无“未知时间”快捷入口。
- **筛选/搜索**：文件名或说明、kind、subtype、extension、source、near、min bytes/pixels、from/until、favorite、hidden、archived、duplicates、unfiled、album（`web/src/api/photos.ts:12-58`）；无地名、无保存条件相册。
- **预览与详情**：灯箱左右切换（已加载窗口）、收藏、说明编辑、原件与各版本下载、Live 视频、方向键/Esc、单击 1.5× 缩放、UTC 拍摄时间编辑（`web/src/components/photos/PhotoViewer.vue:120-215,343-448`）；无相邻图片预取、无拖动/捏合/滑动、无焦点陷阱。
- **声明式选择**：`{all,plus,minus,inverted}` + 服务端 `count/snapshot`（`web/src/selection.ts:1-171`，`api/photos.ts:135-166`）；覆盖全选、反选、组三态、框选、按住划过、跨页/未加载区域。
- **批量整理**：加入相册、新建并加入、移出相册、设为封面、收藏/取消收藏、归档/取消、隐藏/取消、回收/恢复/永久删除、打包下载；顺序 `order` 有 API 无 UI（`web/src/api/photos.ts:112-115`，全仓库无调用）。
- **拍摄时间**：单张与批量统一设置/恢复，按 UTC 提交、按本地显示（`PhotosView.vue:652-664`，`PhotoViewer.vue:388-401`）。
- **存储分析**：按来源×类型统计资产数与逻辑字节，点击跳到筛选（`PhotosView.vue:126-143,1356-1386`）。
- **缺口**：Web 只能上传单资源 photo/video，不能创建 Live/RAW（`transfers.ts:104-123`，`api/transfers.ts:29-38`）；隐藏项在相册内不显示且服务端禁止 `album+hidden` 组合，归档项默认可见但网格无归档标记（`PhotosView.vue:1051-1077`，`server-go/photos.go:50-62`）；无重复组并排比较。

### 相册

- **列表/嵌套/搜索**：`listAlbums`+`listAlbumFolders` 客户端合并、按 parent 过滤、跨层标题搜索（`web/src/views/AlbumsView.vue:42-67`）；文件夹层级只存在组件状态，刷新/后退丢失；无拖拽、无多选、无排序。
- **创建/重命名/移动/删除/复制/封面**：云端集合可写，来源集合只读仅可复制（`AlbumsView.vue:71-154`）；移动目标是平铺 `<select>`；非空文件夹客户端先提示、服务端 409 兜底（`AlbumsView.vue:195-216`）。
- **成员管理**：加入（可新建并加入）、移出、设为封面、恢复自动封面（菜单）；成员顺序与批量改序无入口（`grep '"order"' web/src` 仅类型定义，`api/photos.ts:112-115`）。
- **相册详情**：复用时间轴 `album=` scope，显示视频数/逻辑字节（`PhotosView.vue:909-912`）；无成员数、无封面管理面板、无说明。
- **来源与云端的分离**：来源相册标“设备只读”，可复制到云端根；来源与云端集合混排，无独立来源树入口（`AlbumsView.vue:120-154,330-346`）。

### 回收站

- **文件回收站**：汇总、逐项/批量/全部恢复、恢复失败名单、scope 预检后 `Confirm-Deletion` 永久删除、清空确认（`web/src/views/TrashView.vue:37-174,345-361`）；无排序、无“恢复到…/另存副本”。
- **照片回收站**：独立 scope，服务端数量与逻辑字节，预览可用原件不可下载，恢复全部与清空独立于勾选（`PhotosView.vue:382-386,1079-1090,1257-1265`）。
- **语义**：照片删除从所有相册隐藏并保留成员/顺序，恢复后仍可见；文件删除仅入回收站；入口分开（`web/src/components/layout/Sidebar.vue:74-76,89`）。
- **缺口**：无统一“最近删除”；>500 项永久删除提示“改用清空回收站”，会扩大到整站（`TrashView.vue:129-134`）。

### 传输

- **上传队列**：跨页、3 并发、分块校验、暂停/继续/取消/重试/改名/清除完成、刷新恢复、重选文件校验整件摘要（`web/src/stores/transfers.ts:137-232`；`web/tests/drive.spec.ts:49-79`）。
- **展示**：传输页全列表 + 右下浮窗（全部完成后 3.5 秒隐藏），阶段/百分比/速度/错误文案（`web/src/views/TransfersView.vue`，`components/layout/TransferDock.vue`）；无 ETA、批量暂停、失败分类。
- **限制**：传输页“添加文件”固定到根目录；无下载任务；重选后整件重算 SHA-256 且无进度（`TransfersView.vue:33-60`，`transfers.ts:146-157`）。

### 搜索

- 命令面板 Cmd/Ctrl+K：文件 8 条 + 照片 8 条、上下/Enter、点击跳转或打开查看器（`web/src/components/layout/GlobalSearch.vue:36-107`）。
- 页内搜索：文件跨整树、照片匹配说明/文件名、相册标题；250ms 左右 debounce；搜索变化清空选择（`FilesView.vue:83-89`，`PhotosView.vue:180-197`）。
- 缺口：无独立结果页/筛选/排序/分页/历史；照片结果标题只能取 caption 或 ID 前 8 位（`GlobalSearch.vue:71-78`）；查询失败被渲染成“没有找到”（`GlobalSearch.vue:80-85,135-137`）。

### 账户与用户管理

- 登录、首次设置管理员、退出、本人改密；管理员创建/重置/启停用户；设备会话撤销（`LoginView.vue`、`UsersView.vue`、`AccountView.vue`、`StatusView.vue:175-201`）。
- 规则：密码至少 12 码点且两次一致、无注册、管理员不可在列表内重置、停用/重置/改密撤销会话（`UsersView.vue:48-61`，`server-go/accounts.go:92-109`）。
- 缺口：登录成功固定回 `/files`，不返回原页（`LoginView.vue:37`，与 `docs/web-design.md:9` 不符）；无最近登录/审计；设备撤销无确认。

### 服务状态与备份

- 容量/低空间/启动对账异常/备份校验（仅管理员）/设备批次（授权、未读、失败）/已授权设备（`web/src/views/StatusView.vue:73-201`）。
- 缺口：备份只有只读记录，无触发/校验/恢复入口；设备批次只显示 device 前 8 位；无媒体任务、限流、证书与健康历史；备份管理与服务端运维能力未产品化。

## 3. 交互实现清单

- **声明式选择**：模型只存描述，`has/count/include/exclude/toggle/range/addTerm/days/invert/serialize` 全在 `selection.ts`；`local()` 只对纯单 ID 条件本地计数，其余必须回源（`selection.ts:150-158`）。边界：`maxTerms=1500` 是没有调用方的常量，服务端上限 2000（`server-go/photo_selection.go:38`），框选可生成上千单 ID 条件且无超限提示。
- **Shift/Command**：照片保存 `anchor: Asset`，按 `order_key` 生成区间（`PhotosView.vue:427-494`），可跨页/未加载；文件保存 `anchor: id`，按已加载数组下标切片（`FileBrowser.vue:138-159`），跨页无效。文件组件复用时不清理 anchor，但目录切换后 `indexOf` 失败会退化为单选。
- **框选**：`useMarquee` 用滚动容器内容坐标、近边自动滚动（`web/src/composables/useMarquee.ts:23-99`）；照片对全部已加载布局做几何命中（`PhotosView.vue:545-592`），文件对 props.items 做命中（`FileBrowser.vue:179-209`）。每帧以命中集合**替换**选择，不支持叠加；文件列表没有 `pointerType !== "touch"` 守卫（对比 `PhotosView.vue:568-569`），触屏从空白处滑动可能被当作框选并 `preventDefault`（未验证真机）。
- **全选/反选/排除**：照片 Cmd+A 直接 `whole()` 由服务端解析（`PhotosView.vue:852-871`），反选 `invert()`（`selection.ts:131-137`），全选后单击某张形成 `minus`（十万项用例断言 99999，`web/tests/selection.spec.ts:297-313`）；文件/文件回收站“全选”逐页 `fetchNextPage` 拉全（`FilesView.vue:221-240`，`TrashView.vue:197-214`），无服务端范围、无排除、无进度与取消。
- **快捷键**：窗口级监听，`meta=cmd/ctrl`，输入框默认不拦截（`web/src/composables/useShortcuts.ts:14-51`）。现有：文件 Cmd+A/Esc/Delete/Backspace/F2/Enter/↑↓（`FilesView.vue:502-520`），照片 Cmd+A/Esc/Delete（`PhotosView.vue:852-871`），回收站 Cmd+A/Esc/Delete（`TrashView.vue:236-244`），文件预览 ←→（`FilePreviewDialog.vue:142-151`），照片查看器 ←→/Esc（`PhotoViewer.vue:184-202`），全局 Cmd+K（`AppShell.vue:31-38`）。缺口：无 Shift+方向、Home/End、空格预览、`/` 聚焦搜索。
- **对话框期间快捷键**：`useShortcuts.ts:32-34` 用 `[data-reka-dialog-content]` 判断，但 reka DialogContent 只输出 `id="reka-dialog-content-*"`/`role="dialog"`/`data-state`（`web/node_modules/reka-ui/dist/Dialog/DialogContentImpl.js:90-104`），选择器永不命中；只有 `role=alertdialog` 生效。结果：普通对话框打开时页面快捷键仍可能触发，例如文件预览打开时按 Delete 会把选中文件移入回收站（代码路径确认，未浏览器复测）。
- **右键菜单**：右键先改选择再出菜单（`FileBrowser.vue:166-176`）；文件菜单有打开/下载/重命名/加入时间轴/复制/移动/删除（`FilesView.vue:387-475`），照片仅“查看详情与下载/移到云端回收站”两项（`PhotosView.vue:1130-1140`），与工具栏、选择条、查看器底部的同类动作重复且不一致。
- **拖拽上传/移动**：外部文件拖到列表空白处上传到当前目录（`FileBrowser.vue:257-272`）；内部行拖到文件夹行执行移动（`:227-255`），无 Alt 复制、无面包屑/侧栏/相册目标、无跨标签页；照片页无拖拽。
- **预览**：文件按扩展名分流图片/视频/音频/PDF/文本/不支持；图片与视频走异步预览，文本只读前 256 KiB 且**静默截断**，视频预览不提示派生片段（`FilePreviewDialog.vue:34-118`）；PDF 渲染前 40 页并提示截断（`PdfViewer.vue:14,37-50`）；照片查看器不复用 reka Dialog，无焦点陷阱，Esc 在说明输入框内也关闭并丢弃编辑（`PhotoViewer.vue:197-200`）。查看器打开不写 history，浏览器后退直接离开页面。
- **虚拟化**：照片自行计算行布局再交给 `@tanstack/vue-virtual`（`PhotosView.vue:315-345`），文件用 lanes 网格（`FileBrowser.vue:96-120`），绝对定位 + transform；固定行高，无动态测量、无滚动锚定、无 sticky 分组标题。
- **无限滚动**：照片最后可见行进入倒数 6 行取下一页（`PhotosView.vue:347-352`），文件/回收站倒数 24 项（`FileBrowser.vue:116-120`）；无“加载更多”按钮，下一页失败无重试入口。
- **路由/滚动/选择恢复**：筛选、q、album、trash、category、focus、open 在 URL；密度/视图/排序/主题在 `pc:prefs`；分组粒度、搜索框草稿、滚动位置不持久。文件列表按 `folder|category|q|sort` 记忆滚动（`FilesView.vue:157-193`），照片时间轴不恢复。切换 scope 会清空选择/锚点/查看器/seek（`PhotosView.vue:873-879`），文件在目录/搜索/分类变化时清空选择（`FilesView.vue:152-155`）。在搜索结果中打开文件夹不会清空搜索词，路径已变但仍显示整树搜索结果（`FilesView.vue:206-218,557-572`）；登录后不恢复原路由。
- **冲突与失败**：文件批量按项返回，失败项重新选中并有文案（`FilesView.vue:279-308`）；照片提交 412 只弹通用错误，不自动重新统计（对比 `docs/web-design.md:17`），选择保留需用户手动重试（`PhotosView.vue:711-730`）；上传只有“偏移已等于总大小且 409”才进入“重名冲突”，其他 409 显示失败（`transfers.ts:216-228`）。

## 4. 自研基础组件（行数 / Semi 对应 / 建议）

| 组件 | 行数 | 职责与现状 | Semi Design 对应 | 建议 |
|---|---:|---|---|---|
| `ui/Button.vue` | 79 | 5 变体、3 尺寸、图标/loading | `Button` | 替换，保留业务变体映射 |
| `ui/Input.vue` | 78 | 前后缀、clearable、search/password | `Input` | 替换；补 autocomplete/name 等原生能力 |
| `ui/Checkbox.vue` | 40 | reka 三态 | `Checkbox` | 替换 |
| `ui/Badge.vue` | 31 | 5 色调标签 | `Tag`/`Badge` | 替换 |
| `ui/Dialog.vue` | 81 | 标题/描述/尺寸/滚动/关闭 | `Modal` | 替换 |
| `ui/ConfirmDialog.vue` | 77 | alertdialog 危险确认 | `Modal`（confirm）/`Popconfirm` | 替换 |
| `ui/PromptDialog.vue` | 83 | 单输入弹窗（`error` prop 未接线） | `Modal`+`Form` | 废弃封装，用 Modal+Form |
| `ui/Menu.vue` | 48 | Dropdown 包装 | `Dropdown` | 替换 |
| `ui/ContextMenu.vue` | 46 | 右键菜单包装 | `Dropdown`（trigger=contextMenu） | 替换 |
| `ui/MenuItems.vue` | 75 | 菜单渲染，支持子菜单/勾选点 | `Dropdown.Item/SubMenu` | 废弃自研渲染 |
| `ui/Tooltip.vue` | 37 | 每个实例自带 Provider | `Tooltip` | 替换 |
| `ui/Progress.vue` | 44 | 百分比条 + 状态色 | `Progress` | 替换 |
| `ui/Segmented.vue` | 35 | 视图切换 | `RadioGroup`（button）/`Tabs` | 替换 |
| `ui/SelectionBar.vue` | 41 | 底部浮动批量条 | 无直接对应 | 保留业务组合（基于 Semi Button） |
| `ui/EmptyState.vue` | 37 | 图标+标题+说明+操作 | `Empty` | 替换 |
| `ui/Skeleton.vue` | 15 | 占位块 | `Skeleton` | 替换 |
| `ui/Spinner.vue` | 22 | 加载图标 | `Spin` | 替换 |
| `ui/Toaster.vue` + `lib/toast.ts` | 121 | reka Toast + 撤销 action | `Toast`（无 action）/`Notification` | 重写为 Toast+撤销条 |
| `layout/PageHeader.vue` | 18 | 页头/窄屏换行 | 无直接对应 | 保留布局组件 |
| `layout/Sidebar.vue` | 266 | 分组导航、折叠、主题、容量、退出 | `Nav`+自定义 | 用 Semi Nav 重写 |
| `layout/AppShell.vue` | 73 | 响应式抽屉、搜索、浮窗、Toaster | `Layout`+`Modal` | 重写 |
| `layout/GlobalSearch.vue` | 163 | 命令面板 | 无直接对应（`AutoComplete`+`Modal`） | 重写为统一搜索 |
| `layout/TransferDock.vue` | 119 | 传输浮窗 | 无直接对应 | 保留业务，浮层用 Semi |
| `drive/FileBrowser.vue` | 514 | 列表/网格、虚拟化、框选、拖拽、重命名、右键 | `Table`（虚拟滚动需核实版本）/无媒体网格 | 保留业务骨架并重写 |
| `drive/FileIcon.vue` | 71 | 扩展名→图标/颜色 | `Semi Icons` | 保留映射，图标换 Semi |
| `drive/FileThumbnail.vue` | 52 | 异步预览→图标回退 | `Image` | 保留加载逻辑 |
| `drive/FilePreviewDialog.vue` | 236 | 多格式预览、左右切换、下载 | `Modal`+`Image`+媒体 | 重写 |
| `drive/FolderPickerDialog.vue` | 132 | 目标文件夹选择（root+200 子项） | `Tree`（loadData） | 用 Semi Tree 重写 |
| `drive/FolderTreeNode.vue` | 84 | 递归懒加载节点 | `Tree.TreeNode` | 废弃，随 Tree 重写 |
| `drive/PdfViewer.vue` | 79 | pdf.js 前 40 页 | 无直接对应 | 保留 pdf.js |
| `drive/VideoPlayer.vue` | 50 | Video.js 8、倍速/全屏 | 无直接对应 | 保留 video.js |
| `photos/PhotoThumb.vue` | 69 | 异步缩略图、失败/视频/收藏标记 | `Image` | 保留语义，补失败提示 |
| `photos/PhotoViewer.vue` | 451 | 灯箱、切换、收藏、详情、Live、下载 | 无直接对应 | 重写（建议成熟 lightbox + Semi 面板） |

`style.css` 已有语义色/圆角/阴影令牌（`web/src/style.css:11-134`），但字号、间距、控件高度仍是散落的 Tailwind 字面量；无设计 Token 的 TS 导出，重构时需平移为 Semi 主题变量。

## 5. 状态与缓存

- **Pinia**：`session`（登录态/CSRF 引导/退出，`web/src/stores/session.ts`）、`prefs`（主题/视图/排序/密度/侧栏/最近/固定项，写 `pc:prefs`，`stores/prefs.ts`）、`transfers`（上传队列，模块外 `running` 计数与 `AbortController`，`stores/transfers.ts`）。表单、选择、筛选、查看器均为组件局部状态。
- **TanStack Query 键**：`["drive", folder, q, category, sort]`（`FilesView.vue:91-110`）、`["drive","ancestors",id]`、`["drive","trash"]`/`["drive","trash-summary"]`、`["drive","root"]`、`["photos", scopeJSON, seek]`、`["album",id]`、`["albums"]`、`["album-folders"]`、`["photo-selection", scopeJSON, selectionJSON]`、`["photo-selection","trash-summary"]`、`["photo", id, trashed, version]`、`["photo-usage"]`、`["search","files"|"photos",q]`、`["status"]`、`["devices"]`、`["users"]`、`["picker",id]`、`["node",id]`。无 `staleTime`/`placeholderData`/持久化配置，挂载即重取；失效多为前缀批量（`refresh()` 一次清 5 个前缀，`PhotosView.vue:740-747`）。
- **选择缓存**：`stats` 的 queryKey 含整个 selection JSON，框选每帧都在写 `model` 并新建 key（`PhotosView.vue:387-395,570-583`），一次拖动可能发出大量 `/photo-selection` 请求；旧请求不取消。数量回退到 `stats.data?.count ?? 0`（`:397-403`），首帧会短暂显示 0，影响“设为封面”等 `selectedCount===1` 的判断。
- **传输队列**：`key` 同时用作幂等键；先整件 hash 再建会话/续传校验偏移；完成失效 `["photos"]` 或 `["drive"]`；`restore()` 把服务端未完成会话标成 `missing/conflict/failed`（`transfers.ts:79-102`），需重选文件。
- **Session/CSRF**：`csrf` 只存内存，`setSession()` 注销时中断在途请求并换新 `AbortController`（`web/src/api/client.ts:9-17`）；所有非 GET 带 `X-CSRF-Token`（`:63-85`）；401 广播 `session-expired` 并由 `App.vue:41-46` 清空。Cookie 由服务端下发，浏览器端无 token 持久化。
- **登出清理**：queryClient.clear、撤销预览 blob URL、清 `pc:prefs`、中止并清空队列、跳 `/login`（`web/src/App.vue:22-39`，`Sidebar.vue:123-128`，`usePreview.ts:71-77`）；测试断言 localStorage 与预览缓存清空（`web/tests/drive.spec.ts:45-47,152-157`）。服务端未完成上传不主动取消，会留到过期。
- **缺口**：状态过期（后台轮询 401）只静默跳登录，无“登录已失效”提示；`prefs` 的 `pinned` 无任何写入入口（见 §6）；改密后 `DELETE /sessions/current` 已被服务端撤销而返回 401，`AccountView.vue:55-63` 的后续清理依赖 `App.vue` 兜底（代码路径，未浏览器复现）。

## 6. 已识别产品问题

**信息架构**
- 【仍存在】网盘只有面包屑，没有目录树/快捷访问；“快捷访问”区块读取 `prefs.pinned`，但全仓库没有添加/取消固定的 UI（`Sidebar.vue:198-213`，`prefs.ts:129-137`）。
- 【仍存在】文件与照片各有回收站，但“文件回收站”放在“系统”组；照片的隐藏/归档/重复/未入册只能通过一个 select 进入，收藏是独立按钮，无统一“视图”入口（`Sidebar.vue:63-104`，`PhotosView.vue:1051-1077`）。
- 【仍存在】搜索有命令面板、页内搜索、相册搜索三套交互，无结果页；无“搜索全部”后的筛选与排序（`GlobalSearch.vue`）。
- 【仍存在】相册文件夹层级不入 URL，刷新/后退回到根；登录不返回原页（`AlbumsView.vue:47-53`，`LoginView.vue:37`）。

**操作效率**
- 【仍存在】同一批照片动作分散在工具栏、选择条、右键菜单、查看器底部四处且集合不一致（右键仅 2 项）；“收藏/取消收藏”“归档/取消归档”“隐藏/取消隐藏”成对铺开占用选择条（`PhotosView.vue:1257-1333,1130-1140`）。
- 【仍存在】照片无排序方向、无总数、无“已加载/全部”提示；文件排序无升/降序（`PhotosView.vue:899-917`，`FilesView.vue:477-482`）。
- 【仍存在】相册无成员排序/拖拽/批量移动，移动目标为平铺 select；加入相册弹窗按标题平铺所有云端相册，无层级或搜索（`AlbumsView.vue:103-114`，`PhotosView.vue:1447-1477`）。
- 【仍存在】文件从搜索结果打开文件夹后搜索词仍生效，用户看到整树结果而非该目录（`FilesView.vue:206-218,557-572`）。
- 【仍存在】`focus` 深链在目标不在首 100 项时永远找不到：不继续翻页，`focus` 参数残留（`FilesView.vue:179-189`）。
- 【仍存在】日期分组三态只统计已加载成员，某日超过一页时组头可能显示“半选/未选”与服务端整组范围不一致（`PhotosView.vue:496-500`）；切换日/月/年粒度不会清理旧区间条件，新旧组区间可能重叠（`selection.ts:100-115`，`PhotosView.vue:873-879`）。
- 【已修】选择条不再挤压网格（布局位移 0，`web/tests/selection.spec.ts:207-219`）；回收站“恢复全部/清空”与勾选解耦（`TrashView.vue:274-301`，`PhotosView.vue:1079-1090`）。

**视觉一致性**
- 【仍存在】原生 `<select>`、`type=date`、`datetime-local`、`textarea` 与裸 `<button>` 直接出现在页面/查看器中，与 Semi 候选套件风格不一致（`PhotosView.vue:941-950,1032-1050,1345-1358,1392-1438`，`PhotoViewer.vue:382-416,424-443`，`AlbumsView.vue:372-387`）。
- 【仍存在】类型/资源角色直接显示英文值（`PhotoViewer.vue:356-367,415`）；页头字号 14、列表 13、辅助 11/12 混用，无字号令牌。
- 【已修】窄屏侧栏改抽屉、页头工具换行、文件列表保留名称与大小（`AppShell.vue:22-64`，`PageHeader.vue:8-17`，`web/tests/drive.spec.ts:147-151`）。

**加载与异常状态**
- 【仍存在】读取失败会同时显示错误条和“空图库/没有文件”空态（`PhotosView.vue:1122-1162`，`FilesView.vue:662-669` + `FileBrowser.vue:349-356`，`TrashView.vue:304-323`），违反 `docs/web-design.md:20` “避免把读取失败显示成空图库”。
- 【仍存在】相册网格加载中无骨架/占位（`AlbumsView.vue:279-290`）；服务状态在首次加载时显示“还没有设备提交备份批次/还没有设备登录”（`StatusView.vue:145-150,177-182`）；命令面板查询失败显示“没有找到”（`GlobalSearch.vue:80-85`）。
- 【仍存在】412 冲突不重新统计，只提示刷新（`PhotosView.vue:711-730`）；照片列表错误无重试按钮、回收站错误无重试，文件仅能靠整表“重试”；传输页恢复按钮的 Promise 无 catch，失败静默（`TransfersView.vue:112-120`）。
- 【已修】文件预览与实况视频先确认可分片播放再挂载；照片视频仍直接挂载播放器（失败有“暂无预览”兜底）；图片/PDF/视频按需加载（`FilePreviewDialog.vue:19-20,104-107`，`PhotoViewer.vue:304-321`）。

**无障碍**
- 【仍存在】文件行是 div+click，无 tabindex/role/aria-selected，键盘只能靠全局 ↑↓ 改变选择（`FileBrowser.vue:357-374`，`FilesView.vue:518-519`）。
- 【仍存在】照片网格每个 tile 是 `role=button` 却内嵌 reka Checkbox（交互控件嵌套），未选中时 checkbox 以 `opacity-0` 存在但仍可聚焦，出现不可见焦点（`PhotosView.vue:1216-1236`）。
- 【仍存在】照片查看器无焦点陷阱、无初始焦点，Tab 可到背景；Esc 在说明输入框内关闭并丢编辑（`PhotoViewer.vue:197-200,219-226`）。
- 【仍存在】图片 alt 为“照片/说明”，文件下载链接 aria-label 统一“下载”不含文件名（`PhotosView.vue:1211`，`FileBrowser.vue:426-439`）；`text-fg-subtle` 11px 文本的对比度未做 axe 实测（`style.css:24,71`）。

**小屏适配**
- 【仍存在】390 宽照片工具栏 9 个控件 + 页头搜索/日期/密度，实际占三行以上（`PhotosView.vue:895-1115`）；`docs/quality-review/README.md:9` 已记录但未消除。
- 【仍存在】文件列表空白处框选没有触屏守卫，可能抢占滚动（`FileBrowser.vue:199-209`）；无长按菜单、无滑动手势；相册/查看器无移动端专用交互。
- 【已修】抽屉导航与 390 宽度无横向溢出（`web/tests/drive.spec.ts:147-157`）。

**性能**
- 【仍存在】框选每帧更新选择模型并触发服务端统计，无节流/取消（`PhotosView.vue:387-395,570-583`）；大量单 ID 条件逼近服务端 2000 上限时只得到 422。
- 【仍存在】文件/回收站“全选”串行拉完所有分页（`FilesView.vue:221-240`，`TrashView.vue:197-214`）；`docs/known-issues.md:5` 已列为已知项。
- 【仍存在】缩略图无并发上限，每格立即请求预览；blob 缓存仅 400 条且按 LRU 撤销，回滚重下（`PhotoThumb.vue:20-32`，`FileThumbnail.vue:19-32`，`usePreview.ts:10-21,38-61`）；PDF 一次在内存渲染 40 页 canvas（`PdfViewer.vue:37-50`）。
- 【仍存在】`["status"]` 在 Sidebar（60s）与 StatusView（30s）重复观察；上传完成按前缀失效整族查询（`Sidebar.vue:40-44`，`StatusView.vue:25-29`，`transfers.ts:213-215`）。
- 【已修】十万项服务端选择与虚拟列表：DOM 约 1066 节点、整库统计 18.7 ms、提交 573 ms（`docs/quality-review/README.md:21-32`，`docs/reviews/photo-workflows.md:67`）。

**文档一致性（影响重构输入）**
- `docs/web-react-rebuild.md:767` 写“保留现有 Python + FastAPI 服务端”，实际为 `server-go`（`docs/architecture.md`、`docs/go-migration.md`）。
- `docs/reviews/albums.md` 称 Web 已补齐相册“排序”，但代码只有同层合并展示，无成员/集合改序调用；`docs/reviews/photo-workflows.md:27` 称支持“双击缩放与拖动”，实现只有单击 1.5×、无拖动（`PhotoViewer.vue:326-329`）。

## 7. 重构风险清单（容易丢失的业务语义）

1. **来源集合只读**：写权限判定是 `source.startswith("cloud:")`，服务端再次 403（`server-go/photos.go:22-25`）。新 UI 不得给来源相册/文件夹编辑入口；只能“复制到云端”（`AlbumsView.vue:120-154`）。
2. **If-Match/revision**：节点与集合的改/删/复制都带十进制版本；412 不能静默覆盖（`api/drive.ts:68-106`，`api/photos.ts:86-96,202-224,241-246`）。React Query 的 mutation 重试/乐观更新必须保留版本与冲突回滚。
3. **Idempotency-Key**：创建文件夹、复制、批量、建册、上传/完成都用它；同键异参 409。上传把任务 `key` 同时用于 create 与 complete（`stores/transfers.ts:164-209`）；新实现不可每次重试换键，否则重复建目录/相册。
4. **删除范围是快照**：照片批量提交 `{action,count,snapshot,selection}`，先比 snapshot 再比 count（`server-go/photo_selection.go:354-370`）；文件回收站用 scope 预检返回的 `confirmation` 作 `Confirm-Deletion`（`api/drive.ts:142-184`）。不能改成“先查列表再逐条删”。
5. **Live Photo/多资源**：一个资产可有 `photo`、`pairedVideo`、RAW、编辑版本等多资源与多版本；角色是来源数据，不能靠“第一个资源/任意 video”推断（现实现 `PhotoViewer.vue:131-141` 已偏简化）。下载必须逐个资源列出并可分别取原件。
6. **归档/隐藏语义**：默认时间轴排除；归档仍在相册/收藏/搜索/判重中；隐藏不计相册数量与封面、但可按 ID 访问；回收站保留两状态；隐藏不是加密（`docs/api-design.md:114-116`，`docs/known-issues.md:48`）。新筛选器若合并这两个状态会改变可见性契约。
7. **照片回收站与相册删除不同**：照片回收站账户级；删除相册只解绑成员；永久删除清版本/资源/成员并推进相册版本；回收站期间只给预览、禁止下载原件（`PhotoViewer.vue:109-118` 禁用详情与下载）。
8. **移动端契约**：iPhone 仍用 v1 `exclude`（全选减排除），不能因 Web 改 `selection` 而收紧解析；`GET /photo-selection` 的 snapshot 是作用域成员数与 revision 的哈希，作用域参数增删会改变 snapshot（`server-go/photo_selection.go:165-171`）。
9. **时间语义**：资产 `taken` 服务端统一存 UTC（`server-go/batch.go:175-180`），日期筛选是 UTC 整秒；现 Web 按 UTC 切日分组，iPhone 按本地日分组（`docs/known-issues.md:40`）。改成“本地日分组”必须同时改筛选边界，否则组头与组内成员不一致。
10. **`order_key` 是不透明键**：时间轴用拍摄时间文本，回收站用 12 位 trashed，相册用倒排 position，客户端再追加 `!id`（`api/photos.ts:68-71`，`server-go/photo_selection.go:42-53`）。只能原样回传，不能解析或自行拼接。
11. **上传协议**：偏移、`Upload-Offset`/`Upload-Checksum`、409 权威偏移、410 过期、507 满盘、`retarget` 后再次 complete、整件 sha256（`docs/api-design.md:35-38`）。不能替换成普通 multipart 或 tus。
12. **预览协议**：202+`Retry-After`、415 回退下载、视频单段 Range、私有缓存；blob URL 必须在退出/换账号时撤销（`usePreview.ts:71-77`，`App.vue:32-35`）。
13. **批量上限**：node-actions 100/请求、photo-actions 500、selection terms 2000、导出 200000、node-export 10000 且受 URL 长度限制（`lib/batch.ts:5`，`server-go/photo_selection.go:38,394`，`server-go/drive.go:401`）。分页/分批策略不能只按 UI 方便。
14. **相册与文件夹共享同层 location**：同层 position 合并排序、移动会顺延冲突项、空文件夹才能删、环检测 409（`docs/api-design.md:88-92`，`docs/reviews/albums.md`）。重建树组件时不要按“两个独立列表”建模。
15. **认证/CSRF/会话**：Cookie host-only+HttpOnly，写请求校验 Origin+CSRF，401 统一清理；无自助注册；停用/改密/重置撤销全部会话（`docs/api-design.md:14-16,76-79`）。React 重写若把 token 放 localStorage 或跳过 CSRF 头会直接破坏安全边界。
16. **URL 契约**：hash 路由 + `?album/trash/filter/q/focus/open/category` 深链已被测试和现有入口使用（`tests/drive.spec.ts:142-145`，`tests/selection.spec.ts`）；切 BrowserRouter 需要服务端重写规则并迁移旧链接。
17. **重建任务书自身需先修正**：`docs/web-react-rebuild.md:767` 的 Python/FastAPI 与仓库不符，若各子代理照此执行会走错服务端。

## 8. 测试覆盖与未验证

- 现有：17 个 Playwright 场景（文件拖放/下载/回收/续传/复制移动/预览/窄屏、照片导入/相册/封面/回收站/清空/十万项选择与框选）与 8 个 Vitest（selection 模型、hash、传输缓存失效）；见 `web/tests/*.spec.ts`、`web/src/selection.test.ts`、`core.test.ts`。
- 空白：文件 Shift/框选/右键/拖拽移动、快捷键在弹窗中的行为、深链 `focus` 越页、下载失败、429/507 注入、相册加载/错误态、深色对比度与 axe、Safari/Firefox、触屏框选与长按、真实十万张原件下的缩略图/内存/滚动帧率、PDF 40 页内存、登录返回原页。
- 本轮未启动服务，未在浏览器复测；所有“已修”以现有代码与仓库内验收记录为依据，性能数字引自 `docs/quality-review/README.md`，不能替代重构后的独立基准。
