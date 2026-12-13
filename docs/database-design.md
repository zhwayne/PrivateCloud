# 数据库设计

**已确认**　SQLite 记录元数据和状态，Go database/sql 负责访问，server-go/schema.sql 记录各版本结构。以下是逻辑约束建议，按阶段建表。

| 实体 | 关系和关键约束 |
| --- | --- |
| User、Session、Device | 一个账户可有多会话和设备。凭证只存摘要、到期和撤销时间。Device 为稳定登记身份，令牌轮换不改变来源 |
| UploadSession、Blob | 会话预留唯一 object_id，0 ≤ offset ≤ size。Blob 保存大小、SHA-256、状态；摘要可索引但不唯一 |
| FileNode | owner_id、parent_id 自引用、kind、name、name_key、blob_id、revision、trashed_at。普通文件必须引用 Blob，目录不得引用 |
| Asset、AssetResource | Asset 记录媒体类型、拍摄时间、原时区信息和当前版本。资源按 (asset_id, version, resource_key) 唯一，包含角色、类型、原名、顺序和 Blob 外键 |
| AlbumFolder、Album | 建议共用 Collection 表，kind 区分类型，父级仅为文件夹。按 owner 和 namespace 分树，记录标题、顺序和 revision |
| AlbumAsset | (album_id, asset_id) 唯一，记录 position；反向索引支持查所属相册 |
| SourceMapping | (device_id, library_epoch, kind, local_id) 唯一，关联资产或集合，检查仅一个对应外键非空。保存来源状态、收藏与最近可见批次 |
| BackupState、BackupBatch | 每个设备图库世代一条进度，保存已提交序号和扫描范围。批次按该范围内 batch_id 唯一，含基线序号、请求指纹、状态和结果；变更暂存到批次下 |
| IdempotencyRecord、MediaJob | 主体、操作、幂等键联合唯一，保存指纹和结果引用。派生任务按资源版本和输出规格唯一 |

## 约束放在哪里

- 每条连接启用 [SQLite 外键](https://www.sqlite.org/foreignkeys.html#fk_enable)。跨主体关系用联合外键或同事务归属检查。Blob 被引用时限制删除。禁止级联删除来源资产。按资产拍摄时间与 ID、目录父键、上传状态和到期时间建查询索引。
- 网盘每账户一个固定根，根用部分唯一索引单独限制，普通节点必须有父级。活动兄弟节点按 (owner_id, parent_id, name_key) 部分唯一，建议 NFC 加大小写折叠，保留原名。恢复重名返回冲突。仅标记回收子树顶点，所有访问检查祖先。相册允许同名，以 ID 定位。
- 树移动在同一写事务内先取得写锁，再查祖先、类型、归属和版本，拒绝自指、环及跨来源移动。SQLite 同时只有一个写者，限制锁等待，重试有界。禁止在写事务里传输、摘要计算或转码。见 [SQLite 事务](https://www.sqlite.org/lang_transaction.html)。
- Go migrate 显式离线升级，人工审查 SQL 差异，覆盖空库与上一版样本升级。涉及重建表时核对索引、外键和行数。升级前备份，失败按原版本恢复。待压测选择日志模式和超时。

## 0008 账户档案

account_profile.owner 引用 account.id，保存显示用户名、规范化唯一名称键、角色及启用状态。部分唯一索引限制一名管理员，约束禁止停用管理员。0007 的唯一账号保留原 ID、密码摘要、网盘根和来源关系，新增管理员档案。若升级时旧库包含多个主体，整笔升级回滚，禁止自行挑选管理员。创建账号和档案共享同一事务，网盘根由原触发器创建。

## 0009 相册管理

asset.trashed 为 0、正数 Unix 秒、-1，分别代表可见、回收站、永久删除标记。与来源 removed 正交。caption 为业务说明。album_cover 使用 (album,asset) 复合外键，解绑级联移除。新增回收站与成员顺序索引。旧库新增列默认可见、空说明，原件位置、版本和来源映射不变。审计只允许永久删除标记缺少当前资源。
