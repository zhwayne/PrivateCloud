# React Web 客户端 API 契约参考

**依据**　2026-12-13 的只读源码：`server-go`（Go 服务端，schema 0011，OpenAPI 1.3.0）、`server-go/openapi.json`、`docs/api-design.md`、`docs/storage-design.md`、`docs/album-design.md`、`docs/web-react-rebuild.md`，以及现有 Web/iOS 客户端调用。未启动服务、未运行测试，结论以代码和现有测试断言为准。

**权威顺序**　Go 实现 > `openapi.json` > `api-design.md`。OpenAPI 大量响应只写 `Successful Response`，响应字段以 handler 实际返回为准；两者冲突处集中在第 8 节。`docs/web-react-rebuild.md` 第 18 节写“Python + FastAPI”已过期，当前实际是 Go 单服务，但 OpenAPI 的 operationId 仍保留旧生成器痕迹。

**接入前提**　所有 API 在 `/api/v1`；同源部署，服务端不发 CORS。当前 Go 进程把 `../web/dist` 作为静态目录：真实文件优先，其余非 `/api` 的 GET 回退 `index.html`，未知 `/api` GET 返回 JSON 404；React 构建需放到该目录或调整部署参数。Cookie 为 host-only、SameSite=Strict，开发环境不能用 `localhost:5173` 直连 `127.0.0.1:8000`；必须同源代理，且代理要改写 `Origin` 为服务端配置的 origin（见 2.2）。

## 1. 认证与会话

### 1.1 端点总表

| 方法与路径 | 请求 | 成功 | 失败与约束 |
| --- | --- | --- | --- |
| `GET /health` | 无，公开 | 200 `{"status":"ok"}` | 无认证 |
| `GET /status` | 无，需认证 | 200 `Status`（见 3.0） | 401；普通用户 `backup` 恒为 `null` |
| `GET /setup` | 无，公开 | 200 `{required:boolean, local:boolean}` | `local` 取配置 origin 是否为数字回环 IP |
| `POST /setup` | 仅 `{"password"}`，body 必须恰好 1 个键 | 204 | 403 非回环/来源不符/带 Authorization；409 已有账户；422 密码不合规或多余字段 |
| `POST /sessions` | `{"username"?, "password"}` | 200 `Session`，`Set-Cookie: pc_session` | 401 凭证错误/停用；403 Origin/带 Authorization；422；429 |
| `GET /sessions/current` | 无 | 200 `Session` | 仅浏览器会话；设备 Bearer 403；401 |
| `DELETE /sessions/current` | 无 | 204 | 浏览器 Cookie 会话需 Origin+CSRF；设备 Bearer 可直接撤销自己 |
| `POST /device-sessions` | `{"username"?, "password", "label"}` | 200 `{device_id,access_token,refresh_token,expires_in:900}` | 必须无 Origin、无 Cookie、无 Authorization，否则 403；401；422；429 |
| `POST /device-sessions/refresh` | `{"device_id","refresh_token"}` | 200 同上，令牌全部轮换 | 无 Origin/Cookie/Authorization；401 无效/过期/停用 |
| `GET /device-sessions` | 无 | 200 `{items:[{device_id,label}]}` | 仅浏览器会话；设备 Bearer 403；`label` 历史数据可为 null |
| `DELETE /device-sessions/{device}` | 无 | 204 | 仅浏览器会话；404 不存在或已撤销 |
| `GET /admin/users` | 无 | 200 `{items:[User]}` | 仅 admin 的浏览器会话；设备 Bearer 403 |
| `POST /admin/users` | 仅 `{"username","password"}` | 200 `User` | admin+浏览器；409 重名；422；不要求 Idempotency-Key（传了也忽略） |
| `PATCH /admin/users/{id}` | 仅 `{"enabled":boolean}` 或 `{"password":string}` | 200 `User` | admin+浏览器；只能改 `user` 角色；403/404/422；停用或重置密码原子撤销该用户全部会话 |
| `PUT /account/password` | 仅 `{"current_password","password"}` | 204 | 仅浏览器会话；旧密码错 403；422；成功后撤销本人全部会话 |
| `GET /api/v1/openapi.json` | 无 | 200 OpenAPI JSON | 需认证（不在 OpenAPI 的 paths 内） |

### 1.2 凭证、Cookie 与 CSRF

- Web 登录成功后服务端写 `pc_session=<43 字符 base64url>`：`Path=/`、`MaxAge=43200`（12 小时）、`HttpOnly`、`SameSite=Strict`、无 `Domain`；仅当配置 origin 以 `https:` 开头时加 `Secure`（`server-go/http.go:135`）。
- 登录会轮换：若请求已带旧 Cookie，旧 token 先被撤销，再插入新 token。允许多浏览器同时登录；改密/停用会全部撤销。
- 设备 token 是 Bearer，access 15 分钟（900 秒），refresh 30 天；refresh 时旧 access 与旧 refresh 立即失效。设备登录/刷新要求请求完全没有 `Origin`、`Cookie`、`Authorization` 头。
- 写请求（非 GET/HEAD）使用 Cookie 时，必须同时满足：`Origin` 恰好一个值且等于服务端配置 origin；`X-CSRF-Token` 等于 `sha256("csrf:"+原始 session token)` 的 64 位小写十六进制。二者任一失败 403（`http.go:52-54,62-80`）。
- 同时带 `pc_session` 和 `Authorization` 一律 403；`Authorization` 必须是单个 `Bearer <token>`。
- 登录与 `POST /setup` 不需要 CSRF 头。Web 登录额外校验 Origin；setup 还校验本机回环且无 Authorization。设备接口只校验“没有 Origin/Cookie”。
- `POST /sessions` 省略 `username` 时只按 `admin` 匹配，这是旧客户端兼容路径；新客户端应显式提交。
- 401 不返回 `WWW-Authenticate`，不自动跳转。Web 收到 401 应结束本地会话并重新登录；设备应先 refresh，refresh 401 才判定失效。
- Cookie 主机名必须与配置的 `PC_HOST` 一致；`localhost` 与 `127.0.0.1` 不互通。`GET /setup` 的 `local` 只认 `127.0.0.1`/`::1` 这类数字回环 IP，`localhost` 会显示 false。

### 1.3 登录限速

- 以 NFC + casefold 后的用户名计数：同一用户名每分钟最多 5 次失败；全局每分钟最多 60 次失败。超限直接 429，并带 `Retry-After: 60`，此检查发生在密码校验之前。
- 仅统计失败，成功不清零；计数在内存中，进程重启即清零；刷新设备令牌不受限速。
- 用户名登录时去首尾空白后 1–64 字符；设备 `label` 1–80 字符；密码最多 256 字符。登录不校验“密码非空”，空密码必然 401。
- admin 创建用户时用户名 1–64、不能含控制字符、按 NFC+casefold 判重；新密码 12–256 字符且不能全为空白（`passwordHash`，`server-go/init.go:79-84`）。

### 1.4 初始化与账户边界

- `GET /setup` 公开，`required` 表示 `account` 表为空；`local` 由服务端配置 origin 判断，不是客户端 IP。
- `POST /setup` 只在空库、本机回环入口、Origin 正确且无 Authorization 时可用；body 必须恰好一个键 `password`。成功后创建唯一 `admin` 并返回 204，重复设置 409。
- 管理员接口只能得到 `id/username/role/enabled`。管理员不能跨用户读取文件、照片或批次；所有业务查询按 `owner` 隔离。
- 修改本人密码成功后，当前 Cookie 立即失效，必须重新登录。

## 2. 统一约定

### 2.1 错误结构

所有错误（含 404/405/411/413）都是：

```json
{"error":{"code":"invalid_request","message":"参数错误","details":{},"request_id":"<32位hex>"}}
```

`X-Request-ID` 响应头与 `request_id` 相同。`message` 按状态固定为中文，不随具体业务变化；客户端应按 `code`/状态处理，不解析 message。`details` 目前通常为 `{}`，仅上传偏移冲突为 `{"offset":<服务端当前偏移>}`。

