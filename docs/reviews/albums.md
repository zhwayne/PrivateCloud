# 云端相册与资产管理复查 · 2026-12-13

范围：补充任务第 1–8 节。以既有 `collection`/`member` 与版本化资产为基础扩展，不另建相册系统。未使用真实用户数据；破坏性场景均在临时 Go 根和新建模拟器内执行。

## 设计与实现

- **数据模型**：`asset.trashed`（0 可见、正数回收站时间、-1 永久删除标记）、`asset.caption`、`album_cover(album,asset)` 复合外键、回收站与成员顺序索引。Alembic `0009` 与 Go 离线迁移读取 `schema.sql` 同一段 DDL；旧库新增列默认可见、空说明，不移动原件。
- **组织关系**：相册是逻辑成员关系。同一资产可属于多个相册，原件与资源行不复制。删除相册或移出成员只影响 `member`；删除文件夹要求先清空，服务端不递归删除。父链更新后统一做环检测，失败整笔回滚。
- **来源与云端**：来源树 `source=device:epoch` 只读，云端集合 `source=cloud:owner` 由用户独立编辑。复制来源相册只复制可见成员与顺序。增量批次只写来源集合；已永久删除的来源标识通过 `backup-state.excluded` 跳过，旧客户端上传不会复活回收站或永久删除状态。
- **回收站**：`trash` 从所有相册视图隐藏并保留成员与顺序，`restore` 重新显示尚存成员；`purge` 清除全部版本、成员和封面，并推进所有受影响相册版本。永久删除前检查未发布同源批次资源槽及网盘、其他资产和旧版本引用；物理对象在事务提交后由存储层清理，中断由启动对账继续。
- **并发与幂等**：集合 PATCH/DELETE 与复制使用 `If-Match`，批量命令在请求体内逐项校验资产版本和相册版本，任一冲突整批回滚。新增 POST 使用 `Idempotency-Key`，重复键返回原结果，同键异参 409。Web 与设备会话并发修改返回 412，不静默覆盖。
- **客户端**：Web 补齐文件夹层级、移动、排序、封面、成员批量、直传、搜索和回收站，并明确提示非空文件夹的处理方式。iPhone 使用 UIKit 实现相册树、创建/重命名/移动/删除、搜索、批量成员与封面、回收站、多资源下载与 Live Photo 播放；来源集合只读，云端集合才显示编辑操作。

## 验证证据

|项目|命令|结果|
|---|---|---|
|Alembic 0009 升级、回退保护、外键|`uv run --with alembic python -B migrations/check.py`|通过（内存库，0008→0009→0008→0009）|
|Go 静态检查、全量测试、竞态|`gofmt -l .`、`go vet ./...`、`CGO_ENABLED=0 go test -count=1 ./...`、`go test -race -count=1 ./...`|通过，27 个顶层测试|
|升级、离线和恢复回归|`go test -run 'TestUpgradeRollback\|TestOfflineRestore\|TestLegacyAdministrator'`|通过|
|Web 类型检查、构建、单元|`npm run build`、`npm test`|通过，3 项单元|
|Web 浏览器|`npx playwright test`|9 项通过，含嵌套文件夹、批量加入、封面、非空文件夹提示、回收站和直传|
|iPhone 单元与界面|`python3 ios/verify.py`|16 XCTest + 2 XCUITest 通过；新增 `album-selection`、`album-trash` 截图|

验收矩阵对应：一图多相册与删除相册保留资产见 `TestCloudAlbumActions`；移出不影响其他相册与共享物理资源见同测试；多层创建、跨层移动与循环防护见 `TestDeepFolderMove`、`TestAlbumCycleAndStaleRevision`；封面失效与回收站状态见 `TestAlbumStatsFolderAndCover`；删除、恢复、永久删除、Live Photo 多资源见 `TestBatchHistory`、`TestDirectMedia`；跨端并发见 `TestConcurrentPhotoActions`；云端修改后增量备份与来源移除见 `TestBatchHistory`；迁移前后完整性见 Alembic 检查和迁移后业务用例。

## 本轮发现并修复

- 永久删除成员后相册版本未推进，其他客户端会保留旧数量和封面；现于删除成员前推进所有受影响相册版本，并补封面级联断言。
- 相册详情缺少原件总量；新增 `byte_count`（仅详情计算，避免列表逐相册扫描）。
- 非空文件夹删除只返回通用 409；Web 与 iPhone 先提示子项数量与不删除照片的语义，服务端继续以 409 兜底。
- 补充永久删除等待未发布批次资源槽的测试，确认失败事务回滚后可用同一资产版本重试。

## 未验证与风险

- 未在真机、真实个人图库、万项相册或 4 GiB 资源上压测；相册列表的成员计数和封面子查询随成员数线性增长，真实延迟未知。
- 相册回收站为账户级，不按相册分区；业务元数据只开放收藏和说明，拍摄时间等来源字段只读。
- 未验证 iOS 16.6 运行时、HEIC/RAW/ProRAW 真实解码与系统写回；模拟器截图不能替代真机与独立介质验收。
- 未在目标 Mac 执行 0009 生产规模迁移与回退演练。回退必须使用升级前完整快照，禁止仅改版本号。
- 来源收藏不在批次清单内，云端收藏独立保存；更换世代或重新登录仍可能重新导入同一照片。
