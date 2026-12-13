import { api, base, newIdempotencyKey } from "./client";
import { query, serialize, type Model } from "@/selection";
import type {
  Asset,
  AssetDetail,
  AssetPage,
  Collection,
  PhotoUsage,
} from "./types";

/** 时间轴与相册共用的筛选条件，同时作为声明式选择的作用域。 */
export type AssetScope = {
  album?: string;
  q?: string;
  kind?: string;
  subtype?: string;
  source?: string;
  extension?: string;
  from?: string;
  until?: string;
  near?: string;
  minBytes?: string;
  minPixels?: string;
  trash?: boolean;
  favorite?: boolean;
  hidden?: boolean;
  archived?: boolean;
  duplicates?: boolean;
  unfiled?: boolean;
  sort?: "asc" | "desc";
};

function scopeParams(scope: AssetScope): URLSearchParams {
  const q = new URLSearchParams({ precise: "1" });
  const set = (key: string, value: string | boolean | undefined) => {
    if (value === undefined || value === "" || value === false) return;
    q.set(key, value === true ? "1" : value);
  };
  set("album", scope.album);
  set("q", scope.q);
  set("kind", scope.kind);
  set("subtype", scope.subtype);
  set("source", scope.source);
  set("extension", scope.extension);
  set("from", scope.from);
  set("until", scope.until);
  set("near", scope.near);
  set("min_bytes", scope.minBytes);
  set("min_pixels", scope.minPixels);
  set("trash", scope.trash);
  set("favorite", scope.favorite);
  set("hidden", scope.hidden);
  set("archived", scope.archived);
  set("duplicates", scope.duplicates);
  set("unfiled", scope.unfiled);
  set("sort", scope.sort);
  return q;
}

export function listAssets(
  scope: AssetScope,
  options: { cursor?: string; limit?: number; seek?: string } = {},
): Promise<AssetPage> {
  const q = scopeParams(scope);
  if (options.cursor) q.set("cursor", options.cursor);
  if (options.seek) q.set("seek", options.seek);
  q.set("limit", String(options.limit ?? 100));
  return api<AssetPage>("/assets?" + q).then((page) => {
    for (const item of page.items) item.order_key += "!" + item.id;
    return page;
  });
}

export function getAsset(id: string): Promise<AssetDetail> {
  return api<AssetDetail>("/assets/" + id);
}

export function assetPreviewUrl(id: string, size?: 320 | 640): string {
  return base + "/assets/" + id + "/preview" + (size ? `?size=${size}` : "");
}

export function resourceContentUrl(id: string): string {
  return base + "/asset-resources/" + id + "/content";
}

export function patchAsset(
  id: string,
  body: { favorite?: boolean; caption?: string },
  revision: number,
) {
  return api<AssetDetail>("/assets/" + id, {
    method: "PATCH",
    body,
    headers: { "If-Match": String(revision) },
  });
}

export type PhotoAction =
  | "favorite"
  | "unfavorite"
  | "trash"
  | "restore"
  | "purge"
  | "archive"
  | "unarchive"
  | "hide"
  | "unhide"
  | "set_taken"
  | "reset_taken"
  | "add"
  | "remove"
  | "order"
  | "cover"
  | "move"
  | "create_album";

/** 逐项动作：原子执行，任一项版本过期整批回滚。 */
export function photoActions(body: {
  action: PhotoAction;
  items: { id: string; revision: number }[];
  album?: string;
  revision?: number;
  target?: string;
  target_revision?: number;
  title?: string;
  taken?: string;
}): Promise<{ count: number; album?: string }> {
  return api("/photo-actions", {
    method: "POST",
    body,
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

/** 声明式选择的统计：数量与作用域快照由服务端解析，客户端不必持有资产列表。 */
export function selectionStats(scope: AssetScope, model: Model) {
  return api<{ count: number; snapshot: string; bytes?: number }>(
    "/photo-selection?" + scopeParams(scope) + "&" + query(model),
  );
}

export function selectionAction(
  scope: AssetScope,
  model: Model,
  body: {
    action: PhotoAction;
    count: number;
    snapshot: string;
    title?: string;
    taken?: string;
    target?: string;
    target_revision?: number;
  },
): Promise<{ count: number }> {
  return api("/photo-selection?" + scopeParams(scope), {
    method: "POST",
    body: { ...body, selection: serialize(model) },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function selectionExportUrl(scope: AssetScope, model: Model): string {
  return (
    base + "/photo-selection/export?" + scopeParams(scope) + "&" + query(model)
  );
}

export function listAlbums(query_?: string): Promise<{ items: Collection[] }> {
  return api("/albums" + (query_ ? "?q=" + encodeURIComponent(query_) : ""));
}

export function listAlbumFolders(): Promise<{ items: Collection[] }> {
  return api("/album-folders");
}

export function getAlbum(id: string): Promise<Collection> {
  return api<Collection>("/albums/" + id);
}

export function createAlbum(
  title: string,
  parent: string | null = null,
): Promise<Collection> {
  return api<Collection>("/albums", {
    method: "POST",
    body: { title, parent },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function createAlbumFolder(
  title: string,
  parent: string | null = null,
): Promise<Collection> {
  return api<Collection>("/album-folders", {
    method: "POST",
    body: { title, parent },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function patchCollection(
  kind: "albums" | "album-folders",
  id: string,
  body: { title: string; parent: string | null; position?: number },
  revision: number,
): Promise<Collection> {
  return api<Collection>(`/${kind}/${id}`, {
    method: "PATCH",
    body,
    headers: { "If-Match": String(revision) },
  });
}

export function deleteCollection(
  kind: "albums" | "album-folders",
  id: string,
  revision: number,
) {
  return api(`/${kind}/${id}`, {
    method: "DELETE",
    headers: { "If-Match": String(revision) },
  });
}

export function copyAlbum(
  id: string,
  title: string,
  revision: number,
): Promise<Collection> {
  return api<Collection>("/albums/" + id + "/copies", {
    method: "POST",
    body: { title },
    headers: {
      "Idempotency-Key": newIdempotencyKey(),
      "If-Match": String(revision),
    },
  });
}

export function clearAlbumCover(id: string, revision: number) {
  return api("/albums/" + id + "/cover", {
    method: "DELETE",
    headers: { "If-Match": String(revision) },
  });
}

export function putAlbumMember(
  album: string,
  asset: string,
  position?: number,
) {
  return api("/albums/" + album + "/assets/" + asset, {
    method: "PUT",
    body: position === undefined ? {} : { position },
  });
}

export function removeAlbumMember(album: string, asset: string) {
  return api("/albums/" + album + "/assets/" + asset, { method: "DELETE" });
}

export function photoUsage(): Promise<{ items: PhotoUsage[] }> {
  return api("/photo-usage");
}

export type { Asset, AssetDetail, Collection };
