# REST API 契约草案

**已确认**　两个客户端共享版本化 REST API，业务资源均需认证授权。下列为建议，按开发阶段通过 OpenAPI 和契约测试固定。

## 通用规则

- `/api/v1`，JSON 字段用 snake_case，ID 为不透明字符串，时间为 RFC 3339 UTC，大小和偏移为非负整数字节。新增可选字段保持兼容，破坏性变化升主版本。客户端忽略未知可选字段，保留未知媒体角色。
- 列表接受 `limit`（建议默认 50，上限 200）、`cursor`、白名单 `sort` 和筛选项，返回 `items` 与可空 `next_cursor`。游标绑定主体、筛选、排序及末项排序值和 ID。同值按 ID 稳定排序，变更期间允许刷新重查，不用普通分页结果推断来源删除。
- 错误示例 `{"error":{"code":"offset_conflict","message":"上传位置已变化","details":{"offset":4096},"request_id":"…"}}`。客户端按 code 处理。统一映射框架校验错误，不回显输入或内部路径。401 重新认证，403 无操作权，404 不存在或不可见，409 状态冲突，412 版本过期，413 超限，422 参数或摘要错误，429 限流，507 空间不足。
- 修改既有对象带 `If-Match` 对应 revision。创建、复制、批量及完成请求带 `Idempotency-Key`，按主体和操作保存请求指纹与业务结果，同键异参返回 409。成功记录和写入同事务提交。批次 ID 和上传 ID 另有持久唯一约束。超出幂等保留期先查询状态，禁止盲重建。批量按项返回结果，失败项独立重试。

## 身份和传输安全

