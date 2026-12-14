# Raycast Inspired · Web 首轮视觉与交互走查

**日期**　2026-12-14
**验证环境**　Chrome / Playwright，1440×900 主视口，并覆盖 1024 与 390；深色和浅色主题。全部页面使用 `browser-test` 临时根和合成文件/照片，不连接日常 Colima 数据。

## 参考和取舍

- 主要参考 [Raycast Settings](https://manual.raycast.com/settings) 与 [Raycast Action Panel](https://manual.raycast.com/action-panel)：按需操作、短路径导航、紧凑信息层级和快捷键提示。
- 辅助参考 [Linear 设计更新复盘](https://linear.app/now/behind-the-latest-design-refresh)：低对比导航、细分隔和稳定的文字秩序。
- 夸克网盘、百度网盘与 Google Photos 作为网盘/照片的操作效率参照。本次在夸克桌面端检查了文件首页布局。Raycast 原生桌面应用未安装，因此本轮不包含其原生应用截图对照。
- 沿用 React + Semi Design 基础控件；产品表面、颜色和状态通过本项目 tokens 与业务组合重构。云形品牌图标由 Reicon MCP 选取，许可信息记录在组件源码中。

## 页面证据

|截图|检查内容|
|---|---|
|`03-files-list.png`|主工作区、文件列表密度和全局导航|
|`09-photos.png`|按日期分组的合成照片图库|
|`21-settings-account.png`、`22-settings-storage.png`、`23-settings-users.png`|设置分类、账户安全入口、存储与用户管理|
|`42-settings-account-dark.png`|设置深色表面和文字层级|
|`43-settings-mobile.png`、`44-settings-tablet.png`|390/1024 设置导航适配|
|`39-command-palette.png`|快捷入口、当前区域提示、键盘说明|
|`40-command-search.png`、`41-settings-appearance-command.png`|资源搜索和设置直达的命令结果|
|`45-command-palette-mobile.png`、`46-command-palette-tablet.png`|390/1024 命令面板尺寸|
|`47-command-folder-search.png`|命令面板直接跳转匹配文件夹|
|`26-search-photos.png`、`37-search-photos-selected.png`|相册外的照片搜索与选择工具栏|

## 迭代与验证

首轮截图复审修正了照片缩略图过早截图、命令项过多和搜索页状态跟随问题。Command Palette 现在支持 `⌘/Ctrl + K`、最近使用、设置过滤、Enter 执行、Esc 关闭、通用文件/照片搜索、相册/相册文件夹搜索，以及最多 5 个匹配文件夹的一步跳转；文件页可从面板全选已加载项目或清除选择，照片页可直接进入现有范围选择模式，还可切换主题。搜索页路由变化时同步相应搜索词与相册页签。设置页面改为分类导航和分组状态行，修改密码按需打开 Dialog。

- `npm test`：Vitest 14 项通过。
- `npm run build`：通过；依赖包产生现存的大 chunk、`lottie-web` eval 与 MDX directive 提示，构建退出码为 0。
- Playwright：命令面板隔离场景覆盖快捷键、设置跳转、统一搜索、相册搜索、文件全选和照片选择模式，通过。
- Chrome 截图脚本完成；记录的两条 console error 分别是隔离流程中的未登录 401 和重复名称冲突 409，均为预期场景。
- 搜索页另有文件/照片/相册标签；文件选择只作用于已加载项，照片继续走服务端范围选择。

## 当前边界

命令面板尚未根据具体所选文件/照片显示打开、下载、改名等针对性动作，也不直接在面板内列出文件/照片结果或执行选中资源操作；文件与照片查询送到统一搜索页。当前截图只对第一批代表页面完成本轮视觉复审，其他页面仍待逐页覆盖深浅、响应式与异常状态。`app.spec.ts` 17 项、`search.spec.ts` 2 项和 axe 主场景均通过。Colima 已重新构建部署；保留回退镜像 `privatecloud:rollback-raycast-20261214`、`privatecloud:rollback-raycast-first-20261214` 和 `privatecloud:rollback-raycast-context-20261214`，HTTP 8000、HTTPS 8443 和容器健康已核验，线上 JS 与本地产物哈希一致。其他 Playwright 文件仍未在本轮全量重跑。
