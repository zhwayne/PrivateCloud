# Web 视觉走查证据

> 2026-12-14 Raycast Inspired 首轮视觉迭代、设置重构和全局命令面板另见 [独立走查记录](raycast-rebuild/README.md)。

**日期**　2026-12-13  
**范围**　React + Semi 重构后的隔离合成数据，1440×900 为主，另含 390、1024 与深色场景。  
**生成**　`web-react/scripts/screenshots.mjs`（页面走查）、`scripts/originals.mjs`、`scripts/files-scale.mjs`（性能附图）。所有数据来自 `browser-test` 临时根，未连接日常实例或个人照片。

## 认证与部署

|文件|说明|
|---|---|
|`01-setup.png`|首次创建管理员（隔离根）|
|`02-login.png`|登录页，用户名预填并聚焦|
|`27-live-login.png`|本机部署实例的未登录页；未使用真实账号登录|

## 文件

|文件|说明|
|---|---|
|`03-files-list.png`|列表视图、文件夹与文件|
|`04-files-grid.png`|网格视图|
|`05-files-selected.png`|多选与批量操作栏|
|`06-folder.png`|进入文件夹后的面包屑与列表|
|`07-files-dark.png`|文件页深色|
|`08-files-mobile.png`|390 宽度文件页|
|`28-tablet-files.png`|1024 宽度文件页|
|`30-tablet-albums.png`|1024 宽度相册总览|
|`31-pdf-preview.png`|PDF 预览与翻页|
|`36-files-scale.png`|6,213 节点多层目录的根目录（合成）|

## 照片与相册

|文件|说明|
|---|---|
|`09-photos.png`|照片时间轴|
|`10-viewer.png`|全屏查看器|
|`11-viewer-info.png`|查看器信息面板|
|`12-photos-selected.png`|框选后的批量工具条|
|`13-photos-dark.png`|照片页深色|
|`14-photos-mobile.png`|390 宽度照片页|
|`24-photos-trash.png`|照片回收站|
|`29-tablet-photos.png`|1024 宽度照片页|
|`15-albums.png`|相册与文件夹总览|
|`16-album-detail.png`|相册详情与拖拽改序|
|`33-album-move.png`|“移动到相册”弹窗，可在弹窗内新建相册|
|`34-originals.png`|60 张不同尺寸原件的滚动画面（性能附图）|

## 传输、回收站、搜索与设置

|文件|说明|
|---|---|
|`17-transfer-dock.png`|限速上传中的传输浮窗|
|`18-transfers.png`|传输任务页|
|`32-download-task.png`|下载任务（内存写入器桩，不用原生保存框）|
|`19-trash.png`|文件回收站|
|`20-trash-selected.png`|回收站选择与恢复/删除|
|`25-search-files.png`|文件搜索|
|`38-search-files-selected.png`|文件搜索批量选择|
|`26-search-photos.png`|照片搜索|
|`37-search-photos-selected.png`|照片搜索服务端选择工具条|
|`21-settings-account.png`|账户与改密|
|`22-settings-storage.png`|存储、备份与手机批次|
|`23-settings-users.png`|管理员用户管理|

## 跨引擎与说明

- `35-webkit-photos-dark.png`：Playwright WebKit（Safari 引擎）下的照片页深色；不等于真实 Safari。
- 截图使用合成渐变图与统一样例名；时间、磁盘数字会随隔离根变化，不作为真实数据。
- 1024 宽度截图覆盖文件、照片、相册；390 宽度截图覆盖文件与照片；其余页面为 1440。自动化另在 390/1024 下遍历全部顶层路由检查横向溢出。深色覆盖文件、照片、查看器与 WebKit 照片页。
- `34-originals.png`、`36-files-scale.png` 属于性能证据，规模与限制见[性能记录](performance.md)。
- 测试覆盖与未验项见[阶段记录](../../reviews/web-react-rebuild/README.md)和[已知问题](../../known-issues.md)。
