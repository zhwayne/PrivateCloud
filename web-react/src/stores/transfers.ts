import { create } from "zustand";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { ApiError, describe } from "@/api/client";
import * as transfersApi from "@/api/transfers";
import { createFolder, listNodes } from "@/api/drive";
import type { UploadSession } from "@/api/types";
import { queryClient } from "@/app/query";

export type TransferPhase =
  | "queued"
  | "hashing"
  | "uploading"
  | "paused"
  | "done"
  | "failed"
  | "conflict"
  | "missing";

export type TransferTask = {
  key: string;
  id?: string;
  file?: File;
  name: string;
  parent: string;
  /** 非空表示上传到照片时间轴，值来自文件 MIME 推断。 */
  media: "photo" | "video" | null;
  /** 文件夹上传时相对 last parent 的目录层级，逐级确保存在。 */
  dirs: string[];
  size: number;
  hash?: string;
  offset: number;
  phase: TransferPhase;
  error?: string;
  speed: number;
  createdAt: number;
  completedAt?: number;
  controller?: AbortController;
};

// 服务端全局只允许两个上传同时写入，客户端保持一致以免触发限流。
const CONCURRENCY = 2;

/**
 * 文件夹上传的目录缓存。
 * 同一层目录只创建一次；并发任务共享同一个 Promise，失败后移除以便重试。
 */
const folderCache = new Map<string, Promise<string>>();

async function ensureFolders(
  root: string,
  dirs: string[],
  signal: AbortSignal,
): Promise<string> {
  let parent = root;
  for (const segment of dirs) {
    signal.throwIfAborted();
    const key = parent + "\u0000" + segment;
    let pending = folderCache.get(key);
    if (!pending) {
      pending = (async () => {
        const listing = await listNodes({ parent, limit: 200, signal });
        const found = listing.items.find(
          (node) => node.kind === "folder" && node.name === segment,
        );
        if (found) return found.id;
        const created = await createFolder(parent, segment);
        return created.id;
      })();
      folderCache.set(key, pending);
      pending.catch(() => folderCache.delete(key));
    }
    parent = await pending;
  }
  return parent;
}
const HASH_CHUNK = 4 * 1024 * 1024;
const SPEED_WINDOW = 600;

let running = 0;

/** 逐块增量摘要：整件读入内存会让大文件占用数 GB 内存。 */
export async function hashBlob(blob: Blob, signal: AbortSignal): Promise<string> {
  const hash = sha256.create();
  for (let position = 0; position < blob.size; position += HASH_CHUNK) {
    signal.throwIfAborted();
    const slice = blob.slice(position, position + HASH_CHUNK);
    hash.update(new Uint8Array(await slice.arrayBuffer()));
  }
  return bytesToHex(hash.digest());
}

type TransfersState = {
  tasks: TransferTask[];
  restored: boolean;
  addFiles: (files: File[], parent: string, media?: boolean) => void;
  attachFile: (key: string, file: File) => void;
  restore: () => Promise<void>;
  pause: (key: string) => void;
  resume: (key: string) => void;
  cancel: (key: string) => Promise<void>;
  retry: (key: string) => void;
  rename: (key: string, name: string) => Promise<void>;
  remove: (key: string) => void;
  clearFinished: () => void;
  reset: () => void;
};

function patchTask(key: string, patch: Partial<TransferTask>) {
  useTransfers.setState((state) => ({
    tasks: state.tasks.map((task) =>
      task.key === key ? { ...task, ...patch } : task,
    ),
  }));
}

function getTask(key: string) {
  return useTransfers.getState().tasks.find((task) => task.key === key);
}

function invalidateLibrary(media: "photo" | "video" | null) {
  void queryClient.invalidateQueries({
    queryKey: [media ? "assets" : "nodes"],
  });
  if (media) void queryClient.invalidateQueries({ queryKey: ["albums"] });
  void queryClient.invalidateQueries({ queryKey: ["status"] });
}

