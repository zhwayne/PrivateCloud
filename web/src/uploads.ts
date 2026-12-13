import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { defineStore } from "pinia";
import { ref } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { api, ApiError, description } from "./api";

type Remote = {
  kind?: string;
  id: string;
  name: string;
  size: number;
  sha256: string | null;
  offset: number;
  max_chunk_size: number;
  parent_id: string;
  state: string;
};
type Task = {
  kind?: string;
  key: string;
  id?: string;
  name: string;
  parent: string;
  size: number;
  hash?: string;
  offset: number;
  file?: File;
  phase: string;
  error?: string;
  controller?: AbortController;
};
export async function hash(file: Blob, signal: AbortSignal) {
  // 浏览器原生 digest 需要整件缓冲。逐块增量计算使刷新重选时能核对整件身份。
  const h = sha256.create();
  for (let pos = 0; pos < file.size; pos += 1048576) {
    signal.throwIfAborted();
    h.update(
      new Uint8Array(await file.slice(pos, pos + 1048576).arrayBuffer()),
    );
  }
  return bytesToHex(h.digest());
}
export const useUploads = defineStore("uploads", () => {
  const tasks = ref<Task[]>([]);
  const cache = useQueryClient();
  let running = 0;
  async function restore() {
    const { items } = await api<{ items: Remote[] }>("/uploads");
    for (const row of items)
      if (!tasks.value.some((t) => t.id === row.id)) {
        tasks.value.push({
          key: crypto.randomUUID(),
          id: row.id,
          kind: row.kind,
          name: row.name,
          size: row.size,
          parent: row.parent_id,
          offset: row.offset,
          hash: row.sha256 ?? undefined,
          phase:
            row.state === "conflict"
              ? "重名"
              : row.state === "corrupt"
                ? "损坏"
                : "待重选",
        });
      }
  }
  function add(files: File[], parent: string, media = false) {
    for (const file of files)
      tasks.value.push({
        key: crypto.randomUUID(),
        file,
        name: file.name,
        kind: media
          ? file.type.startsWith("video/")
            ? "video"
            : "photo"
          : undefined,
        size: file.size,
        parent,
        offset: 0,
        phase: "等待",
      });
    pump();
  }
  function pump() {
    for (const t of tasks.value) {
      if (running >= 2) break;
      if (t.phase !== "等待") continue;
      running++;
      void run(t).finally(() => {
        running--;
        pump();
      });
    }
  }
  async function run(t: Task) {
    const controller = new AbortController();
    t.controller = controller;
    const signal = controller.signal;
    try {
      const file = t.file;
      if (!file) throw new Error("请重新选择文件");
      t.phase = "校验中";
      t.error = "";
      const checksum = await hash(file, signal);
      if (
        file.size !== t.size ||
        (t.hash && t.hash !== checksum) ||
        (!t.hash && t.id)
      )
        throw new Error("文件内容不匹配，请选择原文件");
      t.hash = checksum;
      signal.throwIfAborted();
      // 重试先获取已确认偏移，不能假设最后一次未收到响应的块已经丢失。
      const remote = t.id
        ? await api<Remote>("/uploads/" + t.id, "GET", undefined, {}, signal)
        : await api<Remote>(
            t.kind ? "/asset-uploads" : "/uploads",
            "POST",
            {
              ...(t.kind ? { kind: t.kind } : { parent_id: t.parent }),
              name: t.name,
              size: t.size,
              sha256: t.hash,
            },
            { "Idempotency-Key": t.key },
            signal,
          );
      t.id = remote.id;
      t.offset = remote.offset;
      t.phase = "上传中";
      while (t.offset < t.size) {
        const part = file.slice(t.offset, t.offset + remote.max_chunk_size);
        const digest = await hash(part, signal);
        await api(
          "/uploads/" + t.id,
          "PATCH",
          part,
          { "Upload-Offset": String(t.offset), "Upload-Checksum": digest },
          signal,
        );
        t.offset += part.size;
      }
      await api(
        "/uploads/" + t.id + "/complete",
        "POST",
        { sha256: t.hash },
        { "Idempotency-Key": t.key },
        signal,
      );
      t.phase = "已完成";
      t.file = undefined;
      await cache.invalidateQueries({
        queryKey: [t.kind ? "photos" : "drive"],
      });
    } catch (e) {
      if (signal.aborted) return;
      t.phase =
        e instanceof ApiError && e.status === 409 && t.offset === t.size
          ? "重名"
          : "失败";
      t.error = description(e);
    } finally {
      if (t.controller === controller) t.controller = undefined;
    }
  }
  function pause(t: Task) {
    t.phase = "已暂停";
    t.controller?.abort();
  }
  function resume(t: Task, file?: File) {
    if (file) t.file = file;
    t.phase = "等待";
    pump();
  }
  async function cancel(t: Task) {
    pause(t);
    if (t.id) await api("/uploads/" + t.id, "DELETE");
    tasks.value = tasks.value.filter((row) => row.key !== t.key);
  }
  async function rename(t: Task, name: string) {
    await api("/uploads/" + t.id + "/retarget", "POST", {
      parent_id: t.parent,
      name,
    });
    t.name = name;
    await api(
      "/uploads/" + t.id + "/complete",
      "POST",
      { sha256: t.hash },
      { "Idempotency-Key": t.key },
    );
    t.phase = "已完成";
    t.file = undefined;
    await cache.invalidateQueries({ queryKey: [t.kind ? "photos" : "drive"] });
  }
  function reset() {
    tasks.value.forEach(pause);
    tasks.value = [];
  }
  return { tasks, restore, add, pause, resume, cancel, rename, reset };
});
