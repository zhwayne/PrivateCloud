import { getNode } from "@/api/drive";
import type { Node } from "@/api/types";

/**
 * 读取从根到当前目录的链路。
 * 服务端没有单独的祖先接口，逐级查询的层数通常为个位数；
 * 查询按目录缓存，重复进入同一层不会重新请求。
 */
export async function loadTrail(id: string, signal?: AbortSignal): Promise<Node[]> {
  const chain: Node[] = [];
  let current: Node | null = null;
  let next: string | null = id;
  const seen = new Set<string>();
  while (next && !seen.has(next)) {
    seen.add(next);
    current = await getNode(next, signal);
    chain.unshift(current);
    next = current.parent_id;
  }
  return chain;
}