| 状态 | 默认 code | 说明 |
| --- | --- | --- |
| 401 | `unauthorized` | 无/无效/过期/撤销的凭证，或 Cookie/Bearer 类型不匹配 |
| 403 | `forbidden` | Origin/CSRF、角色、设备/浏览器限制、非云端集合编辑 |
| 404 | `not_found` | 不存在、不可见、已进回收站、跨上下文访问 |
| 405 | `method_not_allowed` | 路径存在但方法不支持 |
| 409 | `conflict` | 重名、状态冲突、游标过期、位置耗尽、SQLite 约束 |
| 410 | `expired` | 上传会话过期 |
| 411 | `request_failed` | 无 Content-Length（chunked） |
| 412 | `stale` | If-Match/Confirm-Deletion/snapshot/count 已变化 |
| 413 | `too_large` | 请求体 >4 MiB，或上传块超过剩余/上限 |
| 415 | `unsupported_media` | 预览失败/格式不支持；上传 PATCH 的 Content-Type 不是 octet-stream |
| 416 | `invalid_range` | 单段 Range 无效或文件为空 |
| 422 | `invalid_request` | 参数、类型、名称、body 形状不合法 |
| 429 | `rate_limited` | 登录限速 |
| 500 | `internal_error` | 未捕获错误（含数据库 busy 超时等） |
| 507 | `no_space` | 磁盘剩余不足（预留 64 MiB） |

自定义 code：`offset_conflict`（409）、`checksum`（422，块或整件摘要不符）、`incomplete`（422，字节未传完或缺少整件 sha256）。

### 2.2 请求头、大小与来源

- 服务端要求 `ContentLength >= 0`：带 body 的请求必须用 Content-Length，不能 chunked，否则 411；无 body 的 GET/DELETE 为 0 即可，不需要显式写头。浏览器 `fetch` 用 `ReadableStream` 上传会变成 chunked。`Content-Length > 4 MiB`（4,194,304）直接 413。
- JSON 请求必须是对象；空 body（长度 0）视为空对象。声明长度大于 0 时按 JSON 解码，数组、`null`、多个 JSON 值、语法错误均 422。JSON 的 `Content-Type` 不强制检查。
- 例外：`PATCH /uploads/{id}` 不按 JSON 解码，要求 `Content-Type: application/octet-stream`（必须精确，带 charset 也 415），body 为原始字节，长度必须 1–4 MiB。
- 无 CORS 响应头。浏览器必须与 API 同源；Vite 代理必须把 Cookie 所属 host 和 `Origin` 都对齐服务端 origin。只改 `Host`（常见 `changeOrigin` 行为）仍会 403。
- 所有 API 响应默认 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`、`X-Request-ID`；外层还加 CSP：`default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; form-action 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'`。生产页面不能依赖内联脚本或第三方 CDN。
- 局域网 TLS 入口还要求 `Host` 完全等于配置的 `IP:8443`，否则返回 421（无 JSON/请求号）。

### 2.3 Idempotency-Key 与 If-Match

`Idempotency-Key` 为非空字符串，长度 1–128；按 `owner + 上下文（web 或 deviceID）+ 操作 + key` 存 `replay` 表，重放返回首次结果。同 key 不同指纹 409；重放记录没有 TTL，服务端从不清理。指纹由归一化 JSON（键排序、ASCII 转义、分隔符带空格）计算。

**必需**（缺省 422）：`POST /nodes`、`POST /nodes/{id}/copies`、`POST /node-actions`、`POST /trash/restore-all`、`POST /uploads`、`POST /asset-uploads`、`POST /uploads/{id}/complete`、`POST /albums`、`POST /album-folders`、`POST /albums/{id}/copies`、`POST /photo-actions`、`POST /photo-selection`、`POST /backup-batches/{id}/slots/{slot}`、`POST /nodes/{id}/import`（仅当预览已就绪、真正执行时；预览未就绪返回 202 时未校验）。

**不要求/忽略**：登录、setup、设备会话、`POST /admin/users`、改密、所有 PATCH/PUT/DELETE、`POST /trash/scope`、`POST /trash/purge`、`DELETE /trash`、`POST /uploads/{id}/retarget`、备份批次创建/完成。旧 Web 客户端对 `POST /admin/users`、`POST /trash/scope`、`POST /trash/purge` 传的 key 实际无作用。

`If-Match` 是十进制正整数（revision），不是 ETag：不合法、缺失、0、负数、带引号、`1.0` 均 422；不等于当前 revision 则 412。下载响应里的 `"<sha256>"` ETag 不能用于 If-Match。

**要求 If-Match**：`PATCH/DELETE /nodes/{id}`、`POST /nodes/{id}/copies`、`POST /trash/{id}/restore`、`GET /trash/{id}/scope`、`DELETE /trash/{id}`、`POST /nodes/{id}/import`、`PATCH /assets/{id}`、`PATCH/DELETE /albums/{id}`、`PATCH/DELETE /album-folders/{id}`、`DELETE /albums/{id}/cover`、`PUT/DELETE /albums/{id}/assets/{asset}`、`POST /albums/{id}/copies`。

`Confirm-Deletion` 是 64 位十六进制确认令牌，不是布尔值，仅用于三处永久删除：`DELETE /trash`、`POST /trash/purge`、`DELETE /trash/{id}`。令牌绑定即将删除的节点集合（id、blob、revision、trashed）；范围任何变化都 412，必须重新取 scope。

### 2.4 时间、ID、数值

- 常规服务端时间（`created_at`、`trashed_at`、`expires_at`）格式为 `YYYY-MM-DDTHH:MM:SS+00:00`（UTC 秒，字面 `+00:00`，不是 `Z`），由 `stamp` 生成（`server-go/drive.go:22-27`）。备份 `snapshot` 由 `iso(...,"-07:00")` 生成，和下面的资产时间一样带字面 `-07:00`（`operations.go:203`）。
- 资产时间不是上述格式：`taken`、`original_taken`、`adjusted_taken` 由 `iso(t,"-07:00")` 生成，形如 `2024-04-02T12:00:00-07:00`；代码只把字面 `-07:00` 拼到墙上时间后，没有做时区换算。`new Date(taken)` 会按 -07:00 解析而偏移 7 小时。Web 端应把它当作可排序文本（或按前缀当作 UTC 显示）并等待服务端确认；这是当前实现事实，不是文档口径。
- `from`/`until` 只接受严格 UTC、整秒、`Z` 结尾的 RFC 3339，例如 `2024-01-01T00:00:00Z`；带偏移、带小数、`+00:00` 都 422。区间为 `[from, until)`；只给 `until` 时排除无拍摄时间的资产。
- `set_taken` 接受 RFC3339Nano（可带偏移），内部仍按上面的 `-07:00` 文本存储。
- 生成的 ID 为 32 位小写十六进制（节点、上传、资产、集合、设备、资源）；客户端应视为不透明字符串。根目录 ID 等于账户 ID。`local_id` 是来源资产编号，不是云端 asset ID。
- `snapshot`/`confirmation` 是 64 位小写十六进制；节点 `cursor` 是“64 位上下文摘要 + `.` + 节点 ID”，资产 `cursor` 直接是 asset ID。revision/version/position 都是整数，revision 从 1 开始。
- 资产布尔状态在 JSON 里是整数 `0/1`（`favorite`、`archived`、`hidden`、`removed`），不是 bool；`trashed` 是 0 或回收时间戳（永久删除后为 -1，API 不再返回）。

### 2.5 分页与定位

| 接口 | limit | cursor/seek | 语义 |
| --- | --- | --- | --- |
| `GET /nodes` | 1–200，默认 50 | `cursor` 不透明；绑定 owner、trash、parent、q、category、sort | 排序键为“目录优先 + sort + name_key + id”；游标失配/末项不存在 409；`next_cursor` 为 null 表示末页 |
| `GET /trash` | 同上 | 同上 | 只返回 `trashed` 非空的“顶点”，父目录子树里的普通子项不单独出现；`parent_id`/`q`/`category` 被接受但不筛选，却仍参与 cursor 指纹，不要传 |
| `GET /assets` | 1–200，默认 50 | `cursor` 是 asset ID；绑定全部筛选；找不到 409 | 默认按有效拍摄时间倒序；`sort=asc` 反转；`next_cursor` 为 null 结束 |
| `GET /assets` 的 `seek` | 无分页 | 仅当未带 cursor；album 必须为空；≤40 字符 | 直接与排序表达式比较（desc 用 `<`，asc 用 `>`，即不包含等于该键的行）；不校验时间格式，非法值会按文本比较返回不可预期的范围 |
| `GET /photo-selection` | 无 | 拒绝 `limit`/`cursor`（422） | 一次返回 count+snapshot，不分页 |
| `GET /albums`、`GET /album-folders` | 无 | 无 | 返回全部，按 position,id；只有 `q` 子串过滤 |

