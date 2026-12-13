# 组件与交互选型 · 2026-12-13

对标依据是公开文档和源码，没有使用私人账号登录竞品。网盘参考[夸克检索](https://www.quark.cn/documents/help/file-search)、[百度网盘回收规则](https://help.baidu.com/question2?class=233&id=1001994&prod_id=29)、[Google Drive 快捷键](https://support.google.com/drive/answer/2563044?hl=en)、[Dropbox 视图和排序](https://help.dropbox.com/organize/sort-files)、[OneDrive 丢失文件查找](https://support.microsoft.com/en-us/onedrive/find-lost-or-missing-files-in-onedrive)。对应任务是定位、连续整理、撤销和找回。阿里云盘的[协议](https://www.alipan.com/protocol/service)不能代替交互实测。Apple Photos、Google Photos、Synology Photos 和 Immich 的资料与差异见[图库审查](../reviews/photo-workflows.md)。

## Vue 选型

核对 npm 元数据、锁文件、现有实现和浏览器结果。下表是适配判断，未做七套主题的同机性能或屏幕阅读器横评。

|候选|已有能力与代价|决定|
|---|---|---|
|Element Plus 2.14.9、Naive UI 2.45.3|表单、数据表和树较全，前者有固定视觉规范，后者提供主题覆盖。文件与照片共用的窗口布局和多选语义仍须另接|保留为复杂后台表格候选|
|Ant Design Vue 4.2.6、Arco Design Vue 2.59.0|后台页面的交互和视觉完整，需统一覆盖密度、图标、按钮及浮层规则|不并行引入第二套视觉系统|
|PrimeVue 5.0.6|无样式模式可保留自有主题，替换现有交互需要同步迁移弹层、主题和焦点，分发许可需按包核对|本次未引入|
|shadcn-vue 2.9.0|适合 Tailwind，生成组件源码后由项目跟进上游变化|直接维护小规模业务封装|
|[Reka UI](https://www.reka-ui.com/) 2.12.0，MIT|无默认皮肤，Dialog、AlertDialog、菜单和 Checkbox 可接入已有样式，提供焦点及键盘基础，需自行处理媒体网格和触控|Web 主体系，已实装并用 Chrome 复查|

- [TanStack Virtual](https://tanstack.com/virtual/latest/docs/introduction) 与 Query、VueUse、Lucide Vue 已接入。相比 vue-virtual-scroller，当前网格更需要显式行偏移来计算框选命中。Selecto 基于目标元素，DragSelect 还需评估 GPL-3.0 分发义务。二者都不能直接表示未挂载成员，保留几何命中和服务端选择。SortableJS 适合实体节点排序，不直接解决跨页排序和版本冲突。
- Uppy 可作为队列界面候选，tus 协议与现有逐块摘要、偏移确认及 iPhone 提交契约不直接兼容，保留现有协议。PhotoSwipe 尚未接管图库，需先验证虚拟窗口、实况双资源、详情编辑和恢复焦点。视频使用 Video.js 8，文档使用 PDF.js worker，均按需加载。Playwright 与 Vitest 覆盖浏览器、摘要和模型。
- [Nextcloud 文件列表](https://github.com/nextcloud/server/blob/master/apps/files/src/views/FilesList.vue) 将筛选和虚拟列表分开，依赖其应用壳和文件模型，文件标明 AGPL-3.0-or-later。[Seahub 目录视图](https://github.com/haiwen/seahub/blob/master/frontend/src/features/library-view/dir-list-view/dirent-list-view.js) 通过 React、事件总线及专用 API 传递选中项，[仓库许可证](https://github.com/haiwen/seahub/blob/master/LICENSE.txt) 为 Apache-2.0。Immich 的资产与搜索结构见前述图库审查。三者都需要适配身份、对象归属和版本语义，本次只借鉴交互和职责划分，未复制源码或引入额外服务。
- npm audit --omit=dev 本次为零告警。锁文件是实际依赖版本依据。未完成全依赖许可证清单、跨浏览器和读屏审查。
