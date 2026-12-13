# Semi Design 官方生态与 React 集成调研

**日期**　2026-12-13　**目标栈**　React 19.3.1 + TypeScript + Vite 8 + Semi 2.105.2 + React Router 7 + TanStack Query 5
**查证方式**　官方文档（semi.design）、GitHub 源码、npm registry 元数据与已发布产物；未安装依赖、未启动服务、未运行组件。
**证据标记**　【官方】官方文档明确说明；【代码】读取 npm 产物/源码确认；【推断】基于以上事实的判断；【未验证】本环境无法执行。

## 0. 十条关键结论

1. React 19 必须使用同一包 `@douyinfe/semi-ui`，并在入口**最顶部**导入 `@douyinfe/semi-ui/react19-adapter`；不应再用旧双包 `@douyinfe/semi-ui-19`。【官方】
2. 2.105.2 是当前 npm `latest`（2026-11-24 发布），已包含 React 19 的 adapter、`findDOMNode` 回退、callback ref、Image、Form 等修复；本文判断可作基线，但**运行时尚未实测**。【代码】【未验证】
3. 默认主题下**无需**再引入全量 CSS：从包根导入组件时会自动带入 `lib/es/_base/base.css` 与组件级 CSS；工程骨架目前额外引入 `dist/css/semi.min.css`，会造成重复与约 77 KB gzip 的浪费。【代码】
4. 官方主题机制是 DSM 生成主题包 + `@douyinfe/semi-vite-plugin`（SCSS 变量/主题包）；颜色与圆角同时暴露为 CSS 变量，可在 `body` 上覆盖，但间距、字号、控件高度没有对应 CSS 变量，只能编译期定制。【代码】
5. 暗色模式唯一官方开关是 `document.body.setAttribute('theme-mode', 'dark')`；亮/暗两套色盘都挂在 `body` 下，跟随系统需自行监听 `matchMedia('(prefers-color-scheme: dark)')`。【官方】
6. 国际化用 `LocaleProvider`，语言包从 `@douyinfe/semi-ui/lib/es/locale/source/{zh_CN,en_US}` 导入；DatePicker 等组件文案随 locale 变化。【官方】【代码】
7. Semi 没有 `Split` 组件；对应能力是 `Resizable`（Group/Panel）或 `Layout.Sider`，任务书中的 Split 需按此落地。【代码】
8. Semi MCP 与官方 Skills 真实存在：MCP 为 `@douyinfe/semi-mcp`，Skills 为 `https://semi.design/skills.zip`；但**本会话未安装、未配置、未调用**，工具列表与可见的 profile 配置中均未发现 MCP。【代码】
9. reicon MCP 在本环境同样不可用；图标先用 `@douyinfe/semi-icons`（2.105.2，MIT，源码目录 527 个图标组件），不要声称已调用 reicon。【代码】
10. 主要风险集中在：Vite 8 与 Semi Vite 插件未官方声明兼容、class 组件作为 Tooltip 子节点依赖内部 Fiber 回退、Table 虚拟化强制固定宽高、以及主题 CSS 覆盖顺序；均有规避方案，见 §8/§10。【推断】

## 1. 安装与最小集成

### 1.1 包与版本

| 包 | 版本 | 说明 |
| --- | --- | --- |
| `@douyinfe/semi-ui` | 2.105.2 | 组件库；npm `latest` 即 2.105.2，发布 2026-11-24。【代码】 |
| `@douyinfe/semi-icons` | 2.105.2 | 图标；与 semi-ui 同版本线。【代码】 |
| `@douyinfe/semi-theme-default` | 2.105.2 | 默认主题 SCSS 源；默认样式已打进 semi-ui 产物，**无需单独安装**。【代码】 |
| `@douyinfe/semi-vite-plugin` | 2.105.2 | 仅定制主题/prefixCls/cssLayer 时需要；依赖 `sass ^1.54.9`，peer `vite >=3`。【代码】 |

安装命令（官方）：

```bash
npm i @douyinfe/semi-ui
npm i @douyinfe/semi-icons
```

来源：<https://semi.design/zh-CN/start/getting-started>、npm 元数据（`npm view`）。

### 1.2 入口最小代码

```tsx
// main.tsx：adapter 必须在所有 Semi 组件之前
import '@douyinfe/semi-ui/react19-adapter';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><App /></React.StrictMode>,
);
```

```tsx
// App.tsx
import { Button, Toast } from '@douyinfe/semi-ui';
export function App() {
  return <Button onClick={() => Toast.success('ok')}>开始</Button>;
}
```

【官方】<https://semi.design/zh-CN/ecosystem/react19>

### 1.3 CSS 与按需加载