**cursor 与 seek**：文档写“互斥”，实现并不报错：同时出现时先走 cursor，`seek` 被静默忽略。客户端应只传一个。切换筛选条件必须清空 cursor；节点 cursor 换条件会 409，资产 cursor 若恰好命中新条件则不会报错但会从错误位置继续。`seek` 直接比较排序表达式本身，不能把带 `!id` 的 `order_key` 传给它。

**precise**：只认值 `"1"`。在 `GET /assets` 中它只影响返回的 `order_key`：相册作用域为 `printf('%020d', 9223372036854775807 - position)`，回收站作用域为 `printf('%012d', trashed)`，其余（时间轴）仍为有效拍摄时间文本。相册默认列表是按 position 升序（SQL `-m.position desc`），显式 `sort=asc` 才反转为降序；回收站默认按 trashed 倒序。因此回收站做范围选择必须带 `precise=1`，否则 `order_key` 来自 taken 而列表按 trashed，范围会选错。相册/回收站键与位置/时间值不是同一坐标系，Web 端只应把 `order_key` 当不透明键。时间轴上旧 Web 客户端会在 `order_key` 后追加 `"!"+id`；服务端检测 lo/hi 含 `!` 时改比较 `(时间||'!'||id)`，用于同秒精确边界。

## 3. 端点参考

### 3.0 共享响应对象

```text
Session = {owner, username, role:"admin"|"user", csrf_token}
User = {id, username, role:"admin"|"user", enabled:boolean}
Node = {id, name, parent_id:string|null, kind:"file"|"folder", size:number|null,
        sha256:string|null, revision:number, available:boolean,
        created_at:string, trashed_at:string|null}
NodePage = {items:Node[], next_cursor:string|null, root_id:string}
Status = {free:number, total:number, low_space:boolean, storage_issues:number,
          backup:null|{snapshot,files,same_volume:number,issues:number},
          scans:{device,epoch,sequence,completed,access,failures,unread}[]}
Collection = 原始行 {id,owner,source,local_id,kind,parent,title,position,removed,revision}
             列表附加 asset_count,video_count,cover；相册详情再加 byte_count
Upload = {id,size,offset,max_chunk_size,expires_at,state,sha256,node_id,parent_id,name}
         资产上传额外 kind,asset_id 并删除 node_id；备份槽上传没有 kind，node_id 实为 resource ID
UploadResult = {node_id,size,sha256} 或 {asset_id,size,sha256} 或 {resource_id,size,sha256}
BatchResult = {items:[{index,status,node?}]}   // 失败项没有 node，也没有 error code
PurgeScope = {count,bytes,confirmation}；单节点 scope 只有 {count,confirmation}
```

`Asset`（`GET /assets` 的 item）是数据库行加派生字段，字段精确为：

```text
id, owner, source, local_id, kind:"photo"|"video"|"live"|"raw", version,
metadata:object, taken:string|null, original_taken:string|null,
adjusted_taken:string|null, removed:0|1, favorite:0|1, archived:0|1,
hidden:0|1, trashed:0|number, caption, revision, order_key
```

`GET /assets/{id}` / `PATCH` 返回同一结构，但**没有 `order_key`**；`GET` 额外有 `resources[]` 和 `albums[]`，`PATCH` 没有这两个数组。`resources` 每项：`{id,version,resource_key,name,role,size,sha256,media_type,position,state}`（`state` 是 blob 状态 `ready|missing|deleting`）。`albums` 是相册 ID 数组。

### 3.1 状态与初始化

| 方法与路径 | 说明 |
| --- | --- |
| `GET /status` | `free/total` 为字节；`low_space = free < 1 GiB`；`storage_issues` 为启动对账提示数；`backup` 仅 admin 有值，无记录为 null；`same_volume` 是 0/1 整数；`scans` 是本人每 device+epoch 最新批次。普通用户 `backup` 恒 null，`scans` 仍可见。 |
| `POST /setup` | 见 1.4。 |

### 3.2 节点：列表、详情、增删改、复制、批量

| 方法与路径 | 请求/参数 | 成功 | 约束与错误 |
| --- | --- | --- | --- |
| `GET /nodes` | `parent_id?`（默认根）、`q?`、`category?`（image/video/audio/document/archive/other）、`sort=name/created/newest/size`（默认 name）、`limit=50`（1–200）、`cursor?` | 200 `NodePage` | 父目录不可见/已回收 404；父不是目录 409；sort/limit/category 不合法 422；cursor 失真 409 |
| `GET /nodes/{id}` | 无 | 200 `Node` | 不存在、已回收、父链已回收 404（回收站项不能靠此接口取详情） |
| `POST /nodes` | `{parent_id,name}`；Idempotency-Key | 200 `Node`（新目录） | 名称规则 422；父 404/409；同名 409 |
| `PATCH /nodes/{id}` | `{name?,parent_id?}`；If-Match | 200 `Node` | 根节点、目标在自身子树、重名、目标父不是目录均 409；版本 412；名称 422；404 |
| `DELETE /nodes/{id}` | If-Match | 200 已回收 `Node` | 根 409；已回收/不可见 404；版本 412；只标记顶点，不逐个标记子项 |
| `POST /nodes/{id}/copies` | `{parent_id,name}`；If-Match + Idempotency-Key | 200 新根 `Node` | 递归复制可见子树并共享原件；源内有 blob 非 ready 409；目标在源子树/重名 409；412/404/422 |
| `POST /node-actions` | `{items:[{node,revision,action:copy/move/trash/restore,destination?:{parent_id,name}}]}`；1–100 项；Idempotency-Key | 200 `BatchResult` | 顶层参数不合法 422；每项单独事务，失败项 `status` 为 404/409/412/422，成功项 200；copy/move 必须有 destination；顶层同 key 重放会跳过已成功项，但要求 items 指纹完全相同 |

`sort=newest` 与 `category` 目前只在实现中存在，OpenAPI 未列（见第 8 节）。`q` 或 `category` 非空时，查询切换为全盘递归搜索：忽略 `parent_id`，排除根节点和所有已回收子树，目录优先排序仍保留；目前没有“目录内搜索”参数。`q` 按 NFC+casefold 的 `name_key` 做子串匹配，不去首尾空白；`category` 只对文件按扩展名分类，`other` 为“已知扩展名之外的文件”。`q` 与 `category` 可叠加。`sort=created` 为旧到新，`newest` 为新到旧，`size` 为小到大，均为目录优先。

`PATCH /nodes` 中字段缺省表示保持原值（`name`、`parent_id` 为 null 也保持），不能通过 null 移到根；要回根必须传根 ID。空对象也会推进 revision。复制目录会递归建新节点、复用原 blob，不复制回收站子项；目标目录必须是可见目录。

回收站列表只显示被显式回收的顶点，父目录被回收后其子项仍为 `trashed=null`，不会单独出现；恢复父目录后子项自动重新可见。这是 `trash/summary.items` 与 `nodes` 数不同的原因。

### 3.3 回收站

