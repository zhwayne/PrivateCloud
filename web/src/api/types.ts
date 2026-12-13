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
  root_id: string;
};

export type TrashSummary = { items: number; nodes: number; bytes: number };

export type PurgeScope = { count: number; bytes: number; confirmation: string };

export type BatchResult = {
  items: { index: number; status: number; node?: Node }[];
};

export type Session = {
  owner: string;
  username: string;
  role: "admin" | "user";
  csrf_token: string;
};

export type SetupState = { required: boolean; local: boolean };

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
  total: number;
  free: number;
  storage_issues: number;
  low_space: boolean;
  backup: null | {
    snapshot: string;
    files: number;
    same_volume: boolean;
    issues: number;
  };
  scans: ScanState[];
};

export type UserRow = {
  id: string;
  username: string;
  role: "admin" | "user";
  enabled: boolean;
};

export type DeviceRow = { device_id: string; label: string };

export type Asset = {
  id: string;
  kind: "photo" | "video" | "live" | "raw";
  version: number;
  revision: number;
  taken: string | null;
  original_taken?: string | null;
  adjusted_taken?: string | null;
  order_key: string;
  caption: string;
  favorite: boolean;
  archived: number;
  hidden: number;
  trashed: number;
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

export type AssetDetail = Asset & {
  source: string;
  albums: string[];
  resources: Resource[];
};

export type Collection = {
  id: string;
  parent: string | null;
  kind: "album" | "folder";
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
  label: string;
  source: string;
  kind: string;
  assets: number;
  bytes: number;
};

export type UploadSession = {
  id: string;
  kind?: string;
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