- **不要**默认再写 `import '@douyinfe/semi-ui/dist/css/semi.min.css'`。官方快速开始已说明：默认主题下 Vite 项目“组件样式会随组件引入”，未要求全量 CSS。【官方】
- 代码链路：包根 `lib/es/index.js` 第一行是 `import './_base/base.css'`，`lib/es/button/Button.js` 导入 `@douyinfe/semi-foundation/lib/es/button/button.css`；`base.css` 内含亮/暗两套色盘与 371 个 CSS 变量。【代码】<https://unpkg.com/@douyinfe/semi-ui@2.105.2/lib/es/index.js>
- 包 `sideEffects` 明确保留 `*.css`、`*.scss`、`lib/es/index.js` 与 `react19-adapter.js`，因此 tree shaking 不会误删样式副作用。【代码】
- 官方 FAQ：发布物是 ES Module 源码，“组件的 Scss 也是由组件的 index 负责 import 的，因此样式也会 shaking”，只有用到的组件会打包。【官方】<https://semi.design/zh-CN/ecosystem/faq>
- 全量 `semi.min.css` 实测 685,323 B，gzip -9 后 77,112 B；`base.css` 仅 5,973 B（gzip）。保留全量 CSS 会重复加载且失去按组件裁剪。【代码】
- 2.105.0 才修复 `exports` 未导出 `./dist/css/*` 导致 Vite/webpack 无法解析全量 CSS 的问题；因此“可引入全量 CSS”本身也是 2.105+ 的行为。【官方】<https://semi.design/zh-CN/ecosystem/changelog>

**行动项**：删除 `web-react/src/main.tsx` 中的 `semi.min.css` 导入；若构建后出现样式缺失，再检查是否误用了深路径导入。

### 1.4 Vite 配置注意事项

- 默认主题无需 Semi 插件；现有 `@vitejs/plugin-react` 6.3.1 的 peer 为 `vite ^8.0.0`，与 Vite 8.4.2 匹配。【代码】
- 只有需要主题包、`prefixCls`、`cssLayer` 时才加插件：
  ```ts
  import semiTheming from '@douyinfe/semi-vite-plugin';
  plugins: [react(), semiTheming({ theme: '@semi-bot/semi-theme-xxx' })]
  ```
  【官方】<https://semi.design/zh-CN/advanced/customize-theme>
- **Vite 8 未验证**：Semi 插件只声明 `vite >=3.0.0`，没有 Vite 8 测试声明；插件还依赖 sass 与既有 Vite 插件 API。建议 Phase 0 不启用插件，单独做一次安装验证后再决定。【推断】【未验证】
- 不建议 `optimizeDeps.exclude` 或深路径导入；官方未给 Vite 特殊配置，保持默认即可。【推断】

## 2. React 19 兼容性

### 2.1 官方声明与机制

- 【官方】Semi 支持 React 16/17/18/19，同一个 `@douyinfe/semi-ui`；React 19 需在入口最顶部 `import '@douyinfe/semi-ui/react19-adapter'`，无需安装 `@douyinfe/semi-ui-19`。<https://semi.design/zh-CN/ecosystem/react19>
- 【官方】adapter 只做一件事：把 `react-dom/client` 的 `createRoot` 注入 Semi 内部，供 `Modal.info/success/error/warning/confirm`、`Toast.*`、`Notification.*` 等命令式组件挂载；React 18 导入无副作用。
- 【代码】adapter 源码仅 `createRoot` 注入；2.105.2 的 `exports` 中存在 `./react19-adapter`、`lib/es/react19-adapter.js`、`lib/cjs/react19-adapter.js`。<https://unpkg.com/@douyinfe/semi-ui@2.105.2/lib/es/react19-adapter.js>
- 【官方】React 19 移除 `ReactDOM.render` 与 `ReactDOM.findDOMNode`；Semi 自 2.95.1 起为类组件 DOM 解析提供回退，涉及 Tooltip 及基于它的 Popover/PopConfirm/Dropdown。
- 【官方】回退依赖 React 内部 Fiber 结构，不建议自定义触发器依赖它；推荐用真实 DOM 包裹类组件，或函数组件 `forwardRef`。

### 2.2 版本证据（对 2.105.2 的判断）

