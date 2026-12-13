import { API_BASE, api, newIdempotencyKey } from "./client";
import type {
  BatchAction,
  BatchResult,
  Node,
  NodePage,
  PurgeScope,
  TrashSummary,
} from "./types";

export type NodeSort = "name" | "size" | "created" | "newest";

/** 与服务端扩展名分组一致；筛选在服务端完成，客户端只传名称。 */
export type NodeCategory =
  | "image"
  | "video"
  | "audio"
  | "document"
  | "archive"
  | "other";

function params(values: Record<string, string | number | undefined | null>) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined || value === null || value === "") continue;
    query.set(key, String(value));
  }
  return query;
}

export function listNodes(options: {
  parent?: string;
  query?: string;
  category?: NodeCategory;
  sort?: NodeSort;
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}): Promise<NodePage> {
  return api(
    "/nodes?" +
      params({
        parent_id: options.parent,
        q: options.query,
        category: options.category,
        sort: options.sort,
        cursor: options.cursor,
        limit: options.limit ?? 100,
      }),
    { retry: true, signal: options.signal },
  );
}

export function getNode(id: string, signal?: AbortSignal): Promise<Node> {
  return api("/nodes/" + id, { retry: true, signal });
}

export function listTrash(options: {
  cursor?: string;
  sort?: NodeSort;
  limit?: number;
  signal?: AbortSignal;
}): Promise<NodePage> {
  return api(
    "/trash?" +
      params({
        sort: options.sort,
        cursor: options.cursor,
        limit: options.limit ?? 100,
      }),
    { retry: true, signal: options.signal },
  );
}

export function createFolder(parent: string, name: string): Promise<Node> {
  return api("/nodes", {
    method: "POST",
    body: { parent_id: parent, name },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function renameNode(
  id: string,
  name: string,
  revision: number,
): Promise<Node> {
  return api("/nodes/" + id, {
    method: "PATCH",
    body: { name },
    headers: { "If-Match": String(revision) },
  });
}

export function moveNode(
  id: string,
  parent: string,
  revision: number,
  name?: string,
): Promise<Node> {
  return api("/nodes/" + id, {
    method: "PATCH",
    body: { parent_id: parent, ...(name === undefined ? {} : { name }) },
    headers: { "If-Match": String(revision) },
  });
}

export function copyNode(
  id: string,
  parent: string,
  name: string,
  revision: number,
): Promise<Node> {
  return api("/nodes/" + id + "/copies", {
    method: "POST",
    body: { parent_id: parent, name },
    headers: {
      "Idempotency-Key": newIdempotencyKey(),
      "If-Match": String(revision),
    },
  });
}

export function batchNodes(
  items: {
    node: string;
    revision: number;
    action: BatchAction;
    destination?: { parent_id: string; name: string };
  }[],
): Promise<BatchResult> {
  return api("/node-actions", {
    method: "POST",
    body: { items },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function trashSummary(): Promise<TrashSummary> {
  return api("/trash/summary", { retry: true });
}

export function restoreAllTrash(): Promise<{
  restored: number;
  failed: { id: string; name: string; status: number }[];
}> {
  return api("/trash/restore-all", {
    method: "POST",
    body: {},
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function purgeScope(): Promise<PurgeScope> {
  return api("/trash/purge-scope", { retry: true });
}

export function emptyTrash(confirmation: string): Promise<{ count: number }> {
  return api("/trash", {
    method: "DELETE",
    headers: { "Confirm-Deletion": confirmation },
  });
}

export function batchPurgeScope(
  items: { node: string; revision: number }[],
): Promise<PurgeScope> {
  return api("/trash/scope", {
    method: "POST",
    body: { items },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function batchPurge(
  items: { node: string; revision: number }[],
  confirmation: string,
): Promise<{ count: number }> {
  return api("/trash/purge", {
    method: "POST",
    body: { items },
    headers: {
      "Idempotency-Key": newIdempotencyKey(),
      "Confirm-Deletion": confirmation,
    },
  });
}

export function singlePurgeScope(
  id: string,
  revision: number,
): Promise<PurgeScope> {
  return api("/trash/" + id + "/scope", {
    headers: { "If-Match": String(revision) },
  });
}

export function contentUrl(id: string): string {
  return API_BASE + "/nodes/" + id + "/content";
}

export function previewUrl(id: string, size?: 320 | 640): string {
  return API_BASE + "/nodes/" + id + "/preview" + (size ? `?size=${size}` : "");
}

export function exportUrl(ids: string[]): string {
  const query = new URLSearchParams();
  for (const id of ids) query.append("id", id);
  return API_BASE + "/node-export?" + query;
}

/** 把网盘图片或视频加入时间轴；202 表示仍在处理，需按原幂等键轮询。 */
export function importToTimeline(
  id: string,
  revision: number,
  key: string,
): Promise<{ pending?: boolean; id?: string }> {
  return api("/nodes/" + id + "/import", {
    method: "POST",
    body: {},
    headers: { "Idempotency-Key": key, "If-Match": String(revision) },
    allowPending: true,
  });
}