| 方法与路径 | 请求 | 成功 | 约束与错误 |
| --- | --- | --- | --- |
| `GET /trash` | `sort`、`limit`、`cursor`；其他旧参数被接受但忽略 | 200 `NodePage`（只含回收顶点） | 与 `/nodes` 相同的分页/排序规则 |
| `GET /trash/summary` | 无 | 200 `{items,nodes,bytes}` | `items` 是回收顶点数；`nodes` 含子树全部节点；`bytes` 按去重 blob 计逻辑大小 |
| `POST /trash/restore-all` | body 任意对象（空 `{}` 即可）；Idempotency-Key | 200 `{restored,failed:[{id,name,status}]}` | 逐项恢复，父项先于子项；父链不可见或同名冲突的项进入 failed（status 409），其余继续；同 key 重放原结果 |
| `GET /trash/purge-scope` | 无 | 200 `{count,bytes,confirmation}` | 作用于整个回收站；之后新增的回收项会使旧 token 412 |
| `DELETE /trash` | Confirm-Deletion；无 body、无 If-Match | 200 `{count}` | 整个回收站；token 不符 412；删除所有回收顶点及其活动子树 |
| `POST /trash/scope` | `{items:[{node,revision}]}`，1–500 个根 | 200 `{count,bytes,confirmation}` | 每个根必须存在且已回收、revision 匹配：否则 404/409/412；返回并集子树 |
| `POST /trash/purge` | 同上 body；Confirm-Deletion | 200 `{count}` | 根会再次校验存在/状态/版本（404/409/412）；token 不符 412；不接受空 roots 表示全站（全站只能用 DELETE /trash） |
| `GET /trash/{id}/scope` | If-Match | 200 `{count,confirmation}` | 节点不存在/未回收 404/409；版本 412；若子树内有“被独立回收”的子项则 409，不返回 bytes |
| `DELETE /trash/{id}` | If-Match + Confirm-Deletion | 204 | 同上；token 或版本变化 412；独立回收子项 409 |
| `GET /node-export` | `id` 可重复，1–10000 个 | 200 `application/zip` 流 | 任一节点不可见 404；目录或 blob 非 ready 409；数量越界 422；无 Content-Length，不能 Range |

单节点永久删除与批量/全站删除的规则不同：单节点要求子树内所有后代都 `trashed IS NULL`（即只是被父级隐藏，没有独立回收）；批量/全站删除会把子树里独立回收的子项一起纳入。UI 遇到 409 时应提示改用批量删除或先恢复父目录。确认令牌由完整行的 `(id, blob, revision, trashed)` 计算，任何一项变化都会失效。

### 3.4 上传、下载与导出

| 方法与路径 | 请求 | 成功 | 约束与错误 |
| --- | --- | --- | --- |
| `GET /uploads` | 无 | 200 `{items:[Upload]}` | 只列当前上下文（浏览器或同一设备）的 `open/publishing/conflict/corrupt`，不含 completed/cancelled/expired；按 expires 倒序 |
| `POST /uploads` | `{parent_id,name,size,sha256?}`；Idempotency-Key | 200 `Upload` | 父目录必须可见目录 404/409；名称 422；size≥0；sha256 必须 64 位小写；空间不足 507；有效 24h |
| `POST /asset-uploads` | `{name,kind:"photo"或"video",size,sha256?}`；Idempotency-Key | 200 `Upload`（含 kind） | 不建节点；size>0；名称规则；507；完成返回 asset_id |
| `GET /uploads/{id}` | 无 | 200 `Upload` | 跨浏览器/设备上下文 404；过期会先置 expired 再 410 |
| `PATCH /uploads/{id}` | 原始字节；Content-Type、Upload-Offset、Upload-Checksum、Content-Length | 204 + `Upload-Offset` 新值 | 415 类型；422 头/块摘要/读不全；409 offset 不符（响应头和 details 给当前 offset）；413 块过大；507；410 |
| `DELETE /uploads/{id}` | 无 | 204 | state 为 open/conflict/cancelled/corrupt 可取消（重复取消仍 204）；completed/publishing 409；expired 410 |
| `POST /uploads/{id}/complete` | `{sha256?}`；Idempotency-Key | 200 `UploadResult` | 未给过整件 sha256 时必须给；未传完 422 `incomplete`；摘要不符 422 `checksum`；重名/目标失效 409 且进入 conflict；410/507 |
| `POST /uploads/{id}/retarget` | `{parent_id,name}` | 200 `{"state":"publishing"}` | 只有 conflict 且非资产/槽上传可用，否则 409；父目录 404/409；名称 422；之后必须再次 complete |
| `GET /nodes/{id}/content` | 可选 `Range`、`If-Range` | 200/206 原件流 | 不存在/已回收/文件夹 404；blob 非 ready 409；416 带 `Content-Range: bytes */size` |
| `GET /asset-resources/{id}/content` | 同上 | 200/206 | 资源不属于本人或资产在回收站 404；blob 不可用 409 |
| `GET /photo-selection/export` | 与 selection 相同的筛选参数 + `sel` | 200 ZIP 流 | 超过 200000 条资源 422；无 Content-Length、无 Range；回收站参数也能导出（见第 6 节） |

下载响应头：`Content-Type: application/octet-stream`、`Content-Length`、`Content-Disposition: attachment; filename*=UTF-8''...`、`ETag: "<sha256>"`、`Accept-Ranges: bytes`。支持单段：`bytes=start-end`、`bytes=start-`、`bytes=-suffix`；`If-Range` 必须与 ETag 完全相同，否则忽略 Range 返回 200 全量。多段 Range、空文件 Range、越界都 416。客户端必须在 200 时丢弃已有片段并从头写，不能把 200 当 206 续传。

`GET /node-export` 与照片导出都是 ZIP 存储（Store），重名自动加 `-1`、`-2`；条目的 `Modified` 是导出时刻；ZIP 没有 Content-Length，流中途失败会直接断连接，客户端需按完整 ZIP 校验。

### 3.5 资产、筛选、预览与媒体

`GET /assets` 的全部筛选参数：

| 参数 | 类型/默认 | 语义 |
| --- | --- | --- |
| `album` | string，可选 | 必须是本人的 album；按成员关系过滤，默认按 position 升序；不可与 `trash=1` 或 `hidden=1` 同用（422） |
| `q` | string，可选 | 去首尾空白后对 caption 和当前版本资源名做 `lower()` 子串匹配；SQLite lower 只可靠处理 ASCII |
| `kind` | photo/video/live/raw | 资产类型 |
| `subtype` | screenshot/panorama/burst | metadata 中同名键必须为 JSON `true` |
| `source` | string | 精确匹配 `cloud:<owner>` 或 `<deviceID>:<epoch>` |
| `extension` | string，不带点 | 当前版本任一资源名以 `.ext` 结尾，忽略大小写 |
| `near` | `"纬度,经度"` | 各轴 ±0.1°，支持跨日期变更线；越界 422 |
| `min_bytes` | 整数 ≥0 | 当前版本资源大小之和 ≥ 值 |
| `min_pixels` | 整数 >0 | metadata width×height ≥ 值；缺字段不匹配 |
| `from` / `until` | RFC3339 UTC 整秒 Z | 有效拍摄时间 `[from, until)`；`from>=until` 422；只给 until 时排除无时间资产 |
| `trash` | `"1"` | 查回收站（`trashed>0`）；忽略 hidden/archived 分支；与 album 422 |
| `favorite` | `"1"` | 收藏 |
| `hidden` | `"1"` | 只看隐藏；与 album 422 |
| `archived` | `"1"` | 只看归档；可与 hidden 叠加 |
| `duplicates` | `"1"` | 本人库内同 kind、同 hidden 状态、同角色/摘要/大小多重集的资产；不能与 trash 同用 |
| `unfiled` | `"1"` | 不属于任何云端相册（来源相册不算） |
| `sort` | `asc`/`desc`，默认 desc | 时间轴按有效时间；相册按 `-position`；回收站按 `trashed` |
| `cursor` | string，可选 | asset ID；按当前筛选重查该行，找不到 409 |
| `seek` | string，可选 | 仅时间轴/回收站；album 非空或长度>40 个字符 422；与 cursor 同时出现时被忽略 |
| `limit` | 1–200，默认 50 | 分页大小 |
| `precise` | `"1"` | 只改变返回的 `order_key`（见 2.5）；其他值被忽略 |

默认可见性：`trash` 分支之外总是 `trashed=0`；`hidden=1` 时 `hidden=1`，否则 `hidden=0`；`archived=1` 时 `archived=1`；仅当没有 `album/favorite/hidden/q/source/duplicates` 且未指定 archived 时才自动追加 `archived=0`。因此收藏、相册、搜索、来源、判重结果会包含已归档项。`hidden` 不阻断按 ID 取详情或预览。

