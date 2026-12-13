# 图库整理验收 · 2026-12-13

[Apple Photos](https://support.apple.com/guide/iphone/sort-and-filter-the-photo-library-iph2e66e2f2c/27/ios/27) 把排序和过滤留在图库。[Lightroom](https://helpx.adobe.com/lightroom/web/create-albums-and-organize-photos/add-and-organize-photos/search-and-filter-photos.html) 组合搜索和类型筛选，因此搜索后保留原批量工具。[Synology](https://kb.synology.com/en-ro/DSM/help/SynologyPhotos/Android) 条件相册可借鉴为保存查询。[Google Photos](https://support.google.com/photos/answer/6306652) 和 [Immich](https://docs.immich.app/FAQ/) 归档后仍有查找路径。[PhotoPrism](https://docs.photoprism.app/user-guide/settings/library/) 堆叠关联资源，清理时不能仅凭单一文件判断资产重复。

检查 Immich [资产表](https://github.com/immich-app/immich/blob/main/server/src/schema/tables/asset.table.ts) 和 [搜索 DTO](https://github.com/immich-app/immich/blob/main/server/src/dtos/search.dto.ts)，收藏与可见性分列，查询独立传时间和状态。保留本项目 SQLite、版本资源与现有 Vue Query、UICollectionView，复用系统日期组件，无需引入另一套媒体服务。

|任务与优先级|基线与缺口|验收路径|
|---|---|---|
|高频 P1 历史定位|两端只有逐页加载，相册名搜索无法查原文件|时间范围和类型组合 → 结果内预览 → 批量整理|
|高频 P1 整理|已有批量和来源副本，缺未入册、范围选择|未入册 → 选组 → 加入云端册 → 从结果消失|
|高频 P1 预览|已有详情下载、实况播放，连续浏览待验|相邻切换、缩放、收藏、恢复位置|
|P1 误操作|已有移出、回收、恢复，缺归档和隐藏|独立状态、撤销和跨端冲突验证|
|P2 分类和空间|需补设备统计、重复组、大视频和条件相册|分别核算逻辑大小和共享对象，不自动清理|
|P2 高级搜索|地点、截图、自拍、连拍、全景需先验证元数据覆盖|未知不猜测，暂缓模型与地图|

基线隔离 Go + Chrome 十项通过，覆盖嵌套、导入、批量、来源实况与下载。表中其余路径为代码审查或待验，不能据此认定大库流畅。

## 本轮实现与验收边界

|路径|Web|iPhone|
|---|---|---|
|定位历史|年、月、日分组、日期范围、反向、网格密度|日分组、日期范围、最早优先|
|组合检索|当前版本文件名、说明、媒体类型、截图/全景/连拍、扩展名、最小字节及像素、坐标附近|文件名、说明、媒体类型、截图/全景/连拍，主图库筛选|
|整理|未入云端册、来源副本、Shift 跨页、整组、所选建册、统一调整和恢复拍摄时间|未入云端册、来源副本、选择后建册、统一调整和恢复时间|
|可见性|详情与批量归档、隐藏、回收；批量可见性与收藏、回收可撤销最近一次变更|相册簿打开已归档和已隐藏，详情与批量可操作|
|存储|来源和类型的逻辑容量、重复候选、大文件筛选|当前资源重复、至少 100 MiB|
|预览|方向键切换、单击放大 1.5 倍（无拖动）、查看坐标附近；新版 React 查看器另支持滚轮/双击缩放与拖动|保留原生缩放、实况、视频，增加来源、尺寸、时长、坐标与整理入口|

### 实测

- 仅用临时根与模拟器。TestLibrarySearch 在隔离 SQLite 建 100000 条不同拍摄时间的资产，每小时一条，照片视频各半。通过实际 HTTP 处理器取 90 项，含编解码。首次测深页约 84 ms。排序和游标共用有效时间表达式索引，增加首列范围后，三次首屏 2.07、1.24、1.77 ms，游标 010000 后 1.30、1.10、1.61 ms。为热缓存小样本，无原件和真实网络，不能用来推断重复扫描、缩略图吞吐或滚动帧率。
- 组合验证了修改时间、还原来源、同时收藏/归档/隐藏、回收后恢复仍隐藏、成员再次可见、无权限跨账户访问沿用 owner、版本冲突回滚建册、同键重试不重复创建。检查当前资源角色、摘要与大小，不合并资产。修改只写云端状态和关系。隐藏不加密，不用于权限检查。
- Chrome 实跑文件名与 PNG 扩展名组合判重、存储统计、方向键预览、选择整组、批量建册、改时间、隐藏并撤销、加入多层相册、设置封面、从详情归档再隐藏和逆序恢复。不同图库任务共用隔离账户，按测试文件名前缀定位本组。高级筛选从单列改为自适应多列。iPhone 实跑筛选视频、无结果反馈、重置、来源树、合成照片备份、回收与恢复。新建相册和日期调整的 iPhone 操作尚无专门的端到端断言。
- [浅色筛选](../ios-screens/library-filter.png)和 [SE 深色筛选](../ios-screens/library-filter-se-dark.png)留档。不同轮次截图可能包含不同筛选项。iOS 17.0 的完整照片权限测试跳过，不计通过。O6 仍阻塞正式使用。

### 尚未验收

大规模带原件图库、长时间往返滚动、全屏沉浸与相邻预取、iPhone 跨页滑选和上下文菜单、相册批量管理与拖拽、最近使用、条件相册持久化、地名和完整 EXIF、自拍、相似图、跨设备冲突与同一大库的双端对照。相似检测、地图、OCR 和语义模型暂未引入。重复结果仅是候选列表，未按重复组并排比较。没有执行真实库升级和部署。

### 验证命令及截图

- server-go 下 go vet ./...、go test ./...、go test -race ./...、uv run --offline --with alembic python -B migrations/check.py 通过。TestUpgradeVisibility 从隔离 0009 重建，检查旧回收站条目、说明和状态初值。OpenAPI JSON 解析、启动脚本 bash -n 和 git diff --check 通过，未运行容器部署。
- web 下 npm run build、npm test（3 项）、npm run e2e（11 项）通过。[筛选与批量工具栏](screens/library-search.png)使用真实隔离服务与合成 PNG。[跨页反向选择](screens/library-month.png)使用 Playwright 模拟接口动态提供十万项中的两页，共 100 条记录，选择第 56 至第 13 项，共 44 项，断言只取两页。截图使用合成渐变，不涉及真实照片。粘性工具栏和勾选标记经桌面截图复查。
- python3 ios/verify.py 最终 iPhone 17 模拟器 iOS 27.3，17 项 XCTest、2 项 XCUITest 均通过，含隔离 PhotoKit 来源结构、Go 联调和动态字体场景。iOS 17.0 的 iPhone SE（第三代）深色和 15 Pro 分轮验证，其中完整权限用例各跳过 1 项，2 项界面测试通过。未使用真机或现有私人图库。

### 本机部署复核 · 2026-12-13

用户授权后将 e78d9c6 对应服务端与 Web 部署到现有 Colima，镜像 80e482e28934，旧镜像保留为 privatecloud:rollback-0009-9478ecfc。停写后在仓库外保留同盘完整副本，逐文件校验无差异。正式迁移至 0010，完整性、外键、9 张主要表行数与新增状态初值均通过。同盘副本不代替独立介质，O6 未解除。

容器健康，本机 8000 和既有局域网 HTTPS 8443 均返回健康。18443 是回环转发端口，使用正式 TLS 主机和 8443 端口通过该转发验证，直接将 18443 作为请求主机端口会返回 421。首页、JS 和 CSS 与部署构建逐字节一致。未登录访问 photo-usage 返回 401，未对真实账户执行写入测试。

## 无感选择 · 2026-12-13

选择模型见 [ADR-018](../decisions/README.md)，交互与布局见 [ADR-019](../decisions/README.md)。参考 macOS Finder 的单击/修饰键/框选、Google Photos 的网格勾选与全选、Lightroom 的连续范围；未引入 Selecto 或 DragSelect，理由是两者都以当前 DOM 元素集合为结果，无法表达未加载区域，也会接管自动滚动。

|路径|Web 实现|验收方式|
|---|---|---|
|单击、双击、右键|无选择时单击预览，有选择时单击切换该项，双击始终预览|Chrome 实跑，Esc 返回后选择与滚动位置不变|
|修饰键与范围|Command/Control 单击追加或取消，Shift 从锚点连到目标，跨日期分组|Chrome 实跑，锚点是最后一次点过的照片|
|整组与三态|日期分组标题复选框，未选/半选/全选；半选再点一次补齐整组（清掉组内例外）|Chrome 实跑，含 indeterminate 断言与截图|
|划过与框选|按 mousemove 采样划过；空白处框选用内容坐标，近边缘自动滚动并续载|Chrome 实跑，选择数量随续载增长且不回退|
|全选与反向|整库全选含未加载分页，数量由服务端统计；反向选择与全选互换|Chrome 实跑，十万项显示「已选 100000 项（跨全部页面）」|
|批量动作|加入相册、移出、收藏、归档、隐藏、下载、回收、恢复、永久删除；逐项撤销仅限已加载且 ≤500 项|Chrome 实跑，提交载荷为 `{action,count,snapshot,selection}`|

### 实测数据

- 服务端 `PC_SELECTION_SCALE=1` 隔离 SQLite 十万项：整库统计 18.7 ms、trash 提交 573 ms；restore 统计 15.5 ms、提交 500 ms。提交耗时含事务内物化与影响行数校验，未含真实原件扫描。
- Web 端到端 17 项通过（`npx playwright test`）。其中选择专用场景 5 项，用按需生成分页的十万项夹具：浏览器只持有当前页，数量与服务端同语义复算；[十万项全选](screens/selection-all.png)为「已选 99999 项」状态（单击排除一张后），[分组半选](screens/selection-tri-state.png)为「已选 8 项」且组内一张未选，[框选进行中](screens/selection-marquee.png)为斜向框选持续滚动后的 95 项。
- 进入选择模式的布局位移实测为 0（`.groups` 顶部坐标前后相同）。修改前选择条换行会把网格顶下 52 px，端到端点击会因此反复重试。
- 回收站「恢复全部」与「清空回收站」独立于勾选可见，走一次整库解析加确认：2 项恢复、2 项清空、最终库与回收站均为空，`/photo-selection` 统计同步为 0。打包下载返回单个 zip（`PK` 头，>200 字节）。

### 未验证与限制

- 十万项浏览器测试的分页、详情和统计由 Playwright 夹具提供，验证的是交互与选择语义，不是真实十万张原件的缩略图吞吐、滚动帧率、内存曲线；真实规模只有服务端 SQL 层数据。带原件的十万项长滚动仍未实测。
- 未做 Safari/Firefox 实跑；`popover`、`ToggleEvent`、`elementFromPoint` 只在 Chrome 验证。
- 未在触屏或手写笔上验证框选与长按；移动端网格仍按点击切换设计。
- 逐项撤销只覆盖已加载且数量 ≤500 的选择，范围式选择只给结果提示，未实现跨未加载区域的撤销。
- iOS 端仍用 v1 的 `exclude` 兼容字段（服务端转为全选加例外），本轮未重跑 iPhone 测试。
