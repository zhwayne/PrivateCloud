import { API_BASE, api, newIdempotencyKey } from "./client";
import { selectionKey, selectionQuery, serializeSelection, type SelectionModel } from "@/lib/selection";
import type {
  Asset,
  AssetDetail,
  AssetPage,
  Collection,
  CollectionKind,
  PhotoUsage,
  SelectionStats,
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

export function scopeParams(scope: AssetScope): URLSearchParams {
  const query = new URLSearchParams({ precise: "1" });
  const set = (key: string, value: string | boolean | undefined) => {
    if (value === undefined || value === "" || value === false) return;
    query.set(key, value === true ? "1" : value);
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
  return query;
}

/** 列表的顺序键补上 ID，消除同秒资产在范围选择中的歧义。 */
export function withSelectionKey(asset: Asset): Asset {
  return { ...asset, order_key: selectionKey(asset) };
}

export function listAssets(
  scope: AssetScope,
  options: { cursor?: string; limit?: number; seek?: string } = {},
): Promise<AssetPage> {
  const query = scopeParams(scope);
  if (options.cursor) query.set("cursor", options.cursor);
  if (options.seek) query.set("seek", options.seek);
  query.set("limit", String(options.limit ?? 100));
  return api<AssetPage>("/assets?" + query, { retry: true }).then((page) => ({
    ...page,
    items: page.items.map(withSelectionKey),
  }));
}

export function getAsset(id: string): Promise<AssetDetail> {
  return api("/assets/" + id, { retry: true });
}

export function assetPreviewUrl(id: string, size?: 320 | 640): string {
  return (
    API_BASE + "/assets/" + id + "/preview" + (size ? `?size=${size}` : "")
  );
}

export function resourceContentUrl(id: string): string {
  return API_BASE + "/asset-resources/" + id + "/content";
}

export function patchAsset(
  id: string,
  body: { favorite?: boolean; caption?: string },
  revision: number,
): Promise<Asset> {
  return api("/assets/" + id, {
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

/** 逐项动作原子执行：任一项版本过期整批回滚，调用方刷新后重试。 */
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

export function selectionStats(
  scope: AssetScope,
  model: SelectionModel,
): Promise<SelectionStats> {
  return api<SelectionStats>(
    "/photo-selection?" + scopeParams(scope) + "&" + selectionQuery(model),
  );
}

export function selectionAction(
  scope: AssetScope,
  model: SelectionModel,
  body: {
    action: PhotoAction;
    count: number;
    snapshot: string;
    title?: string;
    taken?: string;
    target?: string;
    target_revision?: number;
    album?: string;
  },
): Promise<{ count: number; album?: string }> {
  return api("/photo-selection?" + scopeParams(scope), {
    method: "POST",
    body: { ...body, selection: serializeSelection(model) },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function selectionExportUrl(
  scope: AssetScope,
  model: SelectionModel,
): string {
  return (
    API_BASE +
    "/photo-selection/export?" +
    scopeParams(scope) +
    "&" +
    selectionQuery(model)
  );
}

export function listAlbums(query?: string): Promise<{ items: Collection[] }> {
  return api(
    "/albums" + (query ? "?q=" + encodeURIComponent(query) : ""),
    { retry: true },
  );
}

export function listAlbumFolders(): Promise<{ items: Collection[] }> {
  return api("/album-folders", { retry: true });
}

export function searchAlbumFolders(query: string): Promise<{ items: Collection[] }> {
  return api(
    "/album-folders?q=" + encodeURIComponent(query),
    { retry: true },
  );
}

export function getCollection(
  kind: CollectionKind,
  id: string,
): Promise<Collection> {
  return api(`/${kind === "album" ? "albums" : "album-folders"}/${id}`, {
    retry: true,
  });
}

export function createCollection(
  kind: CollectionKind,
  title: string,
  parent: string | null = null,
): Promise<Collection> {
  return api(`/${kind === "album" ? "albums" : "album-folders"}`, {
    method: "POST",
    body: { title, parent },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function patchCollection(
  kind: CollectionKind,
  id: string,
  body: { title: string; parent: string | null; position?: number },
  revision: number,
): Promise<Collection> {
  return api(`/${kind === "album" ? "albums" : "album-folders"}/${id}`, {
    method: "PATCH",
    body,
    headers: { "If-Match": String(revision) },
  });
}

export function deleteCollection(
  kind: CollectionKind,
  id: string,
  revision: number,
) {
  return api<void>(`/${kind === "album" ? "albums" : "album-folders"}/${id}`, {
    method: "DELETE",
    headers: { "If-Match": String(revision) },
  });
}

export function copyAlbum(
  id: string,
  title: string,
  revision: number,
): Promise<Collection> {
  return api("/albums/" + id + "/copies", {
    method: "POST",
    body: { title },
    headers: {
      "Idempotency-Key": newIdempotencyKey(),
      "If-Match": String(revision),
    },
  });
}

export function clearAlbumCover(id: string, revision: number) {
  return api<void>("/albums/" + id + "/cover", {
    method: "DELETE",
    headers: { "If-Match": String(revision) },
  });
}

export function putAlbumMember(
  album: string,
  asset: string,
  revision: number,
  position?: number,
) {
  return api<void>("/albums/" + album + "/assets/" + asset, {
    method: "PUT",
    body: position === undefined ? {} : { position },
    headers: { "If-Match": String(revision) },
  });
}

export function removeAlbumMember(
  album: string,
  asset: string,
  revision: number,
) {
  return api<void>("/albums/" + album + "/assets/" + asset, {
    method: "DELETE",
    headers: { "If-Match": String(revision) },
  });
}

export function photoUsage(): Promise<{ items: PhotoUsage[] }> {
  return api("/photo-usage", { retry: true });
}