| 方法与路径 | 请求 | 成功 | 约束与错误 |
| --- | --- | --- | --- |
| `GET /assets` | 上表 | 200 `{items:[Asset],next_cursor}` | 422 参数；409 游标；404 album |
| `GET /assets/{id}` | 无 | 200 `AssetDetail` | 回收站或不存在 404；归档/隐藏仍可按 ID 取 |
| `PATCH /assets/{id}` | 仅 `{"favorite":boolean}` 或 `{"caption":string}`；If-Match | 200 `Asset`（无 resources/albums/order_key） | 422 形状/长度；404；412；caption ≤2048 字符，空串清除 |
| `GET /assets/{id}/preview` | `size=320/640` 可选 | 202/200/304/415 | 资产 `trashed>=0` 都可预览；无 ready 资源 404 |
| `GET /asset-resources/{id}/preview` | `size` 同上 | 202/200/304/415 | 资产必须在库（`trashed=0`），否则 404 |
| `GET /nodes/{id}/preview` | `size` 同上 | 202/200/304/415 | 文件夹 404；原件 blob 非 ready 404 |
| `POST /nodes/{id}/import` | 空 JSON；If-Match + Idempotency-Key | 202（预览未就绪）或 200 `{"id":assetID}` | 版本 412；预览失败 415；节点/预览缺失 404；重复导入不同 key 会生成新资产 |
| `GET /photo-usage` | 无 | 200 `{items:[{source,kind,label,assets,bytes}]}` | 仅 `trashed=0` 且 `hidden=0`；`label` 来自设备登录行，cloud 来源通常为 null |

预览细节见 4.6。

### 3.6 相册与相册文件夹

| 方法与路径 | 请求 | 成功 | 约束与错误 |
| --- | --- | --- | --- |
| `GET /albums` | `q?` | 200 `{items:[Collection]}`（含 asset_count/video_count/cover） | 无分页；返回全部 kind=album，包含手机来源相册（通过 `source` 区分） |
| `GET /album-folders` | `q?` | 200 `{items:[Collection]}` | 无分页；文件夹没有 detail 接口，只能用列表项 |
| `POST /albums`、`POST /album-folders` | `{title,parent?,position?}`；Idempotency-Key | 200 `Collection`（原始行，无统计/封面） | body 只能有 title[,parent][,position]；title 1–512；parent 必须云端 folder 或 null；position 越界/耗尽 422/409；403 非云端父 |
| `PATCH /albums/{id}`、`PATCH /album-folders/{id}` | 同上；If-Match | 200 `Collection` | 只能改 `source=cloud:<owner>`；父环 409；position 冲突会顺延并推进他人 revision；412/403/404/422 |
| `DELETE /albums/{id}`、`DELETE /album-folders/{id}` | If-Match | 204 | 文件夹若有任意子集合 409（不递归删除）；相册删除级联 members/cover，不删除资产 |
| `GET /albums/{id}` | 无 | 200 `Collection` + asset_count/video_count/byte_count/cover | 只接受 kind=album；文件夹 / 不存在 404 |
| `DELETE /albums/{id}/cover` | If-Match | 204 | 恢复自动封面；无封面也 204 且推进 revision |
| `PUT /albums/{id}/assets/{asset}` | `{position?}`；If-Match | 200 `Collection` | 资产不存在/已回收 404；显式 position 越界/耗尽 422/409；省略则追加 |
| `DELETE /albums/{id}/assets/{asset}` | If-Match | 200 `Collection` | 资产不存在/已回收 404；不是成员也成功并推进 revision |
| `POST /albums/{id}/copies` | `{title}`；If-Match + Idempotency-Key | 200 新 `Collection` | 源可以是只读来源相册；复制可见成员及 position 到新的根相册；404/403/412/422 |

关键语义：

- **PATCH 省略 parent 等于移到根**，不是保持原父级（v1 兼容）。重命名嵌套相册/文件夹时必须显式提交 `parent`，否则会移动。省略 position 时：新建追加末尾，编辑保持原位置；显式 position 会为冲突项腾位并推进它们的 revision。
- 同一父级下 album 与 folder 共享 position 计数；新建时省略 position 用 `max(position)+1`，达到 2147483647 后再追加 409，需先显式改序。
- 标题只做 trim 后非空/长度校验，实际存储保留原始首尾空白（`POST albums/{id}/copies` 与 selection 的 create_album 走 `newRootAlbum`，会 trim 后存）。
- 相册成员计数、视频数、封面都排除 `trashed>0` 和 `hidden=1`；`byte_count` 是当前版本资源大小之和。封面优先指定 member，失效时按 position 找第一个有“未失败预览记录”的成员，否则 null（该预览仍可能是 pending）。
- 相册可以同时包含多资源资产（Live Photo）；删除成员只解除关系，`photo-actions` 的 trash 才进照片回收站。相册删除不改动资产。
- 来源相册/来源文件夹（`source != cloud:<owner>`）只读：PATCH/DELETE/成员写入 403；但可以 `GET`、统计、复制相册。
- 没有 `GET /album-folders/{id}`：该路径未注册 GET。无静态目录的测试环境会因路径已存在返回 405；当前带 SPA catch-all 的 Web 部署会返回 JSON 404。文件夹详情请使用列表项（列表已有统计字段）。

### 3.7 photo-actions（按资产逐项，原子）

请求：`{action, items:[{id,revision}], album?, revision?, target?, target_revision?, position?, title?, taken?}`。`items` 1–500，id 唯一，revision 必须匹配；Idempotency-Key 必需。成功 200 `{count,album?}`（`create_album` 返回 album）。

| action | 额外参数 | 语义 |
| --- | --- | --- |
| `add`, `remove`, `order`, `cover` | `album`+`revision`；order 另需 `position`；cover 只允许 1 项 | 云端相册成员增删/排序/设封面；add 已存在则保留原位置，remove 只解绑，order 按 items 顺序连续排，cover 必须是当前成员 |
| `move` | `album`+`revision`+`target`+`target_revision` | 从源相册移到另一个云端相册；目标已有成员保留位置，否则追加；源与目标 revision 都必须匹配 |
| `create_album` | `title` | 新根相册并加入全部 items，返回 `{count,album}` |
| `trash`, `restore` | 无 | 软删除/恢复；trash 要求当前未删除，restore 要求已删除；推进相关相册 revision |
| `purge` | 无 | 仅接受已回收资产；删除成员与所有版本/资源，资产置 `trashed=-1`；有未发布同源槽 409 |
| `favorite`, `unfavorite`, `archive`, `unarchive` | 无 | 收藏/归档 |
| `hide`, `unhide` | 无 | 隐藏/取消隐藏，并推进所有相关相册 revision |
| `set_taken`, `reset_taken` | `taken`（RFC3339Nano） | 覆盖/恢复有效拍摄时间；不改原件和来源字段 |

任一资产不存在 404、状态不符 409、revision 过期 412、参数错误 422，整批回滚。同 key+同 body 重放返回首次结果；同 key 改参数 409。没有 `order`/`cover`/`move` 的“声明式选择”版本；这三类必须逐项提交。

### 3.8 photo-selection（声明式选择）

| 方法与路径 | 请求 | 成功 | 约束与错误 |
| --- | --- | --- | --- |
| `GET /photo-selection` | 与 `/assets` 相同的筛选参数，但只允许固定白名单：`album,q,kind,subtype,source,near,min_bytes,min_pixels,extension,from,until,trash,favorite,hidden,archived,duplicates,unfiled,sort,sel,precise` | 200 `{count,snapshot}`；`trash=1` 时加 `bytes` | 未知参数、重复参数、布尔参数不是 `"1"`、`sel` 为空、`limit`/`cursor` 一律 422 |
| `POST /photo-selection` | `{action,count,snapshot,selection? 或 exclude?,target?,target_revision?,title?,taken?}`；Idempotency-Key | 200 `{count}`；`create_album` 加 `album` | 动作/作用域不符 422；snapshot 或 count 不符 412；purge 遇未发布槽/状态 409；同 key 重放首次结果 |
| `GET /photo-selection/export` | 同一筛选白名单 + `sel` | 200 ZIP 流 | 超过 200000 条资源 422；无 snapshot/count 校验；回收站作用域也能导出 |

`selection` 允许对象；请求体里传 JSON 字符串也被接受。结构：`{all?:boolean, plus?:Term[], minus?:Term[], inverted?:boolean}`，plus/minus 各 ≤2000。每个 `Term` 必须且只能属于一种：

