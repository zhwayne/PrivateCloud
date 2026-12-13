/** 与服务端 v1 契约对应的传输模型。字段名保持 snake_case，避免两套命名。 */

export type Role = "admin" | "user";

export type Session = {
  owner: string;
  username: string;
  role: Role;
  csrf_token: string;
};

export type SetupState = { required: boolean; local: boolean };

export type NodeKind = "file" | "folder";

export type Node = {
  id: string;
  parent_id: string | null;
  kind: NodeKind;
  name: string;
  revision: number;
  size: number | null;
  sha256: string | null;
  created_at: string;
  trashed_at: string | null;
  available: boolean;
};

export type NodePage = {
  items: Node[];
  next_cursor: string | null;
  root_id?: string;
};

export type BatchAction = "copy" | "move" | "trash" | "restore";

export type BatchItemResult = {
  index: number;
  status: number;
  node?: Node;
};

export type BatchResult = { items: BatchItemResult[] };

export type TrashSummary = { items: number; nodes: number; bytes: number };

export type PurgeScope = {
  count: number;
  bytes?: number;
  confirmation: string;
};

export type BackupState = {
  snapshot: string;
  files: number;
  same_volume: number;
  issues: number;
};

export type ScanState = {
  device: string;
  epoch: string;
  completed: number;
  access: string;
  sequence: number;
  failures: number;
  unread: number;
};

export type ServerStatus = {
  free: number;
  total: number;
  low_space: boolean;
  storage_issues: number;
  backup: BackupState | null;
  scans: ScanState[];
};

export type UserRow = {
  id: string;
  username: string;
  role: Role;
  enabled: boolean;
};

export type DeviceRow = { device_id: string; label: string };

export type AssetKind = "photo" | "video" | "live" | "raw";

export type Asset = {
  id: string;
  owner?: string;
  source?: string;
  local_id?: string;
  kind: AssetKind;
  version: number;
  revision: number;
  taken: string | null;
  original_taken?: string | null;
  adjusted_taken?: string | null;
  order_key: string;
  caption: string;
  /** 服务端返回 0/1 整数；写入 PATCH 时使用布尔值。 */
  favorite: number;
  archived: number;
  hidden: number;
  trashed: number;
  removed?: number;
  metadata?: Record<string, unknown>;
};

export type AssetPage = { items: Asset[]; next_cursor: string | null };

export type Resource = {
  id: string;
  version: number;
  resource_key: string;
  name: string;
  role: string;
  size: number;
  sha256: string;
  media_type: string;
  position: number;
  state: string;
};

export type AssetDetail = Omit<Asset, "order_key"> & {
  order_key?: string;
  albums: string[];
  resources: Resource[];
};

export type CollectionKind = "album" | "folder";

export type Collection = {
  id: string;
  parent: string | null;
  kind: CollectionKind;
  title: string;
  source: string;
  position: number;
  revision: number;
  removed: boolean;
  cover: string | null;
  asset_count: number;
  video_count: number;
  byte_count?: number;
};

export type PhotoUsage = {
  label: string | null;
  source: string;
  kind: string;
  assets: number;
  bytes: number;
};

export type UploadSession = {
  id: string;
  kind?: "photo" | "video";
  name: string;
  size: number;
  sha256: string | null;
  offset: number;
  max_chunk_size: number;
  parent_id: string;
  state: string;
  expires_at?: string;
  node_id?: string;
  asset_id?: string;
};

export type SelectionStats = { count: number; snapshot: string; bytes?: number };
