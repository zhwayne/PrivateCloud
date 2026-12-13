import type { AssetScope } from "@/api/photos";
import type { NodeSort } from "@/api/drive";

/** 查询键集中定义，避免同一资源因参数拼写不同缓存出两份。 */
export const queryKeys = {
  session: ["session"] as const,
  setup: ["setup"] as const,
  status: ["status"] as const,
  devices: ["devices"] as const,
  users: ["users"] as const,
  node: (id: string) => ["node", id] as const,
  nodes: (
    parent: string | null,
    options: { sort: NodeSort; category?: string; q?: string },
  ) => ["nodes", parent ?? "root", options.sort, options.category ?? "", options.q ?? ""] as const,
  trash: (sort: NodeSort) => ["trash", sort] as const,
  trashSummary: ["trash-summary"] as const,
  purgeScope: ["trash-purge-scope"] as const,
  albums: (q?: string) => ["albums", q ?? ""] as const,
  albumFolders: ["album-folders"] as const,
  collection: (kind: string, id: string) => ["collection", kind, id] as const,
  assets: (scope: AssetScope) => ["assets", scope] as const,
  asset: (id: string) => ["asset", id] as const,
  photoUsage: ["photo-usage"] as const,
  selection: (scope: AssetScope, model: unknown) =>
    ["selection", scope, model] as const,
};