- `{id}`：单个 asset ID，≤64；
- `{lo,hi}`：当前排序键闭区间，两端都 ≤112 字符，`lo<=hi`，两端含有 `!` 的情况必须一致；空字符串是合法端点；
- `{from,to}`：UTC 秒半开时间区间，`0<from<to`。

严格解码拒绝未知字段。`all=false/缺省`、无 plus、且未 inverted 时结果为空；有正选条件时 `inverted` 对“正选加 minus”的整个条件取补；只有 inverted、没有任何正选条件时直接返回全集（`where` 返回 `1`，此时 minus 不生效）。带有 `!` 的键会按 `(排序键||'!'||asset.id)` 比较。

`GET` 的 snapshot 不是简单的“数量+revision 合计”：它先对除 `sel` 外的规范化查询串做哈希，再按 `asset.id` 顺序把作用域内每个资产的 `id,revision` 写入哈希（无论是否被选择）。因此作用域内任何成员版本变化都会失效，selection 本身变化不会影响 snapshot。

`POST` 动作支持：`trash,restore,purge,favorite,unfavorite,archive,unarchive,hide,unhide,add,remove,create_album,set_taken,reset_taken`。作用域限制：trash/favorite/archive/hide/set_taken/reset_taken/create_album 要求 `trash!=1`；restore/purge 要求 `trash=1`；remove 要求有 `album` 作用域（target 自动取 album）；add 要求 `target` 且非回收站；create_album 用 `title` 新建根相册再加入。`target_revision` 对 add 实际导致 412（相册 revision 从 1 开始，缺省 0 不会匹配），remove 时可省略。

`exclude` 是旧版兼容路径：没有 `selection` 时等价于 `{all:true, minus:[{id}...]}`，每个 ID 仍校验非空且 ≤64。旧客户端应先 GET 统计，再提交相同 scope+exclude+snapshot+count。

### 3.9 iPhone 专用：备份批次（Web 不应调用）

这些接口只接受设备 Bearer，浏览器 Cookie 会 403；Web 端看到设备来源资产/相册即可，不要代为提交批次。

- `POST /backup-batches`：Manifest 顶层必须恰好 12 个键（`batch_id,epoch,base_sequence,access,enumerated,assets_enumerated,final_page,unread,failures,assets,collections,members`；缺省 assets/collections/members 会补空数组）；assets ≤500、collections ≤500、members ≤5000、每资产 resources ≤64；每个对象键数也必须精确（asset 7、collection 6、member 4），未知字段 422。`base_sequence` 必须等于服务端当前最大序号，否则 409；同 device+epoch+client batch_id 同清单返回原 report，异清单 409。
- `GET /backup-batches/{id}`、`POST .../complete`、`POST .../slots/{slot}`：report 字段 `{id,batch_id,sequence,access,unread,failures,completed,coverage_complete,slots:[{id,local_id,resource_key,upload}]}`；槽上传复用 `GET/PATCH/POST complete`，完成返回 `resource_id`。所有槽 ready 且 base sequence 仍匹配才发布，成功后 `sequence = base+1`。
- `GET /backup-state?epoch=`：无批次返回 `{sequence:0,coverage_complete:false}`；有则返回最新 report 并附加 `excluded:[{local_id}]`。

## 4. 传输与预览协议细节

### 4.1 上传会话

- 创建：`size>=0`，可选整件 sha256；先检查目标目录/名称，再预留 `size + 64 MiB <= free` 否则 507；会话有效 24 小时。仍未完成的 `open/conflict` 会话过期后，GET/PATCH/complete/retarget 返回 410（惰性置 expired）；`publishing/completed` 不因过期被拒。
- 响应 `max_chunk_size = 4194304`，`offset` 初始 0，`state=open`。上传按 Web/设备隔离：浏览器创建的会话只有浏览器会话能读；iPhone 创建的只有同一 device ID 能读，跨上下文 404。

### 4.2 PATCH 分块

1. `Upload-Offset` 必须等于服务端当前已确认偏移；`Upload-Checksum` 是该块原始字节的 SHA-256，**小写十六进制**；`Content-Length` 是块字节数，1–4 MiB；`Content-Type` 必须精确 `application/octet-stream`。
2. 服务端先校验长度上限和块摘要，再在暂存文件 `offset` 处截断并写入、`fsync`，最后在一个事务中插入 chunk 记录并 CAS 推进 offset。成功 204 + `Upload-Offset: 新偏移`，否则不推进。
3. 偏移不符 409，`code=offset_conflict`，`details.offset` 和响应头 `Upload-Offset` 都给出权威偏移；块摘要不符 422 `checksum`；块超出剩余或全局上限 413；磁盘不足 507。
4. 全局同时最多 2 个 PATCH 在飞行；超出的请求在服务端排队，连接取消时以 409 结束。每个上传另有单飞锁。
5. 重试：网络中断后先 `GET /uploads/{id}` 取 offset，再用同偏移+同数据重发；即使服务端已成功，重发只会得到 409 和权威 offset，不会重复追加。不要用旧 offset 盲重试。

### 4.3 完成、冲突与续传

- 未在创建时提供 sha256 的，complete 必须给完整原文摘要（空文件也要）；服务端重新计算大小+摘要，成功后硬链接到对象目录、校验、在单事务中插入 blob、绑定节点/资产/槽并置 completed。响应 `sha256` 与 `size` 必须与客户端一致。
- 文件名冲突/目标目录失效时绑定失败，事务回滚，上传进入 `conflict`，原件仍保留。调用 `POST /uploads/{id}/retarget` 改目标后进入 `publishing`，必须再次 complete；不能直接重试 complete 改变目标。状态进入 publishing 后即使进程崩溃，启动对账会继续发布。
- complete 成功后重放同一请求返回同一结果（结果字段取决于目标：`node_id`、`asset_id` 或 `resource_id`）。如果记录已完成但提供的 sha256 与创建时不同，422。
- 续传面板可用 `GET /uploads` 恢复未完成会话；completed/cancelled 不在列表。服务器没有“暂停”状态，暂停只能停止发送，会话仍按创建时间 24h 过期。
- 取消 `DELETE` 只对 open/conflict/cancelled/corrupt 有效；cancelled 后不能 complete。

### 4.4 下载与 ZIP

- 原件下载是单段 Range 协议；`ETag` 为带引号的 sha256。客户端保存文件长度、摘要和 ETag，续传时用 `Range` + `If-Range`；收到 200 必须清空重下。每段建议 ≤4 MiB，便于进度与重试。
- 服务器不压缩原件；`Content-Type` 一律 `application/octet-stream`，通过 `Content-Disposition` 下载，浏览器不要同源渲染用户文档。
- ZIP 导出（`node-export`、`photo-selection/export`）是边查边写的流：无 Content-Length、无 Range、无 ETag；无法续传，失败只能整包重下。单次上限为文件 10000 个或照片资源 200000 条。

### 4.5 错误重试矩阵

| 情况 | 建议 |
| --- | --- |
| 网络错误/502/503/504 | 仅 GET 或带同一 Idempotency-Key 的写请求可有限退避重试；写请求必须复用原 key 与原 body |
| 429 | 按 `Retry-After`（秒）等待，UI 显示稍后重试；登录不要自动连续重试 |
| 507 | 等待/清理空间，不要在客户端循环重试 |
| 409 offset_conflict | GET 上传会话后用权威 offset 继续，不要视为失败 |
| 409 名称/状态冲突 | 刷新数据；上传可 retarget，节点/相册改名或移动需换名 |
| 412 | 重新拉取 revision/scope/snapshot，让用户再次确认；禁止用旧 token/版本自动重试 |
| 410 | 上传会话已过期，重新创建会话并从头开始 |
| 413/415/422 | 请求本身错误，按 code 修正，不重试 |
| 500 | 可能是 SQLite busy（5s 超时）或未捕获错误；幂等写可退避重试一次，其余刷新状态 |

### 4.6 预览轮询与缓存

