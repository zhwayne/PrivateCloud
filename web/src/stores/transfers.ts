import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { useQueryClient } from "@tanstack/vue-query";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { ApiError, describe } from "@/api/client";
import * as transfers from "@/api/transfers";
import type { UploadSession } from "@/api/types";

export type TransferPhase =
  | "queued"
  | "hashing"
  | "uploading"
  | "paused"
  | "done"
  | "failed"
  | "conflict"
  | "missing";

export type Transfer = {
  key: string;
  id?: string;
  kind?: "photo" | "video";
  name: string;
  parent: string;
  size: number;
  hash?: string;
  offset: number;
  file?: File;
  phase: TransferPhase;
  error?: string;
  /** 最近一段时间的传输速度（字节/秒），暂停与失败时为 0。 */
  speed: number;
  startedAt?: number;
  controller?: AbortController;
};

const CONCURRENCY = 3;

/** 逐块增量计算摘要：整件缓冲会吃掉大文件内存，重选文件时也必须重新核对整件身份。 */
export async function hashBlob(
  blob: Blob,
  signal: AbortSignal,
): Promise<string> {
  const h = sha256.create();
  for (let pos = 0; pos < blob.size; pos += 4 * 1024 * 1024) {
    signal.throwIfAborted();
    h.update(
      new Uint8Array(
        await blob.slice(pos, pos + 4 * 1024 * 1024).arrayBuffer(),
      ),
    );
  }
  return bytesToHex(h.digest());
}

/** 传输队列：跨页面保持，不阻塞浏览；刷新后从服务端会话恢复。 */
export const useTransfers = defineStore("transfers", () => {
  const tasks = ref<Transfer[]>([]);
  const cache = useQueryClient();
  let running = 0;

  const active = computed(
    () => tasks.value.filter((t) => t.phase !== "done").length,
  );
  const runningCount = computed(
    () =>
      tasks.value.filter(
        (t) =>
          t.phase === "uploading" ||
          t.phase === "hashing" ||
          t.phase === "queued",
      ).length,
  );
  const totalSpeed = computed(() =>
    tasks.value.reduce((sum, t) => sum + t.speed, 0),
  );

  async function restore() {
    const { items } = await transfers.listUploads();
    for (const row of items) {
      if (tasks.value.some((t) => t.id === row.id)) continue;
      tasks.value.push({
        key: crypto.randomUUID(),
        id: row.id,
        kind:
          row.kind === "photo" || row.kind === "video" ? row.kind : undefined,
        name: row.name,
        size: row.size,
        parent: row.parent_id,
        offset: row.offset,
        hash: row.sha256 ?? undefined,
        speed: 0,
        phase:
          row.state === "conflict"
            ? "conflict"
            : row.state === "corrupt"
              ? "failed"
              : "missing",
      });
    }
  }

  function add(files: File[], parent: string, media = false) {
    for (const file of files) {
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
        speed: 0,
        phase: "queued",
      });
    }
    pump();
  }

  function pump() {
    for (const task of tasks.value) {
      if (running >= CONCURRENCY) break;
      if (task.phase !== "queued") continue;
      running++;
      void run(task).finally(() => {
        running--;
        pump();
      });
    }
  }

  async function run(task: Transfer) {
    const controller = new AbortController();
    task.controller = controller;
    const signal = controller.signal;
    let windowStart = Date.now();
    let windowBytes = 0;
    try {
      const file = task.file;
      if (!file) throw new Error("请重新选择文件");
      task.phase = "hashing";
      task.error = "";
      task.speed = 0;
      const checksum = await hashBlob(file, signal);
      if (
        file.size !== task.size ||
        (task.hash && task.hash !== checksum) ||
        (!task.hash && task.id)
      ) {
        task.file = undefined;
        throw new Error("文件内容与原文件不一致，请重新选择");
      }
      task.hash = checksum;
      signal.throwIfAborted();
      // 重试时先取服务端已确认偏移，不能假设最后一次未收到响应的块已经丢失。
      const remote: UploadSession = task.id
        ? await transfers.getUpload(task.id)
        : task.kind
          ? await transfers.createAssetUpload(
              {
                name: task.name,
                size: task.size,
                kind: task.kind,
                sha256: task.hash,
              },
              task.key,
            )
          : await transfers.createUpload(
              {
                parent_id: task.parent,
                name: task.name,
                size: task.size,
                sha256: task.hash,
              },
              task.key,
            );
      task.id = remote.id;
      signal.throwIfAborted();
      task.offset = remote.offset;
      task.phase = "uploading";
      task.startedAt = Date.now();
      while (task.offset < task.size) {
        const part = file.slice(
          task.offset,
          task.offset + remote.max_chunk_size,
        );
        await transfers.appendChunk(
          task.id,
          task.offset,
          part,
          await hashBlob(part, signal),
          signal,
        );
        task.offset += part.size;
        windowBytes += part.size;
        const elapsed = Date.now() - windowStart;
        if (elapsed >= 500) {
          task.speed = Math.round((windowBytes * 1000) / elapsed);
          windowStart = Date.now();
          windowBytes = 0;
        }
      }
      signal.throwIfAborted();
      await transfers.completeUpload(task.id, task.hash, task.key);
      task.phase = "done";
      task.speed = 0;
      task.file = undefined;
      await cache.invalidateQueries({
        queryKey: [task.kind ? "photos" : "drive"],
      });
    } catch (error) {
      if (signal.aborted) return;
      task.speed = 0;
      if (
        error instanceof ApiError &&
        error.status === 409 &&
        task.offset === task.size
      ) {
        task.phase = "conflict";
      } else {
        task.phase = "failed";
      }
      task.error = describe(error);
    } finally {
      if (task.controller === controller) task.controller = undefined;
    }
  }

  function pause(task: Transfer) {
    task.phase = "paused";
    task.speed = 0;
    task.controller?.abort();
  }

  function resume(task: Transfer, file?: File) {
    if (file) task.file = file;
    task.phase = "queued";
    pump();
  }

  async function cancel(task: Transfer) {
    pause(task);
    // 服务端会话可能已经完成或过期，清理失败不应影响本地队列。
    if (task.id && task.phase !== "done") {
      try {
        await transfers.cancelUpload(task.id);
      } catch (error) {
        if (!(error instanceof ApiError && [404, 410].includes(error.status))) {
          task.phase = "failed";
          task.error = describe(error);
          return;
        }
      }
    }
    tasks.value = tasks.value.filter((row) => row.key !== task.key);
  }

  /** 只移除本地记录，不触碰服务端会话。 */
  function remove(task: Transfer) {
    tasks.value = tasks.value.filter((row) => row.key !== task.key);
  }

  /** 重名冲突：改目标名称后由服务端重新发布。 */
  async function rename(task: Transfer, name: string) {
    if (!task.id || !task.hash) return;
    await transfers.retargetUpload(task.id, task.parent, name);
    task.name = name;
    await transfers.completeUpload(task.id, task.hash, task.key);
    task.phase = "done";
    task.file = undefined;
    await cache.invalidateQueries({
      queryKey: [task.kind ? "photos" : "drive"],
    });
  }

  function clearFinished() {
    tasks.value = tasks.value.filter((t) => t.phase !== "done");
  }

  function reset() {
    tasks.value.forEach(pause);
    tasks.value = [];
  }

  return {
    tasks,
    active,
    runningCount,
    totalSpeed,
    restore,
    add,
    pause,
    resume,
    cancel,
    remove,
    rename,
    clearFinished,
    reset,
  };
});