| 问题 | 修复/版本 | 来源 |
| --- | --- | --- |
| adapter 方案统一，替代双包 | 2.92.0（PR #3140） | [changelog](https://semi.design/zh-CN/ecosystem/changelog) |
| adapter exports 缺失导致无法导入 | 2.92.2 | 同上 |
| 嵌套 Dropdown/Tooltip 定位异常（findDOMNode） | 2.95.1（PR #3219） | 同上 |
| Modal/Toast/Notification 同步卸载 root 报错 | 2.104.0（PR #3362） | 同上 |
| callback ref 清理被过早清空 | 2.105.0（PR #3904） | [changelog](https://semi.design/zh-CN/ecosystem/changelog) |
| Form 无法识别 React 19 元素形式校验错误 | 2.105.0 | [changelog](https://semi.design/zh-CN/ecosystem/changelog) |
| Image 省略 `preview` 时预览空白 | 2.105.0（PR #3481） | [issue #3480](https://github.com/DouyinFE/semi-design/issues/3480) |

结论：2.105.2 **包含**上述全部修复，版本上具备 React 19 使用条件，且 peer 声明为 `react >=16.0.0`，不会与 19.3.1 冲突。【代码】【推断】

### 2.3 已知问题与回退

- 类组件直接作为 Tooltip/Popover/Dropdown 子节点时，仍走 Fiber 回退；请用 `<span>` 包裹或函数组件转发 ref，避免依赖回退。【官方】
- `Modal.confirm` 等静态方法若忘导入 adapter，控制台报 `[Semi UI] createRoot is not available`；按文档补导入即可。【官方】
- React 19 与 Semi 的**实际运行**（含 StrictMode 双调用、命令式弹层、ImagePreview）尚未在本仓库验证；计划见 §11。
- 回退方案：若运行时出现无法绕开的 React 19 缺陷，优先降级 Semi 到已验证的 2.105.x/2.104.x 补丁版本；**不建议**降 React 到 18（会改动既定技术栈，需单独批准）。【推断】

## 3. 主题与 Design Token

### 3.1 官方机制（两条路）

1. **DSM（推荐用于品牌化）**：<https://semi.design/dsm/>（HTTP 200）。可视化编辑色盘、圆角、字体、描边、阴影与组件级变量，可发布为 npm 主题包（如 `@semi-bot/semi-theme-doucreator`），再用 Vite 插件 `theme` 接入。【官方】<https://semi.design/zh-CN/advanced/customize-theme>
2. **项目内 SCSS/插件参数**：`@douyinfe/semi-vite-plugin` 支持 `theme`、`include`（本地 scss）、`variables`（键值对，优先级从低到高：npm 主题包 < 本地 scss < 参数）。示例：
   ```ts
   semiTheming({ variables: { '$font-size-small': '16px' } })
   ```
   【官方】

- 主题包内容实测包含 `semi.css`、`semi.min.css`、`scss/{global,variables,local,_palette}.scss`；其 `scss/global.scss` 本质就是覆盖 `body` / `body[theme-mode="dark"]` 下的 CSS 变量（如 `--semi-color-bg-0`）。这证明“CSS 变量层”是官方主题的运行时基底。【代码】（npm tarball 1.0.22 样例，非 2.105.2 主题，仅用于观察产物结构）
- 默认主题包 `@douyinfe/semi-theme-default@2.105.2` 的 `scss/variables.scss` 定义 SCSS 变量（`$prefix`、`$spacing-base: 16px`、`$height-control-default: 32px`、`$font-size-regular: 14px`、`$font-family-regular` 等）；`scss/global.scss` 定义 CSS 变量（`--semi-color-primary` 等）。【代码】<https://github.com/DouyinFE/semi-design/blob/main/packages/semi-theme-default/scss/variables.scss>
- 官方称 3000+ Design Token（README），FAQ 同；tokens 页按分组展示变量，但页面由组件动态生成，不含完整静态列表。【官方】<https://semi.design/zh-CN/basic/tokens>

### 3.2 CSS 变量 vs SCSS 变量（关键边界）

| 类别 | 运行时 CSS 变量 | 例子 | 能否直接覆盖 |
| --- | --- | --- | --- |
| 颜色 | 有 | `--semi-color-primary`、`-hover`、`-active`、`-disabled`、`-light-default`、`--semi-color-focus-border`、`--semi-color-bg-0..4`、`--semi-color-text-0..3`、`--semi-color-border`、`--semi-color-link*`、`--semi-color-info*` | 可以，按亮/暗分别覆盖 |
| 圆角 | 有 | `--semi-border-radius-extra-small: 3px`、`small: 3px`、`medium: 6px`、`large: 12px`、`circle`、`full` | 可以 |
| 字体族 | 有（body 继承） | `body { font-family: ... }` | 可以，但不走 `--semi-*` |
| 字号 | **无** | `$font-size-regular: 14px` 编译进组件 CSS | 只能编译期或组件级 CSS |
| 间距 | **无** | `$spacing-base: 16px` 等编译进组件 CSS | 只能编译期或组件级 CSS |
| 控件高度 | **无** | `$height-control-default: 32px` | 只能编译期或组件级 CSS |

【代码】对 `base.css` 的 371 个 `--semi-*` 变量与全量 `semi.min.css` 做过去重检查：其中尺寸类只有 `--semi-border-radius-*`，没有 `--semi-font-size-*` / `--semi-spacing-*` / `--semi-height-control-*`。

### 3.3 品牌色落地要点

- `--semi-color-primary` 默认取 `rgba(var(--semi-blue-5), 1)`；`hover/active/disabled` 分别取 blue-6/7/2，浅色底取 blue-0/1/2。**只改 `--semi-color-primary` 会导致 hover/active/light 仍是蓝色**，必须同时改 7 个 primary 变量与 `--semi-color-focus-border`。【代码】
- `--semi-color-info`、`--semi-color-link` 也来自 blue 系；若品牌色不再是蓝色，需一并覆盖，或直接用 DSM 生成整套色盘（推荐后者，避免遗漏）。【代码】【推断】
- 暗色下 `--semi-color-primary-light-*` 使用蓝色 alpha（`.2/.3/.4`），不是浅蓝实色；覆盖时需给暗色单独值。【代码】
- 变量命名规则：CSS 为 `--semi-color-{语义}-{状态}`、`--semi-border-radius-{尺寸}`；SCSS 全局为 `$font-size-*`/`$spacing-*`/`$height-control-*`，组件级可见 `$color-modal_header-bg` 等（见 DSM 主题包 `local.scss`）。【代码】

## 4. 暗色模式

- 【官方】切换方式：给 `body` 加/删 `theme-mode="dark"`；Semi 在 body 下同时挂载亮/暗两套色盘。示例代码见 <https://semi.design/zh-CN/advanced/dark-mode>。
- 【官方】推荐在 body 上设置 `color: var(--semi-color-text-0); background-color: var(--semi-color-bg-0)`，业务组件自动继承并随模式切换。
- 【官方】跟随系统：监听 `window.matchMedia('(prefers-color-scheme: dark)')`，回调里设置/移除 body 属性；文档示例用旧式 `addListener`，新代码应使用 `addEventListener('change', ...)`。【推断：API 现代化】
- 【官方】局部模式：`.semi-always-dark` / `.semi-always-light`；弹出层默认挂到 body，局部模式对其不生效，需 `getPopupContainer` 把弹层放进对应容器。
- 【代码】`theme-mode` 是全局开关，局部模式另用 `.semi-always-*`；用户手动选择与系统偏好应分开存储（如 `light | dark | system`），否则无法实现“跟随系统”与“固定模式”共存。【推断】
- 【未验证】首屏防闪烁（在 HTML 内联脚本中先设 `theme-mode`）未实测；建议在 `index.html` 的 head 中执行，早于 React 渲染。

## 5. 国际化

- 【官方】`LocaleProvider` 包裹应用外围一次即可全局生效，切换语言只需换 `locale` prop。<https://semi.design/zh-CN/other/locale>
- 【官方】导入路径：
  ```ts
  import zh_CN from '@douyinfe/semi-ui/lib/es/locale/source/zh_CN';
  import en_US from '@douyinfe/semi-ui/lib/es/locale/source/en_US';
  import { LocaleProvider } from '@douyinfe/semi-ui';
  <LocaleProvider locale={zh_CN}><App /></LocaleProvider>
  ```
  `zh_CN`、`en_US` 文件在 2.105.2 产物中存在（各约 6.4 KB）。【代码】
- 【官方】已内置文案的组件包括 DatePicker、Form、Image、Modal、Nav、Pagination、Select、Table、TimePicker、Transfer、Tree、TreeSelect、Typography、Upload 等；DatePicker 的月份/星期与日期格式随 locale。
- 【官方】自定义组件可用 `LocaleConsumer` 读取 `localeData`、`localeCode`、`dateFnsLocale`。
- 【推断】业务文案（页面标题、菜单、按钮）不进 Semi locale，仍需项目自己的 i18n 字典；本项目当前需求以中文为主，可先固定 `zh_CN`，但保留 `LocaleProvider` 包裹以便后续切换。

## 6. 组件能力清单（与本次需求相关）

> 版本限制均指“从哪个 Semi 版本开始提供/修复”；当前 2.105.2 全部满足。API 取自官方文档或源码，未列全量 props。

| 组件 | 官方文档 | 关键 API（已核对） | 版本/限制 |
| --- | --- | --- | --- |
| Layout / Sider | [basic/layout](https://semi.design/zh-CN/basic/layout) | `Layout.Header/Sider/Content/Footer`；Sider `breakpoint`、`onBreakpoint`、`style`（宽度） | Sider 断点 `xs..xxl`；Layout 不带背景色 |
| Nav | [navigation/navigation](https://semi.design/zh-CN/navigation/navigation) | `items`、`mode`、`selectedKeys`、`defaultSelectedKeys`、`onSelect`、`header/footer`；item `itemKey/text/icon/link/linkOptions/onClick` | `link` 渲染 `<a>`，SPA 需拦截 |
| Breadcrumb | [navigation/breadcrumb](https://semi.design/zh-CN/navigation/breadcrumb) | `routes`、`onClick`、`separator`、`compact`、`renderItem`、`showTooltip` | `renderItem` 可接 React Router |
| Tabs | [navigation/tabs](https://semi.design/zh-CN/navigation/tabs) | `tabList`、`activeKey`、`defaultActiveKey`、`onChange`、`type`、`lazyRender`、`keepDOM`、`renderTabBar` | `tabList` 项用 `itemKey/tab/icon` |
| Tree | [navigation/tree](https://semi.design/zh-CN/navigation/tree) | `treeData`、`multiple`、`expandedKeys`、`onSelect`、`onCheck`、`checkRelation`、`loadData`、`filterTreeNode`、`virtualize` | 虚拟化自 0.32.0；开启后关闭动画 |
| TreeSelect | [input/treeselect](https://semi.design/zh-CN/input/treeselect) | `treeData`、`value`、`onChange`、`multiple`、`filterTreeNode`、`showClear`、`virtualize` | `onChangeWithObject` 可回传节点 |
| Table | [show/table](https://semi.design/zh-CN/show/table) | `columns`、`dataSource`、`rowKey`、`pagination`、`rowSelection`、`scroll`、`onChange`、`onRow`、`expandedRowRender`、`resizable`、`virtualized` | 虚拟化需 `scroll.y`(number) + `style.width`(number) + `itemSize` |
| List | [show/list](https://semi.design/zh-CN/show/list) | `dataSource`、`renderItem`、`grid`、`layout`、`loading`、`loadMore`、`emptyContent` | `renderItem(item, index)` |
| Dropdown | [show/dropdown](https://semi.design/zh-CN/show/dropdown) | `menu`（JSON 数组）、`trigger`、`position`、`showTick`、`visible`、`getPopupContainer` | `menu` 项字段以文档为准 |
| Popover | [show/popover](https://semi.design/zh-CN/show/popover) | `content`、`trigger`、`position`、`visible`、`getPopupContainer` | `trigger` 含 `contextMenu`（2.42+） |
| Tooltip | [show/tooltip](https://semi.design/zh-CN/show/tooltip) | `content`、`position`、`trigger`、`visible`、`getPopupContainer` | 类组件子节点有 React 19 回退 |
| Modal | [show/modal](https://semi.design/zh-CN/show/modal) | `visible`、`title`、`footer`、`onOk/onCancel`、`centered`、`maskClosable`、`zIndex`；`Modal.confirm/info/...` | 默认 `zIndex=1000`；静态方法需 adapter |
| SideSheet | [show/sidesheet](https://semi.design/zh-CN/show/sidesheet) | `visible`、`title`、`width/height`、`placement`、`footer`、`mask`、`closeOnEsc`、`onCancel`、`getPopupContainer` | 默认宽 448 |
| Form | [input/form](https://semi.design/zh-CN/input/form) | `initValues`、`onSubmit`、`labelPosition`、`rules`、`Form.Input/Select/...`、`formApi`；`Form.useForm()` | `form` prop/`useForm` 自 2.94.0 |
| Input / TextArea | [input/input](https://semi.design/zh-CN/input/input) | `value`、`onChange`、`prefix/suffix`、`showClear`、`size`、`maxLength`；TextArea 行号 | `composition` 自 2.95.0（IME 关键） |
| Checkbox | [input/checkbox](https://semi.design/zh-CN/input/checkbox) | `checked`、`defaultChecked`、`indeterminate`、`onChange`、`Checkbox.Group` | — |
| Radio | [input/radio](https://semi.design/zh-CN/input/radio) | `value`、`onChange`、`Radio.Group`、`type`、`buttonSize` | `type` 含 default/button/card/pureCard（2.18+） |
| Upload | [input/upload](https://semi.design/zh-CN/input/upload) | `action`、`fileList`、`onChange`、`beforeUpload`、`customRequest`、`onProgress`、`draggable`、`multiple`、`limit`、`accept` | 拖拽 prop 是 `draggable`，不是 `drag` |
| Progress | [feedback/progress](https://semi.design/zh-CN/feedback/progress) | `percent`、`type`、`stroke`、`showInfo`、`size` | type 含 line/circle |
| Image / ImagePreview | [show/image](https://semi.design/zh-CN/show/image) | Image：`src`、`preview`、`fallback`、`placeholder`、`width/height`；Preview：`src`(string\|string[])、`visible`、`defaultVisible`、`onVisibleChange`、`currentIndex`、`zIndex` | 自 2.20.0；React19 的省略 preview 问题在 2.105.0 修复 |
| Skeleton | [feedback/skeleton](https://semi.design/zh-CN/feedback/skeleton) | `loading`、`active`、`avatar`、`title`、`paragraph` | `Skeleton.Paragraph` 支持 `rows` |
| Empty | [show/empty](https://semi.design/zh-CN/show/empty) | `image`、`title`、`description`、`layout` | layout 含 vertical/horizontal |
| Toast | [feedback/toast](https://semi.design/zh-CN/feedback/toast) | `Toast.success/info/warning/error({content, duration, stack, theme})` | `stack` 自 2.42.0 |
| Notification | [feedback/notification](https://semi.design/zh-CN/feedback/notification) | `Notification.success({title, content, duration})` 等 | `duration` 单位秒，0 不自动关闭 |
| DatePicker | [input/datepicker](https://semi.design/zh-CN/input/datepicker) | `type`（date/dateRange/dateTime/dateTimeRange/month/monthRange）、`value`、`onChange`、`format`、`disabledDate`、`insetInput` | 文案随 LocaleProvider |
| Tag | [show/tag](https://semi.design/zh-CN/show/tag) | `color`、`size`、`closable`、`visible`、`onClose`、`onClick` | `onClose` 第三参 tagKey 自 2.18.0 |
| Avatar | [show/avatar](https://semi.design/zh-CN/show/avatar) | `src`、`size`、`color`、`shape`、`hoverMask`、`onClick` | size 支持预设或宽度值 |
| Spin | [feedback/spin](https://semi.design/zh-CN/feedback/spin) | `spinning`、`size`、`tip` | — |
| Split | **无此组件** | 用 Resizable（[basic/resizable](https://semi.design/zh-CN/basic/resizable)，2.69.0+）：单组件 `<Resizable defaultSize min max onChange>`；组合 `<ResizeGroup direction>` + `<ResizeItem>` + `<ResizeHandler>`；或 `Layout.Sider` | 任务书中的 Split 需映射到 Resizable/Sider |

## 7. 官方 AI Coding Agent Skills / MCP

### 7.1 真实存在

- 【官方】Semi 有专门的 “AI Agent MCP/Skills” 页面：<https://semi.design/zh-CN/start/mcp-skills>。
- 【官方】MCP 包：`@douyinfe/semi-mcp`，通过 `npx -y @douyinfe/semi-mcp` 启动；提供 5 个工具：`get_semi_document`、`get_semi_code_block`、`get_component_file_list`、`get_file_code`、`get_function_code`。知识从 Semi 2.90.2 起稳定更新，调用时可传版本号。
- 【代码】npm 上存在 `@douyinfe/semi-mcp@1.0.22`，MIT；包描述为 “Semi Design MCP Server”。
- 【官方】Skills 安装：页面有一键安装面板；手动下载 <https://semi.design/skills.zip>。实测 zip 为 14,848 B，含 `semi-ui-skills/SKILL.md`、`BEST_PRACTICES.md`、`WORKFLOWS.md`。【代码】
- 【官方】文档建议 Node > 20.19.0、npm > 11.3.0；本机 Node 26.13.1、npm 11.20.0 满足。【代码】

### 7.2 当前环境可用性

| 项 | 状态 | 证据 |
| --- | --- | --- |
| Semi MCP | **未可用/未配置** | 本会话工具列表无 MCP 工具；可见的 `~/.dsh/profiles/web/cordis*.yml` 中未发现 mcp 配置；未运行 `npx` |
| Semi Skills | **未安装** | 未写入 `~/.dsh/skills` 或项目技能目录；仅下载检查 zip 内容 |
| reicon MCP | **未可用** | 无 reicon 工具、无配置；仅代码/文档中提及 |
| 能否临时调用 | 不应在本任务中调用 | 安装 MCP/Skills 会写文件或装包，超出“只写一个文件”的限制 |

**结论**：不得声称已加载或调用 Semi MCP / Skills / reicon；若后续需要，先在允许安装的环境中配置，再让 Agent 使用。当前以官方文档 + 源码核查替代。

## 8. 已知陷阱

### 8.1 Portal、z-index 与层叠上下文

- 【代码】默认层级：`z-modal: 1000`、`z-modal-mask: 1000`、`z-toast/z-notification: 1010`、`z-popover: 1030`、`z-dropdown: 1050`、`z-tooltip: 1060`、`z-image_preview: 1070`；`z-resizable_handler: 10`（2.94.0 修复其遮挡 Modal 的问题）。<https://github.com/DouyinFE/semi-design/blob/main/packages/semi-theme-default/scss/variables.scss>
- 【官方】弹出层默认插入 `document.body`；`getPopupContainer` 可改容器，但容器需 `position: relative`，否则定位异常（Popover/Tooltip/SideSheet 文档均有此说明）。
- 【推断】在 `transform`、`filter`、`contain` 或 `overflow: hidden` 的容器内使用 `getPopupContainer` 会创建新的层叠上下文/裁剪，可能仍被遮挡；应优先保持默认 body portal。
- 【推断】自定义全屏层（图片查看器、命令面板）的 z-index 应高于 1070，或复用 ImagePreview；不要用 9999 与 Semi 抢层级。

### 8.2 CSS 优先级与主题覆盖

- 【官方】Semi 使用固定 `.semi-*` className，保留业务覆盖能力，但不提倡滥用；Design Token 用于全局，CSS 覆盖只用于局部模块。<https://semi.design/zh-CN/ecosystem/faq>
- 【代码】颜色变量定义在 `body`；暗色在 `body[theme-mode="dark"]`。手写覆盖若在 Semi CSS 之前加载会被覆盖；必须保证主题 CSS 在其后，或提高选择器特异性（如 `html body[...]`）。
- 【官方】与 Tailwind 共存时，用 `@douyinfe/semi-vite-plugin` 的 `cssLayer: true` 把 Semi CSS 包进 `@layer semi`，再按 Tailwind v3/v4 配置 layer 顺序；否则会出现原子类失效或 Preflight 覆盖组件样式。<https://semi.design/zh-CN/ecosystem/tailwind>
- 【推断】本项目未引入 Tailwind，不需要 cssLayer；若未来引入，再按官方文档接入，避免现在增加插件风险。

### 8.3 按需加载与包体积

- 【官方】Semi 发布 ESM 源码，组件与样式都可 tree shaking；不需要 babel-plugin-import 一类自动导入插件，保留显式 import 即可。<https://semi.design/zh-CN/start/getting-started>
- 【代码】`semi-ui` 安装体积 61.7 MB（unpacked），但运行时只打包用到的模块；全量 CSS 685 KB / gzip 77 KB，不应全量引入。
- 【代码】`@douyinfe/semi-icons` 安装体积 5.6 MB；具名导入可由 tree shaking 裁剪，禁止 `import * as Icons`。
- 【推断】仍建议在 Phase 0 用 `vite build` + `rollup-plugin-visualizer`（或 Vite 8 分析器）记录首屏 chunk，作为后续门禁基线；当前未安装依赖，无法给出本项目实际体积。

### 8.4 Table 虚拟化限制

- 【官方】`virtualized` 必须同时传 `scroll.y`（number）与 `style.width`（number），并传 `virtualized.itemSize`（number 或函数）；底层用 `react-window` 的 `VariableSizeList`，分组虚拟化已支持。<https://semi.design/zh-CN/show/table>
- 【推断】强制固定宽度意味着不能做纯百分比自适应表格；宽屏布局需外层测量宽度后再传数值，或在“虚拟化”和“自适应”之间取舍。
- 【推断】虚拟化与展开行、行高不固定的组合需实测；`itemSize` 不准确会导致滚动跳动。文件列表若用卡片网格，建议用 TanStack Virtual 自建，而不是硬套 Table。

### 8.5 中文输入法（IME）

- 【官方】Input/TextArea 自 2.95.0 新增 `composition` prop：开启后输入法未确认期间不触发 `onChange`，确认后触发一次，适用于实时搜索。<https://semi.design/zh-CN/ecosystem/changelog>
- 【官方】PinCode 在 2.94.0 修复中文输入法输入问题；说明 IME 在受控输入组件中是持续维护点。
- 【推断】搜索框若做即时请求，除 `composition` 外仍需防抖；不要依赖 `onChange` 的每次击键直接发请求。

### 8.6 React Router 集成

- 【代码】Nav item 的 `link` 会渲染 `<a href>`，并支持 `linkOptions` 透传原生 anchor 属性；整行 `<li>` 也有自己的 `onClick`。
- 【推断】SPA 内推荐：不传 `link`，用 `onSelect`/item `onClick` 调 `navigate()`，并用 `useLocation()` 计算 `selectedKeys`；这样避免整页刷新与双触发。若要保留 Cmd/Ctrl+点击新标签页，可传 `link` + `linkOptions.onClick` 拦截默认行为，但需实测事件顺序。
- 【代码】Breadcrumb 提供 `renderItem` 与 `onClick`，用 `renderItem` 渲染 `<Link>` 最干净。
- 【未验证】React Router 7 与 Semi 无官方集成文档；以上为基于已核对 API 的实现建议。

### 8.7 与其它 CSS 框架共存

- 官方只对 Tailwind 给出专门指南；核心是：Preflight 与组件样式的顺序、`cssLayer`、入口 CSS 的 layer 声明。【官方】
- 【推断】若引入 CSS-in-JS/原子类，统一通过 `@layer` 或主题变量接入；禁止用全局 `* { }`、`button { }` 重置覆盖 Semi。

## 9. 图标体系

- 【官方】`@douyinfe/semi-icons` 包含面性、线性、AI 三套；AI 图标自 2.86.0 提供；彩色 `@douyinfe/semi-icons-lab` 需单独安装，且不可改色（2.48+）。<https://semi.design/zh-CN/basic/icon>
- 【代码】2.105.2 源码 `packages/semi-icons/src/icons` 下共 527 个 `.tsx` 图标组件（GitHub 目录计数）；具名导入用法 `import { IconFolder } from '@douyinfe/semi-icons'`。
- 【官方】图标 props：`size`（`inherit/extra-small/small/default/large/extra-large`）、`spin`、`rotate`、`fill`（双色/多色）；单色图标用 CSS `color` 改色，多色用 `fill`（string 或 string[]）。
- 【官方】图标列表在图标文档页内（页面顶部隐藏列表 + 可视化筛选）；也可直接看源码目录或 `@douyinfe/semi-icons` 的类型声明。
- 【代码】License：`semi-ui`、`semi-icons`、`semi-mcp` 均为 MIT（npm 元数据）。
- **与 lucide/reicon 混用建议**：
  - 任务书优先 Semi Icons，则全站导航/操作/文件类型图标统一用 Semi；不要在同一工具栏混用线性 lucide 与 Semi 面性图标。
  - Semi 默认 16px 网格；lucide 常见 24px 画布。若必须混用，按实际 lucide 版本统一到 16px 视觉尺寸、相近 stroke 与 `color="currentColor"`，并逐屏目检；这是【推断】。
  - reicon MCP 本环境未可用，无法检索/导出 SVG；不得在报告中伪造 reicon 图标名或调用记录。
  - 文件类型/相册封面等品牌化图标可用自绘 SVG + `Icon` 组件（`<Icon svg={...} />`），保持 16/20/24 三档。

## 10. 推荐的主题定制落地方案（尽量少 CSS 覆盖）

### 10.1 分阶段

1. **Phase 0（现在，零插件）**：默认主题 + 一份 `semi-theme.css` 覆盖颜色/圆角/字体；先删除全量 CSS 导入；用 CSS 变量承接品牌色。风险最低，不依赖 Vite 8 插件兼容性。
2. **Phase 1（需要改密度/字号时）**：引入 `@douyinfe/semi-vite-plugin`，用本地 `semi-theme.scss` 覆盖 `$spacing-*`、`$font-size-*`、`$height-control-*`；若同时用 Tailwind，再开 `cssLayer`。
3. **Phase 2（品牌化定稿）**：在 DSM 生成完整主题包（含亮/暗色盘、组件级变量），以 npm 包 + `theme` 接入，替换手写变量；这是官方推荐路径，也避免遗漏 blue 系派生色。

### 10.2 Phase 0 的具体变量与写法

```css
/* src/styles/semi-theme.css，必须在 Semi 样式之后加载 */
body {
  /* 品牌主色：待设计定稿，示例值仅占位 */
  --semi-color-primary: #2f6bff;
  --semi-color-primary-hover: #1f56e0;
  --semi-color-primary-active: #1745bd;
  --semi-color-primary-disabled: #b9c9f5;
  --semi-color-primary-light-default: #eef3ff;
  --semi-color-primary-light-hover: #e1eaff;
  --semi-color-primary-light-active: #d3e0ff;
  --semi-color-focus-border: #2f6bff;
  /* 若品牌色替代蓝色，info/link 也要一起改，否则仍是默认蓝 */
  --semi-color-link: #2f6bff;
  --semi-color-info: #2f6bff;

  /* 圆角：按旧设计 4/6/9/13 映射，需目检 */
  --semi-border-radius-small: 6px;
  --semi-border-radius-medium: 8px;
  --semi-border-radius-large: 12px;

  /* 字体：不引 Web Font，走系统中文字体栈，避免首屏字体闪烁 */
  font-family: -apple-system, BlinkMacSystemFont, "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
  color: var(--semi-color-text-0);
  background: var(--semi-color-bg-0);
}

body[theme-mode="dark"] {
  --semi-color-primary: #6f9bff;
  --semi-color-primary-hover: #86acff;
  --semi-color-primary-active: #9cbcff;
  --semi-color-primary-disabled: #33456b;
  --semi-color-primary-light-default: rgba(111, 155, 255, 0.18);
  --semi-color-primary-light-hover: rgba(111, 155, 255, 0.28);
  --semi-color-primary-light-active: rgba(111, 155, 255, 0.38);
  --semi-color-focus-border: #6f9bff;
  --semi-color-link: #6f9bff;
  --semi-color-info: #6f9bff;
}
```

- 上述变量名均来自默认主题 `global.scss`，不是臆造；`#2f6bff` 等色值仅为示例，需设计定稿后替换。【代码】
- 注意 `--semi-color-primary-light-*` 在暗色下必须用 alpha 值，否则浅色底会过亮。【代码】
- 不建议覆盖 `--semi-blue-*` 色盘：`secondary/info/link` 共用 blue/light-blue，改色盘会牵连非品牌语义；只改语义变量更可控。【推断】

### 10.3 暗色切换与首屏

```ts
type Mode = 'light' | 'dark' | 'system';
const mql = window.matchMedia('(prefers-color-scheme: dark)');
function apply(mode: Mode) {
  const dark = mode === 'dark' || (mode === 'system' && mql.matches);
  if (dark) document.body.setAttribute('theme-mode', 'dark');
  else document.body.removeAttribute('theme-mode');
}
mql.addEventListener('change', () => apply(currentMode));
```

- 上述写法仅为示意；关键是**只在 dark 时设置** `theme-mode="dark"`，light 时移除。用 `localStorage` 保存 `light|dark|system`，并在 `index.html` 内联脚本中先设 body 属性，避免首屏闪白。【官方】【推断】
- 局部暗色容器（如侧栏）用 `.semi-always-dark`；其内部弹出层需 `getPopupContainer`，否则仍用全局色盘。【官方】

### 10.4 不建议的做法

- 不要全局覆盖 `.semi-button`、`.semi-table` 等类来“统一风格”；优先变量，变量覆盖不到再用局部 className（官方 FAQ 同观点）。
- 不要用 `!important` 抢层级；会破坏暗色与局部模式。
- 不要为了字号/间距引入大量组件级 CSS；这些属于编译期 token，Phase 1 用插件一次解决。

## 11. 未验证项与验证计划

| 项 | 状态 | 验证方式 |
| --- | --- | --- |
| React 19.3.1 + Semi 2.105.2 实际渲染 | 未验证 | 安装后跑 `vite build` + Playwright，覆盖 Modal/Toast/Notification/Tooltip/Dropdown/ImagePreview/DatePicker |
| adapter 在 StrictMode 下的命令式弹层 | 未验证 | 开发态双调用检查，确认无 createRoot 报错与重复弹层 |
| 删除全量 CSS 后的样式完整性 | 未验证 | 逐页截图对比；检查 `--semi-*` 是否由 `base.css` 提供 |
| 主题 CSS 覆盖顺序 | 未验证 | DevTools 计算样式；必要时调整导入顺序或选择器 |
| Vite 8 + `@douyinfe/semi-vite-plugin` | 未验证 | 单独分支安装插件，跑 dev/build；失败则维持 Phase 0 |
| DSM 登录/发布主题包 | 未验证 | 浏览器访问 DSM，确认账号与发布权限；不阻塞 Phase 0 |
| Semi MCP / Skills / reicon | 未可用 | 在允许安装的环境配置后再评估；当前不得声称已调用 |
| 包体积与首屏性能 | 未验证 | 构建分析器 + 真实网络限速；记录 chunk 基线 |

## 12. 参考链接

- 快速开始：<https://semi.design/zh-CN/start/getting-started>
- React 19 适配：<https://semi.design/zh-CN/ecosystem/react19>
- AI Agent MCP/Skills：<https://semi.design/zh-CN/start/mcp-skills>
- 定制主题：<https://semi.design/zh-CN/advanced/customize-theme>
- 暗色模式：<https://semi.design/zh-CN/advanced/dark-mode>
- Design Token：<https://semi.design/zh-CN/basic/tokens>
- 国际化：<https://semi.design/zh-CN/other/locale>
- Tailwind 共存：<https://semi.design/zh-CN/ecosystem/tailwind>
- 更新日志：<https://semi.design/zh-CN/ecosystem/changelog>
- 图标 / DSM：<https://semi.design/zh-CN/basic/icon>、<https://semi.design/dsm/>
- Skills 包：<https://semi.design/skills.zip>
- 默认主题源码：<https://github.com/DouyinFE/semi-design/tree/main/packages/semi-theme-default/scss>
- 组件源码：<https://github.com/DouyinFE/semi-design/tree/main/packages/semi-ui>
- npm：<https://www.npmjs.com/package/@douyinfe/semi-ui>、<https://www.npmjs.com/package/@douyinfe/semi-icons>、<https://www.npmjs.com/package/@douyinfe/semi-mcp>