- `GET` 预览首次通常 202（空 body，`Retry-After: 1`），服务端异步生成；用同一 URL 轮询，成功后 200。不要因 202 创建并行的重复请求，服务端状态机会合并，但会产生无效负载。
- 200 响应：`Content-Type: image/jpeg`（图片或视频封面）或 `video/mp4`（视频播放副本）；`Content-Length`、`ETag`、`Cache-Control: private, no-cache`。主预览 ETag 为 `"<blobID>"`，320/640 派生图为 `"<blobID>-<size>"`；带 `If-None-Match` 且命中返回 304（无 body）。
- 415 表示该对象不能预览（格式不支持、生成失败）；可下载原件。失败状态是持久的，重启不会无限重试（attempts>=2 后 failed）。
- `size=320|640` 返回派生 JPEG；视频派生图是首帧封面。其他 size 422。
- 图片预览仅支持可解码的 PNG/JPEG（`media.go` 只注册 jpeg/png）；HEIC/HEIF、RAW、GIF、WebP、SVG 等首次可能 202，生成失败后固定 415。视频经 FFmpeg 生成最长 60 秒、≤32 MiB 的 MP4 片段；输入图片限制 64 MiB、2400 万像素。生成任务串行（单解码器锁），大图库首屏会有排队。

## 5. 既有客户端兼容点

### 5.1 不能改的 v1 行为

- 登录省略 `username` 只匹配 `admin`；这是旧 Web/iPhone 的兼容路径。
- `photo-selection` 没有 `selection`、只带 `exclude` 时按“作用域全选减排除项”执行；旧客户端只拿到范围，不持有资产列表。
- 相册/文件夹的 `parent` 省略 = 根；position 省略 = 新建追加/编辑保持；这是 v1 字段语义。
- 节点 PATCH 省略 name/parent = 保持原值；不能用 null 表达“移到根”。
- `GET /assets` 的 `favorite/archived/hidden` 返回整数 `0/1`，`trashed` 是 0 或回收时间戳，都不是 bool；`GET /assets` 的 `taken` 是字面 `-07:00` 文本。iPhone 用 `.int("favorite") == 1` 读取（`ios/App/Gallery.swift:203,1053,1077`），改成 bool 会让收藏显示/切换失效。
- API 成功状态是 200/204；`POST /nodes/{id}/import` 和预览用 202。iPhone 的 `Cloud.decode` 只接受 200/202/204（`ios/App/Cloud.swift:103-110`），新增 201 等会直接报错。
- 上传 PATCH 必须保持 204 + `Upload-Offset` 响应头、`max_chunk_size`、`offset`、`size` 字段；iPhone 传输队列依此续传（`ios/App/Transfer.swift:31-65`）。
- 下载 ETag 必须是 `"<sha256>"`，206 的 `Content-Range` 必须是 `bytes start-end/size`；iPhone 逐字节校验（`Transfer.swift:75-95`）。
- `DELETE /trash` 仍是“无 body、无 If-Match、Confirm-Deletion”语义；iPhone 清空回收站依赖它（`ios/App/Drive.swift:274-292`）。
- `node-actions` 仍是逐项 200/非 200 的 `items` 结构；iPhone 用 `status != 200` 判定失败（`Drive.swift:317-330`）。
- 设备认证接口不能加 Origin/Cookie/CSRF 要求：iPhone URLSession 无 Cookie 且不发 Origin（`Cloud.swift:88-130`）；加了就整端无法登录。

### 5.2 会破坏 iPhone 的改法（Web 重构若动服务端）

- 把 `favorite/archived/hidden` 改成 bool，或把 `taken` 改成标准 UTC `Z`。
- 把上传 PATCH 改成 200、改成 tus 的 `Upload-Offset` 从 1 开始、或返回 201/206。
- 把 `POST /device-sessions` 改成必须 Origin/CSRF，或要求 Cookie。
- 给备份 Manifest 增加必填字段/改变精确键数；iOS 固定发送现有字段，服务端 `len(m)==12` / 7 / 6 / 4 会 422。
- 把 `ETag` 改成不带引号、把 `Content-Range` 写成 `bytes start-end / size`（多空格）或省略。
- 把 `DELETE /trash` 改成必须 If-Match，或把清空改成 204 无 body。
- 把 `photo-actions`/`node-actions` 改成部分成功也回滚或返回不同 item 结构。

## 6. 实现陷阱清单

1. **cursor 与 seek 不是互斥报错**：同时传时 cursor 优先、seek 被忽略；文档与实现不一致。只在没有 cursor 时传 seek，切筛选必清 cursor。
2. **precise 的作用**：在 `GET /assets` 只改变返回的 `order_key`；在 `photo-selection` 还会改变范围条件的键。时间轴无变化；相册/回收站使用位置/回收时间键；回收站范围选择不带 `precise=1` 会拿 taken 键与 trashed 排序对照，选中错误集合。相册键是 `maxInt-position`，不要与 position 数值比较。
3. **同秒/空时间边界**：时间轴旧客户端用 `order_key + "!" + id`，服务端据此改用 `(时间||'!'||id)`；空时间资产的键是空串，`lo:""`/`hi:""` 合法，不能当作“无条件”。
4. **snapshot 不是当前页校验**：它包含整个 scope 的查询串和所有 scope 资产 revision，任何资产变化都失效；count 只校验选中数量，不校验选中集合身份。
5. **Confirm-Deletion 不是布尔值**：必须原样回传 scope 的 64 位 token；单节点删除遇到“子树内有独立回收子项”会 409，批量/全站删除才能处理；删除完成后旧 token 永远失效，重试要先重新 scope。
6. **If-Match 是十进制 revision**：不是 ETag，不能带引号；缺失/非法是 422 而不是 428；下载 ETag 不能用于更新资源。
7. **Content-Length 必填**：浏览器 `ReadableStream` 上传会 411；`PATCH /uploads` 还需精确 octet-stream、`Upload-Offset`、`Upload-Checksum`、1–4 MiB；JSON body 上限也是 4 MiB。
8. **DELETE 响应状态不统一**：删除节点返回 200+Node；删除相册/文件夹/成员 204/200 混合；清空回收站返回 200+count；取消上传 204。不要把“删除”统一成 204。
9. **相册 PATCH 省略 parent 会移到根**：重命名嵌套集合时必须带原 parent；编辑省略 position 会保持原位置而非归零。
10. **相册文件夹不能递归删除**：有子集合就 409；没有文件夹详情接口；文件夹删除不删除照片资产。相册删除只级联成员关系。
11. **PATCH assets 的响应不完整**：只有资产行（无 resources/albums/order_key），更新后要重新 GET 详情；`favorite` 与 `caption` 不能同时提交。
12. **回收站可被导出绕过**：`GET /photo-selection/export?trash=1` 会把 `trashed>0` 资产的原件打包下载，而 `asset-resources/{id}/content` 要求 `trashed=0`，与文档“回收站只允许预览”冲突。Web UI 不应提供该入口，服务端需修复（见 7）。
13. **备份槽上传的 `node_id` 是槽/resource ID**：`publicUpload` 对没有 `kind` 的槽目标返回 `node_id = result`（resource ID），完成响应才是 `resource_id`；iPhone 不读这个字段，Web 不要误用。
14. **上传上下文隔离**：浏览器看不到设备上传，反之亦然；Web 不能恢复 iPhone 的传输队列，跨上下文一律 404。
15. **`GET /trash` 的 q/category 被忽略但会污染 cursor 指纹**：不要给回收站列表传搜索/分类参数；列表里只有回收顶点，子项数量要看 summary/scope。
16. **`GET /album-folders/{id}` 不存在**：请求会 404（有 SPA catch-all 时）或 405（无静态目录时）；文件夹信息从 `GET /album-folders` 的 items 取，刷新后重新定位。
17. **来源相册不能编辑**：`source != cloud:<owner>` 的集合 PATCH/DELETE/成员写入 403；UI 必须区分“手机来源”和“云端自建”，复制相册可以，但复制目标是根目录。
18. **Web 开发代理**：同源 Cookie + Strict + Origin 精确匹配，只改 Host 不够；`localhost` 与 `127.0.0.1`、5173 与 8000 的差异都会导致 403/无 Cookie。生产由 Go 同源提供页面最稳。
19. **202 的 import 未执行时不校验幂等键**：预览未就绪时无 key 也可能 202；轮询时必须始终带同一个 key，否则预览就绪后会 422。
20. **OpenAPI 不可当响应 schema**：多数 200 没有 schema，`Asset` 组件其实是 iPhone 备份清单对象，不是时间轴资产；以本文字段为准。