async function run(key: string) {
  const task = getTask(key);
  if (!task || task.phase !== "queued") return;
  const controller = new AbortController();
  const signal = controller.signal;
  patchTask(key, { controller, phase: "hashing", error: "", speed: 0 });

  try {
    const file = task.file;
    if (!file) throw new Error("需要重新选择文件");
    if (file.size !== task.size) {
      throw new Error("文件大小与原任务不一致，请重新选择");
    }
    // 文件夹上传先补齐目录层级；失败时任务保留并可按重试继续。
    const parent = task.dirs.length
      ? await ensureFolders(task.parent, task.dirs, signal)
      : task.parent;

    const checksum = task.hash ?? (await hashBlob(file, signal));
    patchTask(key, { hash: checksum });
    signal.throwIfAborted();

    // 重试前先取服务端已确认偏移，不能假设最后一次没有响应的分块已经丢失。
    const remote: UploadSession = task.id
      ? await transfersApi.getUpload(task.id)
      : task.media
        ? await transfersApi.createAssetUpload(
            {
              name: task.name,
              size: task.size,
              kind: task.media,
              sha256: checksum,
            },
            task.key,
          )
        : await transfersApi.createUpload(
            {
              parent_id: parent,
              name: task.name,
              size: task.size,
              sha256: checksum,
            },
            task.key,
          );
    patchTask(key, { id: remote.id, offset: remote.offset, phase: "uploading" });
    signal.throwIfAborted();

    let offset = remote.offset;
    // 大文件用服务端上限，减少请求数；小文件用 1 MiB 分块，让进度与速度更连续。
    const chunkSize = Math.min(
      remote.max_chunk_size,
      task.size > 64 * 1024 * 1024 ? 4 * 1024 * 1024 : 1024 * 1024,
    );
    let windowStart = Date.now();
    let windowBytes = 0;
    while (offset < task.size) {
      const chunk = file.slice(offset, offset + chunkSize);
      const chunkHash = await hashBlob(chunk, signal);
      await transfersApi.appendChunk(remote.id, offset, chunk, chunkHash, signal);
      offset += chunk.size;
      windowBytes += chunk.size;
      const elapsed = Date.now() - windowStart;
      const speed = elapsed >= SPEED_WINDOW ? Math.round((windowBytes * 1000) / elapsed) : task.speed;
      if (elapsed >= SPEED_WINDOW) {
        windowStart = Date.now();
        windowBytes = 0;
      }
      patchTask(key, { offset, speed });
    }

    signal.throwIfAborted();
    await transfersApi.completeUpload(remote.id, checksum, task.key);
    patchTask(key, {
      phase: "done",
      speed: 0,
      file: undefined,
      completedAt: Date.now(),
      offset: task.size,
    });
    invalidateLibrary(task.media);
  } catch (error) {
    if (signal.aborted) {
      // 暂停与取消由对应操作写入最终状态，这里只清理速度。
      patchTask(key, { speed: 0 });
      return;
    }
    const conflict =
      error instanceof ApiError &&
      error.status === 409 &&
      (getTask(key)?.offset ?? 0) >= task.size;
    patchTask(key, {
      phase: conflict ? "conflict" : "failed",
      speed: 0,
      error: describe(error),
    });
  } finally {
    if (getTask(key)?.controller === controller) {
      patchTask(key, { controller: undefined });
    }
  }
}

function pump() {
  const { tasks } = useTransfers.getState();
  for (const task of tasks) {
    if (running >= CONCURRENCY) return;
    if (task.phase !== "queued") continue;
    running++;
    void run(task.key).finally(() => {
      running--;
      pump();
    });
  }
}

