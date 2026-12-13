# Web React 重构 · 阶段记录

## 2026-12-13 · Stage 1 审查与 Stage 3 首批页面

依据 [Web 端商业级重构任务书](../../web-react-rebuild.md)。新工程位于 `web-react/`，旧 Vue 工程继续保留作业务参考与回退，切换部署前不删除。

### 调研与工具

- 三份审计记录：[旧 Web 能力与问题](legacy-web-audit.md)、[服务端接口契约](api-reference.md)、[Semi Design 生态](semi-research.md)。
- 官方文档依据：Semi 2.105.2（React 19 适配、暗色模式、主题变量、LocaleProvider）。实际安装了 `@douyinfe/semi-ui@2.105.2`、`@douyinfe/semi-icons@2.105.2`、React 19.3.1、Vite 8.4.2。
- React 19 必须导入 `@douyinfe/semi-ui/react19-adapter`，已验证浮层与 Modal 正常渲染。
- 官方 MCP/Skills（`@douyinfe/semi-mcp`、`semi.design/skills.zip`）与 reicon MCP 在本会话不可用，未安装、未调用；图标只用 Semi Icons。
- 旧工程全量 `semi.min.css` 已去除，组件 CSS 随模块导入后压缩为 258 KB（gzip 34 KB），覆盖样式排在 Semi 之后。

### 关键实现

- 新工程骨架：TypeScript strict、严格未使用检查、Vite 代理指向隔离服务端（18763），不误连日常实例。
- 统一 API 客户端：会话代次中断、CSRF、幂等重试、`202` 显式排队语义、中文错误映射。
- 声明式选择模型与单元测试：区间/日期/反选/排除/包络/精确键。
- 应用外框：可折叠侧栏、账户菜单与主题、磁盘可用量、移动端抽屉；页面切换不重建外壳。
- 文件页：面包屑、列表/网格虚拟化、排序、选择与批量移动/复制/回收、新建、重命名、下载、导入时间轴、拖拽上传、预览（图片/视频/文本）。
- 照片页：按日期分组的时间轴、虚拟化、密度、筛选（类型/来源/日期/收藏/归档）、日期跳转、双向加载（`seek` + 升序补页）、服务端全选与批量动作、全屏查看器（缩放/拖动/键盘/信息/说明/校正时间/实况/视频）。
- 服务端兼容修正：前端历史路由的 `index.html` 回退（并有 Go 测试），未知 API 仍返回 JSON 404；`photo-selection/export?trash=1` 拒绝导出，堵住绕过恢复下载原件的通道（有 Go 测试）。

### 验证

- `web-react`：`tsc --noEmit`、`npm run build`、`vitest` 13 项通过。
- `server-go`：`go vet ./...`、`go test ./...` 通过（含新增静态回退与回收站导出用例）。
- 隔离服务端 + 真实 Chrome 走查：设置管理员、登录、上传、目录浏览、选择、照片时间轴、查看器、深色与 390px 窄屏。截图在 [质量复审](../../quality-review/web-react/)，控制台除首次未登录 401 外无错误。

### 未验证与风险

- 未测 Safari/Firefox、触屏框选、真实十万张原件的滚动帧率与内存。
- 拖拽框选、文件全选跨分页、传输面板与任务中心、相册页、回收站、搜索、设置尚未实现或接入。
- 当前只有隔离临时根数据，不能作为真实图库兼容性证据。
- 缩略图首次请求 `202` 时最多重试 3 次；HEIC 仍因浏览器不支持而显示降级态。
- 旧文档中的过时说法已在本轮修正：服务端为 Go（非 Python/FastAPI）、Web 成员改序只有接口无 UI、查看器旧版是单击放大且不能拖动。

### 下一步

1. 完成相册页、文件/照片回收站、传输任务中心与设置页，并逐页截图复查。
2. 补充 Playwright 场景（登录、目录、选择、照片批量、回收站、传输）作为回归。
3. 切换 Dockerfile 与构建脚本到 `web-react`，本机部署后用真实浏览器核验，再清理 Vue。
