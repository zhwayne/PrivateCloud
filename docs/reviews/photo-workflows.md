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