## 7. 相对任务书缺失或需服务端扩展的能力

| 任务书要求 | 当前服务端事实与证据 |
| --- | --- |
| 相册文件夹递归删除 | 不支持。`DELETE /album-folders/{id}` 只要有子集合就 409，必须逐个清空（`server-go/photos.go:332-335`；`docs/known-issues.md` 同述）。网盘节点软删除是整棵隐藏，但永久删除仍按回收站规则。 |
| 相册文件夹详情 | 无 `GET /album-folders/{id}`；只有列表可拿 `asset_count/video_count/cover`，没有 `byte_count`（`registerPhotos`，`photos.go:398-405`）。 |
| 传输任务持久化、队列、暂停、已完成历史 | 无任务表/任务接口；`upload` 只是单文件会话，`GET /uploads` 只列 open/publishing/conflict/corrupt，完成/取消/过期不返回（`storage.go`、`transfers.go:14-21`、`schema.sql`）。浏览器关闭后只能靠客户端自己保存 upload id/文件路径，在 24h 内恢复；没有暂停状态。 |
| 文件/文件夹上传 | 只有单文件 `POST /uploads`（name+parent_id）；没有目录上传、递归枚举或批量提交接口（`transfers.go:22-38`）。客户端必须自行建文件夹并逐个上传，大目录会产生大量请求。 |
| 文件夹下载 | `node-export` 只接受文件 ID，目录因 `blob` 为空直接 409；没有递归列举/打包目录的 API（`photo_selection.go:399-407`）。客户端需先遍历 `GET /nodes` 再导出，且一次最多 10000 个。 |
| 目录内搜索 | 不支持。`GET /nodes` 只要 q/category 非空就忽略 `parent_id`，递归整个可见树（`server-go/drive.go:156-167`）。只能做全局搜索或前端过滤已加载页。 |
| 文件收藏、最近访问、修改时间 | 无。`node` 表只有 `created`，没有 favorite/recent/mtime 字段；Node 响应只有 `created_at/trashed_at`（`schema.sql:32-38`、`drive.go:81-87`）。任务书 §10.1 的收藏/最近访问/修改时间无服务端来源。 |
| 服务端长任务状态与进度 | 无 job/task 实体；批量/复制/导出/清空都在请求内同步执行，只有预览用 202 轮询；没有“任务 id/进度/取消长任务”接口。任务书 §14/§18 的持久化后台任务缺失。 |
| 回收站保留期限 | 无保留期字段/接口；`trashed` 只是时间戳，系统不自动清理（`schema.sql:32-38`）。任务书 §15 的保留期限/剩余时间无法从 API 得到。 |
| 大范围文件批处理 | `node-actions` 最多 100 项，永久删除要两次确认且每次最多 500 个根；没有“按当前目录/查询全选”直接执行的服务端接口（`drive.go:289-308`、`trash.go:132-153`）。Web 大目录全选仍要客户端拉全部分页（`known-issues.md` 亦提及）。 |
| 回收站原件下载限制 | 契约写“回收站只允许预览，原件需恢复”，但 `GET /photo-selection/export?trash=1` 实际可导出回收站原件（`photo_selection.go:383-396` 未限制 trash）。这是实现与文档冲突，需服务端修复或在 Web 隐藏。 |
| HEIC/HEIF 预览 | 代码只注册 JPEG/PNG 解码，HEIC 会被当静态图后 DecodeConfig 失败并最终 415；`docs/api-design.md` 第 66 行“静态 HEIF 生成 JPEG”与实现不符（`server-go/media.go:6-8,158-166`；迁移评审也把真实 HEIF 列为未验证）。iPhone HEIC 原件仍可下载，但缩略图可能 415，需真机确认。 |
| 时间轴日期聚合、存储配额 | 无日期直方图接口，也没有每用户配额；`status` 只给全局磁盘 free/total。任务书 §18 的日期聚合/存储统计需客户端聚合或新增接口。 |

## 8. OpenAPI 与 Go 实现差异

| 位置 | OpenAPI | 实际实现 |
| --- | --- | --- |
| `GET /nodes` | `sort` 只有 name/created/size；无 `category`；无 `root_id` | 还接受 `newest` 和 `category=image/video/audio/document/archive/other`，响应含 `root_id`（`drive.go:104-191`） |
| `GET /assets` | 无 `seek`；`precise` 只有 enum 没有语义；item schema 只有 trashed/caption/revision | 有 `seek`；precise 改变相册/回收站 `order_key`；item 是全字段资产行+order_key（`photos.go:144-180`） |
| `GET /trash` | 声明 parent_id/q/sort/limit/cursor，看起来都用于筛选 | 只用 sort/limit/cursor；parent_id/q/category 被忽略（`drive.go:130-171`） |
| OpenAPI 响应 | 多数只有 `Successful Response`，无字段；`Asset` 组件是备份清单对象 | 响应以 handler map 为准；时间轴资产与备份 Asset 同名但结构不同 |
| `GET /uploads`、`GET /uploads/{id}`、`GET /status`、`GET /device-sessions`、`GET /photo-usage`、`GET /album-folders` | 无响应 schema | 字段见 3.0 与各节 |
| `PATCH /uploads/{id}` | 未写最大 4 MiB、未写必须 octet-stream、未写 `Upload-Offset` 响应头 | 全局 4 MiB；Content-Type 精确匹配；成功 204 带 `Upload-Offset`（`transfers.go:68-80`） |
| `POST /uploads/{id}/complete` | requestBody required | 空 body 可用（创建时已给 sha256 时）；body 也可只含 `sha256` |
| `POST /trash/restore-all` | requestBody required，空对象 | 无 body 也可（body 为空对象）；key 仍必需 |
| `GET /trash/{id}/scope` | 无响应 schema | 只有 `{count,confirmation}`，没有 `bytes`（`drive.go:310-343`） |
| `GET /albums` | 响应只有 asset_count/video_count/cover | 还返回完整 Collection 行，且包含来源相册（`photos.go:109-127`） |
| `GET /albums/{id}` | 响应只有 4 个统计字段 | 返回完整 Collection 行 + asset_count/video_count/byte_count/cover（`photos.go:109-127`） |
| `POST /photo-selection` | 响应只有 count；`target_revision` min 1 | create_album 另返回 `album`；target_revision 缺省按 0 处理，add 会 412 |
| `GET /photo-selection` | 响应只有 count/snapshot | `trash=1` 时另返回 `bytes`（`photo_selection.go:311-318`） |
| `POST /albums`、`PATCH /albums/{key}` | body 只要求 title，parent/position 可选 | 补上 parent 默认值后，body 键数必须恰为 2 或 3（可只发 title）；多余/未知键 422；PATCH 省略 parent 会移到根 |
| `DELETE /albums/{key}` | If-Match 类型 string | 运行时按十进制整数解析，非数字 422 |
| `GET /api/v1/openapi.json` | 不在 paths 中 | 路由存在，需登录；便于客户端运行时取 spec（`http.go:271`） |

## 9. 未验证项

- 未启动服务、未跑测试；上述状态码/字段来自源码与现有测试断言，不是本轮实测。
- 浏览器同源代理、Cookie host/SameSite、Origin 改写、CSP 对 React 构建的影响未在本机浏览器验证。
- 资产 `taken` 的 `-07:00` 字面值对日期显示/排序/`new Date` 的实际影响未在 Web/iPhone 运行态验证；代码事实确定，产品口径需确认。
- HEIC/HEIF 在真实 iPhone 图库上的预览 415 未真机验证；迁移评审也把真实 HEIF 列为未完成验收。
- 局域网 TLS 的 421、`Secure` Cookie、反向代理行为未验证。
- 十万级图库、相册大成员量、批量导出/清空的耗时、内存与并发未在本轮验证；`docs/known-issues.md` 已记录部分缺口。
- 老客户端是否依赖未写进 OpenAPI 的字段（如 `owner`、`local_id`、`removed`）未逐端审计，Web 新代码不应依赖这些字段做权限判断。
