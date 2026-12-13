import { it, expect } from "vitest";
import {
  hashBlob as hash,
  useTransfers as useUploads,
} from "@/stores/transfers";
import {
  formatSize as size,
  describe as description,
  ApiError,
} from "@/api/client";
import { createHash } from "node:crypto";
it("切片和整件摘要一致", async () => {
  for (const data of [
    new Uint8Array(),
    new Uint8Array(1024 * 1024 + 1).fill(7),
  ]) {
    expect(await hash(new Blob([data]), new AbortController().signal)).toBe(
      createHash("sha256").update(data).digest("hex"),
    );
  }
});
it("未知大小和空间不足的错误反馈", () => {
  expect(size(null)).toBe("—");
  expect(description(new ApiError(507, ""))).toContain("不足");
});

import { createApp } from "vue";
import { createPinia } from "pinia";
import { QueryClient, VueQueryPlugin } from "@tanstack/vue-query";

import { vi } from "vitest";
it("传输完成使目录缓存失效，退出清理任务引用", async () => {
  const app = createApp({});
  const cache = new QueryClient();
  app.use(createPinia()).use(VueQueryPlugin, { queryClient: cache });
  cache.setQueryData(["drive", "files"], []);
  const queue = app.runWithContext(() => useUploads());
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ id: "u", offset: 0, max_chunk_size: 1024 }),
    )
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({ node_id: "n" }));
  vi.stubGlobal("fetch", fetcher);
  try {
    queue.add([new File(["hello"], "test.txt")], "root");
    await vi.waitFor(() => expect(queue.tasks[0].phase).toBe("done"));
    expect(cache.getQueryState(["drive", "files"])?.isInvalidated).toBe(true);
    expect(queue.tasks[0].file).toBeUndefined();
    queue.reset();
    expect(queue.tasks).toHaveLength(0);
  } finally {
    vi.unstubAllGlobals();
    cache.clear();
  }
});
