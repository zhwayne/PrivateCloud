import { batchNodes, type BatchAction } from "@/api/drive";
import type { Node } from "@/api/types";

/** 服务端单次批量操作的上限，超出部分分批提交。 */
const CHUNK = 100;

export type BatchOutcome = { updated: Node[]; failed: Node[] };

/**
 * 批量操作。
 * 始终走服务端的批量接口，不在客户端循环单资源接口；
 * 部分失败时返回失败项，由调用方提示并允许单独重试。
 * 成功项带回最新版本号，可直接用于后续操作（例如撤销）。
 */
export async function runNodeBatch(
  action: BatchAction,
  nodes: Node[],
  destination?: string,
): Promise<BatchOutcome> {
  const updated: Node[] = [];
  const failed: Node[] = [];
  for (let start = 0; start < nodes.length; start += CHUNK) {
    const part = nodes.slice(start, start + CHUNK);
    const result = await batchNodes(
      part.map((node) => ({
        node: node.id,
        revision: node.revision,
        action,
        destination: destination
          ? { parent_id: destination, name: node.name }
          : undefined,
      })),
    );
    for (const row of result.items) {
      const source = part[row.index];
      if (row.status === 200) updated.push(row.node ?? source);
      else failed.push(source);
    }
  }
  return { updated, failed };
}
