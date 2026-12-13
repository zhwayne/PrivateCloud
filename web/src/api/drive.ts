import { api, base, newIdempotencyKey } from "./client";
import type {
  BatchResult,
  Node,
  NodePage,
  PurgeScope,
  TrashSummary,
} from "./types";

export type NodeSort = "name" | "size" | "created" | "newest";

/** 跨云盘的文件分类，与服务端扩展名分组一致。 */
export type NodeCategory =
  "image" | "video" | "audio" | "document" | "archive" | "other";

export function listNodes(params: {
  parent?: string;
  query?: string;
  category?: NodeCategory;
  sort?: NodeSort;
  cursor?: string;
  limit?: number;
}): Promise<NodePage> {
  const q = new URLSearchParams();
  if (params.sort) q.set("sort", params.sort);
  if (params.parent) q.set("parent_id", params.parent);
  if (params.query) q.set("q", params.query);
  if (params.category) q.set("category", params.category);
  if (params.cursor) q.set("cursor", params.cursor);
  if (params.limit) q.set("limit", String(params.limit));
  return api<NodePage>("/nodes?" + q);
}

export function listTrash(
  params: { cursor?: string; sort?: NodeSort; limit?: number } = {},
): Promise<NodePage> {
  const q = new URLSearchParams();
  if (params.sort) q.set("sort", params.sort);
  if (params.cursor) q.set("cursor", params.cursor);
  if (params.limit) q.set("limit", String(params.limit));
  return api<NodePage>("/trash?" + q);
}

export function getNode(id: string): Promise<Node> {
  return api<Node>("/nodes/" + id);
}

/** 面包屑：自上而下返回祖先链，不含根目录本身。 */
export async function ancestors(id: string): Promise<Node[]> {
  const chain: Node[] = [];
  let current: string | null = id;
  while (current) {
    const node: Node = await getNode(current);
    if (node.parent_id) chain.unshift(node);
    current = node.parent_id;
  }
  return chain;
}

export function createFolder(parent: string, name: string): Promise<Node> {
  return api<Node>("/nodes", {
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
  return api<Node>("/nodes/" + id, {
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
  return api<Node>("/nodes/" + id, {
    method: "PATCH",
    body: { parent_id: parent, ...(name ? { name } : {}) },
    headers: { "If-Match": String(revision) },
  });
}

export function copyNode(
  id: string,
  parent: string,
  name: string,
  revision: number,
): Promise<Node> {
  return api<Node>("/nodes/" + id + "/copies", {
    method: "POST",
    body: { parent_id: parent, name },
    headers: {
      "Idempotency-Key": newIdempotencyKey(),
      "If-Match": String(revision),
    },
  });
}

export type BatchAction = "copy" | "move" | "trash" | "restore";

/** 批量操作按项返回结果，失败项由调用方单独重试，不会因为一项失败中断整批。 */
export function batchNodes(
  items: {
    node: string;
    revision: number;
    action: BatchAction;
    destination?: { parent_id: string; name: string };
  }[],
): Promise<BatchResult> {
  return api<BatchResult>("/node-actions", {
    method: "POST",
    body: { items },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function trashSummary(): Promise<TrashSummary> {
  return api<TrashSummary>("/trash/summary");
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
  return api<PurgeScope>("/trash/purge-scope");
}

export function emptyTrash(confirmation: string): Promise<{ count: number }> {
  return api<{ count: number }>("/trash", {
    method: "DELETE",
    headers: { "Confirm-Deletion": confirmation },
  });
}

export function batchPurgeScope(
  items: { node: string; revision: number }[],
): Promise<PurgeScope> {
  return api<PurgeScope>("/trash/scope", {
    method: "POST",
    body: { items },
    headers: { "Idempotency-Key": newIdempotencyKey() },
  });
}

export function batchPurge(
  items: { node: string; revision: number }[],
  confirmation: string,
): Promise<{ count: number }> {
  return api<{ count: number }>("/trash/purge", {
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
): Promise<{ count: number; confirmation: string }> {
  return api("/trash/" + id + "/scope", {
    headers: { "If-Match": String(revision) },
  });
}

export function contentUrl(id: string): string {
  return base + "/nodes/" + id + "/content";
}

export function previewUrl(id: string, size?: 320 | 640): string {
  return base + "/nodes/" + id + "/preview" + (size ? `?size=${size}` : "");
}

/** 把网盘里的图片或视频加入时间轴。202 表示仍在处理，需要按原键轮询。 */
export function importToTimeline(id: string, revision: number, key: string) {
  return api<{ pending?: boolean; id?: string }>("/nodes/" + id + "/import", {
    method: "POST",
    body: {},
    headers: { "Idempotency-Key": key, "If-Match": String(revision) },
  });
}