- 本机 Web 初始化唯一管理员，普通账号由管理员分配，无默认密码或开放注册。使用成熟库的 [Argon2id](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html) 校验密码，登录限速、失败提示统一。使用系统安全随机源生成凭证。
- Web `POST /sessions` 登录，轮换会话 ID，使用 Secure、HttpOnly、SameSite=Strict 的 host-only Cookie。校验登录来源，后续写请求校验 Origin 和 CSRF Token，默认同源。`DELETE /sessions/current` 立即撤销。见 [OWASP 会话管理](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)。
- iPhone `POST /device-sessions` 获取设备绑定的短期 Bearer 和可轮换刷新凭证，`POST /device-sessions/refresh` 更新。刷新凭证存 Keychain，可按设备撤销。后台任务遇 401 暂停，恢复授权后查询偏移。禁止凭证出现在 URL、日志或浏览器持久存储。
- 局域网使用受客户端信任且主机名匹配的 HTTPS，禁止关闭证书校验。仅本机开发允许回环 HTTP。密钥放系统密钥串或仓库外受限配置，日志只记请求 ID、操作、耗时、状态和脱敏错误，过滤请求体、凭证、原名及位置数据。
- 每次读取、Range、预览、任务查询和批量子项都校验主体与目标。校验名称、实际大小、格式与解码预算。任意文档默认附件下载并使用 nosniff，禁止直接执行或同源渲染用户 HTML/SVG。预览仅开放允许的格式，限制像素、时长、进程权限和输出，禁用媒体解析器外部网络访问。见 [OWASP 上传指南](https://cheatsheetseries.owasp.org/cheatsheets/File_Upload_Cheat_Sheet.html)。

## 资源和操作

| 路径 | 操作 |
| --- | --- |
| `GET /health`、`GET /status` | 公开最小存活信号，登录后查看容量、健康、最近独立备份及验证结果 |
| `/nodes`、`/nodes/{id}` | GET 列表或详情，按 parent_id 或 q 查询；POST 建目录，PATCH 改名或移动，DELETE 移入回收站 |
| `/nodes/{id}/copies`、`/node-actions` | POST 复制或批量操作，目录复制生成新树并复用原件 |
| `/trash`、`/trash/{id}/restore`、`/trash/{id}` | GET 列表、POST 恢复、DELETE 确认永久删除 |
| `/assets`、`/album-folders`、`/albums` | GET 时间轴和树，云端集合支持 POST、PATCH、DELETE，非空文件夹删除返回冲突 |
| `/albums/{id}/assets/{asset_id}` | PUT 加入或改序，DELETE 移除成员 |
| `/backup-state`、`/backup-batches`、`/backup-batches/{id}` | GET 来源进度、POST 清单、GET 批次结果；POST 子路径 `/complete` 发布，设备身份须匹配来源 |
| `/nodes/{id}/content`、`/asset-resources/{id}/content` | GET 原件；节点和资产另有 `/preview` 子路径，生成中返回 202 |

## 上传和下载

1. `POST /uploads` 指定目标（父目录和名称，或批次资源槽）、size、可选 sha256，返回 id、offset、max_chunk_size、expires_at。允许 GET 列表恢复传输面板。
2. `PATCH /uploads/{id}` 使用 application/octet-stream、Upload-Offset、Content-Length、Upload-Checksum（SHA-256 十六进制）。按序接收，成功返回 204 与新 Upload-Offset。偏移不符返回 409 和权威位置，校验失败不推进。响应丢失先 `GET /uploads/{id}` 查状态，过期返回 410 后重新建会话。DELETE 取消未发布任务。
3. `POST /uploads/{id}/complete` 必须提供客户端独立计算的整件 sha256（含空文件，创建时已提供可省略），按[存储协议](storage-design.md)校验发布，返回文件或暂存资源 ID、大小和摘要。媒体批次还须单独完成。断网、429 和临时 5xx 有界退避并遵守 Retry-After。507 等待释放空间。
4. 下载流式返回 200，支持单段 Range、206 和 Content-Range，不可满足返回 416。使用强 ETag 与 If-Range，版本变化收到 200 时丢弃旧片段。完成后比对原件摘要。

**待定**　分块上限、会话和幂等结果有效期、证书签发与轮换方式。

## 0003 身份接口实装

Web 登录 JSON 含 username 和 password，Origin 必须与 PC_HOST、PC_PORT 完全对应。登录或 GET /sessions/current 取得 csrf_token，写入使用 X-CSRF-Token。会话 12 小时，Cookie 仅在本机 HTTP 开发模式省略 Secure。每个规范用户名每分钟最多五次失败，全局最多六十次，重启重置。设备 POST /device-sessions 使用 username、password、label 登记新 ID，返回 device_id、access_token、refresh_token、expires_in。刷新提交 device_id 和 refresh_token，旧令牌立即失效。访问有效 15 分钟，刷新有效 30 天。Web GET /device-sessions 列出设备，DELETE /device-sessions/{device} 撤销。两端均可 DELETE /sessions/current。设备重新授权接续原身份尚待实现。

## 0004 目录接口实装

GET /nodes 无参数读取当前账户根，返回 root_id。sort 支持 name、created、size 升序，q 在整个可见树内查找。分页以排序值和 ID 排序，游标定位上一项并重查其排序值，条目消失或条件改变返回 409，目录变动后应刷新。POST /nodes 及 POST /nodes/{id}/copies 传 parent_id 和 name，带 Idempotency-Key。复制、PATCH、DELETE 和 POST 恢复使用十进制 If-Match。修改仅提交有变化的 name 或 parent_id。GET /trash 查看已回收顶点。

## S3C 传输实现

上传创建传 parent_id、name、size、可选 sha256，返回字段见上传草案。有效 24 小时，最大块 4 MiB。完成提交 JSON 对象，先前未给摘要则含 sha256。同键绑定同一上传与参数，完成结果由上传记录与引用同事务提交。冲突时 POST /uploads/{id}/retarget 传新 parent_id、name，转入 publishing，可再次 complete 或由重启对账完成。上传按 Web 或登记设备隔离。GET /status 的 backup 为 null 表示未验证。下载支持单段范围和 If-Range。

## S3D 批量与永久删除

POST /node-actions 使用 Idempotency-Key，items 数组 1–100 项，每项包含 node、revision、action（copy、move、trash、restore），复制和移动带 destination（parent_id、name）。结果按 index、status、成功时 node 返回。重发原批次跳过已成功项，修改参数需换键。永久删除先 GET /trash/{id}/scope，展示 count 后经用户确认将 confirmation 置于 Confirm-Deletion 请求头 DELETE /trash/{id}，两次均带相同 If-Match。包含独立回收的子项时拒绝，先单独处理或恢复父目录。

## S3 预览和契约

登录后 GET /api/v1/openapi.json 查看路由、参数和请求模型，返回体细节以本页及测试为准。POST、PUT、PATCH 要求 Content-Length，最大 4 MiB。GET /nodes/{id}/preview 首次请求领取任务，202 按 Retry-After 轮询，200 为不含原始元数据的 JPEG，415 表示不能预览。开发版限静态 PNG/JPEG，输入 64 MiB、2400 万像素以内，输出最长边 1600，失败仍可下载。

## 0006 相册接口

- 设备 POST /backup-batches，字段见 OpenAPI Manifest 与 server-go/photos_test.go。epoch 为图库世代，batch_id 为客户端重试键，base_sequence 为最近发布序号。access、assets_enumerated、enumerated、final_page、unread、failures 必填，分别代表授权、独立资产枚举、集合枚举、整轮末页、整轮未读与失败累计数。仅完整授权、两种枚举结束、末页无遗留错误且发布成功才有 coverage_complete。客户端仍须核对整轮所有批次。任何省略都不表示删除。
- 响应 id 为服务端批次 ID。POST /backup-batches/{id}/slots/{slot} 带 Idempotency-Key 得到上传会话，沿用 PATCH 与 complete，返回 resource_id。全部补齐后 POST /backup-batches/{id}/complete。GET /backup-batches/{id} 返回清单与状态，GET /backup-state?epoch=… 获取进度。按客户端批次 ID 重发相同清单可取回服务器 ID。
- GET /assets 支持 album、cursor、limit。GET /assets/{id} 取版本资源与成员，PATCH favorite 修改云端收藏。GET /asset-resources/{id}/content 下载，资源和资产均有 /preview。JPEG、PNG、可解码的静态 HEIF 生成 JPEG。支持的 MOV、MP4 生成至多 60 秒、约 32 MiB 的 MP4 片段。预览 202 稍后查询，415 下载原件。
- GET /albums、/album-folders 读取集合。云端 POST 和 PATCH 传 title、parent、position，DELETE 删除。PUT /albums/{id}/assets/{asset} 传 position，DELETE 移出。修改携带 If-Match，集合创建带 Idempotency-Key。POST /nodes/{id}/import 同时携带两者，202 原键重试。导入的拍摄时间未知。
- 集合和成员的 position 可省略，显式值限 0 至 2147483647，越界返回 422。新建云端相册和文件夹共享同一父目录的顺序，省略时追加到同层末尾。加入成员时省略则追加到相册末尾。空列表从 0 开始，已有最大位置达到上限时自动追加返回 409，可先显式改序。PATCH 集合省略位置时保留原位置。

## 0007 维护状态

GET /status 返回 free、total、low_space、storage_issues、backup 和 scans。普通用户的 backup 固定为 null，管理员的 backup 为 null 表示无本地校验记录，same_volume 只表示卷号比较结果，不证明介质独立。scans 是已发布批次的状态，不能作为手机全库完成证明。设备恢复使用离线 relink 和已有 /device-sessions/refresh，详见[恢复手册](recovery.md)。

## 0008 用户管理

- GET /setup 返回 required 和 local。仅本机空库可通过同源 POST /setup 提交 password。管理员名固定为 admin，成功 204，重复设置 409。无注册端点。
- 登录及 GET /sessions/current 返回 owner、username、role、csrf_token。旧客户端省略 username 时仅匹配 admin。用户名去除首尾空白后为 1–64 个字符，不含控制字符，按 NFC 和大小写折叠判重。新密码为 12–256 个字符，不能全为空格。
- GET /admin/users 返回 items，条目只含 id、username、role、enabled。POST /admin/users 提交 username、password 创建普通用户。PATCH /admin/users/{id} 单独提交 enabled 或 password 启停或重置普通用户。仅管理员的浏览器会话可用，写入检查 Origin 和 CSRF。管理权限不授予跨用户业务读取能力。
- PUT /account/password 提交 current_password 和 password 修改本人密码。改密、重置或停用账号会原子撤销该用户所有会话及刷新令牌，启用不会恢复旧凭证。

## 云端相册扩展 · v1.2.0

沿用 /api/v1、登录态、Web CSRF、设备 Bearer 与统一错误。下列新增 POST 均要求 Idempotency-Key。集合和单项 PATCH、DELETE 及复制用 If-Match。批量命令使用请求体中的版本。

|接口|语义|
|---|---|
|POST /asset-uploads|传 name、size、kind（photo 或 video）、可选 sha256，复用 uploads/{id} 的分块与 complete。完成返回 asset_id。手机多资源继续走 backup-batches。|
|GET /albums、/album-folders|可选 q 子串搜索。GET /albums/{id} 返回详情，asset_count 含视频，video_count 仅独立视频，byte_count 为当前版本原件总字节数，cover 是可空资产 ID。文件夹详情不统计成员。|
|POST /albums/{id}/copies|传 title，复制可见成员及顺序到独立的根相册，支持只读来源。|
|DELETE /albums/{id}/cover|恢复自动封面，204。|
|PATCH /albums/{id}、/album-folders/{id}|传 title、parent 与可选 position。parent 必须是云端文件夹或 null；相册不能作为父级。移动后按目标同层位置顺延冲突项。任何父链环返回 409。|
|DELETE /album-folders/{id}|仅允许空文件夹。仍有子文件夹或相册时返回 409，客户端须先移走或删除子项；任何情况都不删除照片资产。|
|GET /assets|trash=1 查回收站，不可与 album 同用。favorite=1 筛选收藏。trashed 为 Unix 秒，正常为 0。回收站只允许预览，原件需先恢复。|
|PATCH /assets/{id}|单次提交 favorite 布尔值或 caption 字符串，说明最多 2048 个字符，空串清除。|
|GET /backup-state|已有批次时附 excluded 数组，每项含本来源应跳过的 local_id。完整授权下可以分批明确解绑来源成员，来源资产或集合的移除仍要求覆盖完整。|

POST /photo-actions 原子执行，传 action 和 items（1–500 项，每项含唯一 id 与 revision），返回 count。与网盘的逐项结果不同，任一失败整批回滚。重复使用同一键与相同内容返回原结果，同键异参 409，版本过期 412 需刷新。

- favorite、unfavorite、trash、restore、purge 作用于资产。trash 从所有相册视图隐藏并保留成员和顺序，restore 重新显示尚存关联。purge 仅接受回收站资产，清除所有版本和资源，并推进所有曾包含该资产的相册版本。仍被网盘、未发布批次、历史版本或其他资产引用的物理对象保留。
- add、remove、order、cover 需要 album 和相册 revision。add 跳过已有成员，remove 仅解绑，order 另传从 0 起的 position，cover 只接受一个当前成员。
- move 还需要 target 和 target_revision。目标已有成员时保留其原位置，源相册解除关联。示意请求如下。

业务元数据只允许收藏和说明（caption）。拍摄时间、定位、原始文件名、资源角色和摘要来自设备清单，保持只读，后续备份可更新来源字段；说明不会写回原件，也不随来源批次被覆盖。需要校正拍摄时间等来源字段时暂不提供隐式改写，避免破坏来源映射。

```json
{"action":"move","album":"a","revision":4,"target":"b","target_revision":7,"items":[{"id":"photo","revision":3}]}
```

### v1 图库检索
GET /assets 保留原参数，新增 q（当前版本文件名或说明，ASCII 忽略大小写）、kind（photo/video/live/raw）、from 和 until（UTC 整秒 Z，左闭右开，未知拍摄时间不匹配）、sort=asc 反转当前顺序（时间轴未知时间排在最前，默认倒序末尾）、unfiled=1（无自建相册成员）、source（精确来源）、extension（不带点）、min_bytes（当前版本总字节）、duplicates=1（同一账户在库资产有相同类型及完整角色、摘要、大小多重集，不能与回收站组合）。所有条件取交集，改变条件清空游标。GET /photo-usage 返回 items，按 source 和 kind 列出 label、assets、bytes。仅计当前在库逻辑资源，不表示物理占用或可回收空间。

### 0010 的 v1 增量

- GET /assets 返回 hidden、archived 整数标志，original_taken 是最新来源时间，adjusted_taken 是云端覆盖，taken 为有效展示时间。日期过滤与排序使用有效时间。GET /assets/{id} 同义。
- 默认时间轴排除隐藏和归档。归档保留在相册、收藏、文件名或说明检索、来源和判重结果。archived=1 单查归档，hidden=1 只看隐藏，可叠加归档。隐藏项不计入相册数量、封面、可见成员复制和容量面板。回收站保留两个状态，恢复后仍生效。隐藏不阻断已授权的按 ID 访问。
- POST /photo-actions 增加 archive、unarchive、hide、unhide、set_taken、reset_taken。set_taken 传顶层 taken（RFC3339），所选项统一设为同一时刻，reset_taken 恢复来源值。沿用 500 项上限、版本前置条件和幂等键。不更改原件、EXIF、来源相册或手机图库。旧服务无法理解新增命令，先升级服务端。

- POST /photo-actions 的 create_album 传 title 和 items，在根目录建云端相册并按提交顺序追加成员，返回 album（ID）和 count。任一项过期或不存在则创建与加入同时回滚。
- GET /assets 增加 subtype（screenshot、panorama、burst，只匹配 JSON 布尔真）、min_pixels（正整数，宽乘高）、near（纬度,经度，两轴各 ±0.1°，支持跨日期变更线）。无位置或尺寸的资产不匹配对应条件。坐标窗口不等价于地名检索或固定距离半径。手机上传 metadata 增加同名布尔字段，不上传连拍标识。旧资产不触发强制重新上传。

### 声明式批量选择

`GET /photo-selection` 与 `POST /photo-selection` 共用同一批查询参数作为作用域：`album`、`q`、`kind`、`subtype`、`source`、`near`、`min_bytes`、`min_pixels`、`extension`、`from`、`until`、`trash`、`favorite`、`hidden`、`archived`、`duplicates`、`unfiled`、`sort`。选择本身通过 `sel` 传 JSON 文本，或 `POST` 请求体的 `selection` 字段传同一结构。

```json
{"all":true,"plus":[{"lo":"2021-01-01T00:00:00-07:00","hi":"2024-06-01T12:00:00-07:00"},{"from":1640995200,"to":1672531200}],"minus":[{"id":"abc"}]}
```

- `all` 表示作用域内全选；`plus` 与 `minus` 各最多 2000 条，三种条件互斥：`{id}` 单个资产、`{lo,hi}` 顺序键闭区间、`{from,to}` 拍摄时间半开区间（UTC 整秒）。`lo`/`hi` 显式为空串表示区间端点是空顺序键，用于没有拍摄时间的资产；缺字段与空串含义不同，混填或 `lo>hi` 返回 422。
- `GET` 返回 `{count,snapshot}`。`snapshot` 是作用域成员数与 revision 合计的 SHA-256，不含选择。
- `POST` 请求体 `{action,count,snapshot,selection|exclude}`，动作同 `/photo-actions` 的批量集合，另加 add 与 remove（需 `target`/`target_revision` 或 `album`）。提交时先比 `snapshot` 再比 `count`，不匹配返回 412 要求重新统计；事务内物化选择后执行单条更新，影响行数不符即回滚。支持 `Idempotency-Key`。
- 旧客户端提交 `exclude` 数组且不带 `selection` 时按「全选减去排除项」解释，保持 v1 兼容；新客户端应提交 `selection`。
- `GET /photo-selection/export` 用同一 `sel` 流式返回 zip，单次上限 200000 项，重名文件加序号后缀，单文件流式写入不占内存。
- `GET /assets` 增加 `order_key`（时间轴为有效时间文本，相册为 10 位位置）与 `seek`（按 `order_key` 定位一页，不返回该键之前的数据，配合 `sort` 决定方向）。`seek` 与 `cursor` 互斥，相册内不支持。

## v1.3.0 增量契约 · 2026-12-13

沿用 /api/v1 和既有会话，字段与方法见 [OpenAPI](../server-go/openapi.json)。先升级服务再更新客户端。

- GET assets 的 precise=1 使用时间与 ID 组成的精确键（时间!ID），避免同秒资产误选。相册位置、回收时间按各自列表顺序解释。photo-selection 支持 inverted 取补集，旧版全选加 exclude 仍可用。GET 返回 count 和 snapshot，回收站额外返回 bytes。POST 在事务内核对范围和版本，冲突 412 时重新统计并要求再次确认。新增 create_album 配 title、set_taken 配 taken、reset_taken。移出相册仅解除关联，trash 才进入照片回收站。
- 文件 GET trash/summary 返回 items、nodes、bytes。POST trash/restore-all 返回 restored 和 failed，同名冲突保留。GET trash/purge-scope 配 DELETE trash；选中部分时 POST trash/scope 配 POST trash/purge（最多 500 个根）。预检返回 count、bytes、confirmation，执行时用 Confirm-Deletion 回传，范围变化拒绝执行。容量是逻辑字节，共享内容可能仍被引用。
- GET node-export 用重复 id 打包可见文件（最多 10000 个，同时受 URL 长度限制）。预览采用私有缓存和 ETag 重验，客户端退出清除会话数据。