export const useTransfers = create<TransfersState>()((set, get) => ({
  tasks: [],
  restored: false,

  addFiles: (files, parent, media = false) => {
    set((state) => ({
      tasks: [
        ...state.tasks,
        ...files.map((file) => {
          const relative =
            (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
            "";
          const parts = relative.split("/").filter(Boolean);
          parts.pop();
          return {
          key: crypto.randomUUID(),
          file,
          name: file.name,
          parent,
          dirs: parts,
          media: media
            ? file.type.startsWith("video/")
              ? ("video" as const)
              : ("photo" as const)
            : null,
          size: file.size,
          offset: 0,
          speed: 0,
          phase: "queued" as const,
          createdAt: Date.now(),
          };
        }),
      ],
    }));
    pump();
  },

  attachFile: (key, file) => {
    const task = getTask(key);
    if (!task) return;
    if (file.size !== task.size) {
      patchTask(key, {
        phase: "failed",
        error: "文件大小与原任务不一致，请选择同一文件",
      });
      return;
    }
    patchTask(key, { file, phase: "queued", error: "" });
    pump();
  },

  restore: async () => {
    if (get().restored) return;
    set({ restored: true });
    try {
      const { items } = await transfersApi.listUploads();
      const existing = new Set(get().tasks.map((task) => task.id));
      const restored: TransferTask[] = items
        .filter((session) => !existing.has(session.id))
        .map((session) => ({
          key: crypto.randomUUID(),
          id: session.id,
          name: session.name,
          parent: session.parent_id,
          dirs: [],
          media:
            session.kind === "photo" || session.kind === "video"
              ? session.kind
              : null,
          size: session.size,
          hash: session.sha256 ?? undefined,
          offset: session.offset,
          speed: 0,
          phase:
            session.state === "conflict"
              ? "conflict"
              : session.state === "corrupt"
                ? "failed"
                : "missing",
          error:
            session.state === "conflict"
              ? "目标位置已有同名文件"
              : session.state === "corrupt"
                ? "服务端暂存内容校验失败"
                : "浏览器刷新后需要重新选择文件才能继续",
          createdAt: Date.now(),
        }));
      if (restored.length > 0) {
        set((state) => ({ tasks: [...restored, ...state.tasks] }));
      }
    } catch {
      // 恢复失败不应阻塞浏览；用户可在传输面板手动重试。
      set({ restored: false });
    }
  },

  pause: (key) => {
    const task = getTask(key);
    if (!task) return;
    task.controller?.abort();
    patchTask(key, { phase: "paused", speed: 0, controller: undefined });
  },

  resume: (key) => {
    const task = getTask(key);
    if (!task || !["paused", "failed"].includes(task.phase)) return;
    patchTask(key, { phase: "queued", error: "" });
    pump();
  },

  retry: (key) => {
    const task = getTask(key);
    if (!task) return;
    patchTask(key, { phase: "queued", error: "" });
    pump();
  },

  cancel: async (key) => {
    const task = getTask(key);
    if (!task) return;
    task.controller?.abort();
    set((state) => ({ tasks: state.tasks.filter((row) => row.key !== key) }));
    if (task.id && task.phase !== "done") {
      try {
        await transfersApi.cancelUpload(task.id);
      } catch (error) {
        if (!(error instanceof ApiError && [404, 410].includes(error.status))) {
          // 服务端会话可能已完成或过期；本地任务已移除，不重新插入失败项。
        }
      }
    }
  },

  rename: async (key, name) => {
    const task = getTask(key);
    if (!task?.id || !task.hash) return;
    try {
      await transfersApi.retargetUpload(task.id, task.parent, name);
      patchTask(key, { name });
      await transfersApi.completeUpload(task.id, task.hash, task.key);
      patchTask(key, {
        phase: "done",
        speed: 0,
        file: undefined,
        completedAt: Date.now(),
      });
      invalidateLibrary(task.media);
    } catch (error) {
      patchTask(key, {
        phase: "failed",
        error: describe(error),
        speed: 0,
      });
    }
  },

  remove: (key) =>
    set((state) => ({ tasks: state.tasks.filter((task) => task.key !== key) })),

  clearFinished: () =>
    set((state) => ({
      tasks: state.tasks.filter((task) => task.phase !== "done"),
    })),

  reset: () => {
    get().tasks.forEach((task) => task.controller?.abort());
    set({ tasks: [], restored: false });
  },
}));

export const activeTransfers = (tasks: TransferTask[]) =>
  tasks.filter(
    (task) => task.phase !== "done" && task.phase !== "failed",
  );

export const transferProgress = (task: TransferTask) =>
  task.size > 0 ? Math.min(1, task.offset / task.size) : 0;
