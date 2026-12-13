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
  | "downloading"
  | "paused"
  | "done"
  | "failed"
  | "conflict"
  | "missing";

/** File System Access API 的最小声明，避免依赖实验性的 DOM 类型。 */
export type SaveFileWritable = {
  write(data: BufferSource | Blob | string): Promise<void>;
  close(): Promise<void>;
  abort(): Promise<void>;
};

export type SaveFileHandle = {
  createWritable(options?: { keepExistingData?: boolean }): Promise<SaveFileWritable>;
};

type SaveFilePicker = (options?: {
  suggestedName?: string;
}) => Promise<SaveFileHandle>;

export type TransferDirection = "up" | "down";

export type UploadEntry = { file: File; dirs: string[] };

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
  direction: TransferDirection;
  /** 下载任务的流地址；上传任务为空。 */
  url?: string;
  /** 下载任务由用户选择的保存位置，刷新后不会保留。 */
  handle?: SaveFileHandle;
  writable?: SaveFileWritable;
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
  addEntries: (entries: UploadEntry[], parent: string, media?: boolean) => void;
  addDownload: (
    url: string,
    name: string,
    size?: number,
  ) => Promise<"task" | "cancelled" | "unsupported">;
  attachFile: (key: string, file: File) => void;
  restore: () => Promise<void>;
  pause: (key: string) => void;
  resume: (key: string) => void;
  pauseAll: () => void;
  resumeAll: () => void;
  cancelAll: () => Promise<void>;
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

async function runUpload(key: string) {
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

async function runDownload(key: string) {
  const task = getTask(key);
  if (!task || !task.url || !task.handle) return;
  const controller = new AbortController();
  const signal = controller.signal;
  patchTask(key, { controller, phase: "downloading", error: "", speed: 0 });
  let writable: SaveFileWritable | null = null;

  try {
    const response = await fetch(task.url, {
      signal,
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) {
      if (response.status === 401) {
        window.dispatchEvent(new CustomEvent("pc:session-expired"));
      }
      throw new Error(
        response.status === 409 ? "此内容需要先恢复才能下载" : "下载失败",
      );
    }
    const declared = Number(response.headers.get("content-length")) || 0;
    const total = declared > 0 ? declared : task.size;
    patchTask(key, { size: total });
    writable = await task.handle.createWritable();
    patchTask(key, { writable });
    const reader = response.body?.getReader();
    if (!reader) throw new Error("浏览器不支持流式下载");

    let received = 0;
    let windowStart = Date.now();
    let windowBytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      signal.throwIfAborted();
      await writable.write(value);
      received += value.byteLength;
      windowBytes += value.byteLength;
      const elapsed = Date.now() - windowStart;
      if (elapsed >= SPEED_WINDOW) {
        patchTask(key, {
          offset: received,
          speed: Math.round((windowBytes * 1000) / elapsed),
        });
        windowStart = Date.now();
        windowBytes = 0;
      } else {
        patchTask(key, { offset: received });
      }
    }
    await writable.close();
    writable = null;
    patchTask(key, {
      phase: "done",
      speed: 0,
      offset: received,
      size: received,
      handle: undefined,
      writable: undefined,
      completedAt: Date.now(),
    });
  } catch (error) {
    await writable?.abort().catch(() => {});
    patchTask(key, { writable: undefined, speed: 0 });
    if (signal.aborted) return;
    patchTask(key, {
      phase: "failed",
      error: describe(error),
    });
  } finally {
    if (getTask(key)?.controller === controller) {
      patchTask(key, { controller: undefined });
    }
  }
}

/** 按方向分派；下载任务不进入分块上传逻辑。 */
async function runTask(key: string) {
  const task = getTask(key);
  if (!task || task.phase !== "queued") return;
  if (task.direction === "down") {
    await runDownload(key);
    return;
  }
  await runUpload(key);
}

function pump() {
  const { tasks } = useTransfers.getState();
  for (const task of tasks) {
    if (running >= CONCURRENCY) return;
    if (task.phase !== "queued") continue;
    running++;
    void runTask(task.key).finally(() => {
      running--;
      pump();
    });
  }
}

export const useTransfers = create<TransfersState>()((set, get) => ({
  tasks: [],
  restored: false,

  addFiles: (files, parent, media = false) => {
    get().addEntries(
      files.map((file) => {
        const relative =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath ||
          "";
        const parts = relative.split("/").filter(Boolean);
        parts.pop();
        return { file, dirs: parts };
      }),
      parent,
      media,
    );
  },

  addEntries: (entries, parent, media = false) => {
    set((state) => ({
      tasks: [
        ...state.tasks,
        ...entries.map(({ file, dirs }) => ({
          key: crypto.randomUUID(),
          file,
          name: file.name,
          parent,
          dirs,
          direction: "up" as const,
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
        })),
      ],
    }));
    pump();
  },

  addDownload: async (url, name, size = 0) => {
    const picker = (
      window as unknown as { showSaveFilePicker?: SaveFilePicker }
    ).showSaveFilePicker;
    if (typeof picker !== "function") return "unsupported";
    let handle: SaveFileHandle;
    try {
      handle = await picker({ suggestedName: name });
    } catch (error) {
      return (error as DOMException | undefined)?.name === "AbortError"
        ? "cancelled"
        : "unsupported";
    }
    const task: TransferTask = {
      key: crypto.randomUUID(),
      name,
      parent: "",
      dirs: [],
      media: null,
      direction: "down",
      url,
      handle,
      size,
      offset: 0,
      phase: "queued",
      speed: 0,
      createdAt: Date.now(),
    };
    set((state) => ({ tasks: [task, ...state.tasks] }));
    pump();
    return "task";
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
          direction: "up",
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
    if (!task || task.direction === "down") return;
    task.controller?.abort();
    patchTask(key, { phase: "paused", speed: 0, controller: undefined });
  },

  resume: (key) => {
    const task = getTask(key);
    if (!task || task.direction === "down") return;
    if (!["paused", "failed"].includes(task.phase)) return;
    patchTask(key, { phase: "queued", error: "" });
    pump();
  },

  retry: (key) => {
    const task = getTask(key);
    if (!task || (task.direction === "down" && !task.handle)) return;
    patchTask(key, { phase: "queued", error: "" });
    pump();
  },

  pauseAll: () => {
    for (const task of get().tasks) {
      if (
        task.direction === "up" &&
        ["queued", "hashing", "uploading"].includes(task.phase)
      ) {
        task.controller?.abort();
        patchTask(task.key, {
          phase: "paused",
          speed: 0,
          controller: undefined,
        });
      }
    }
  },

  resumeAll: () => {
    let changed = false;
    for (const task of get().tasks) {
      if (task.direction === "up" && task.phase === "paused") {
        patchTask(task.key, { phase: "queued", error: "" });
        changed = true;
      }
    }
    if (changed) pump();
  },

  cancelAll: async () => {
    const unfinished = get().tasks.filter((task) => task.phase !== "done");
    await Promise.all(unfinished.map((task) => get().cancel(task.key)));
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
    get().tasks.forEach((task) => {
      task.controller?.abort();
      void task.writable?.abort().catch(() => {});
    });
    set({ tasks: [], restored: false });
  },
}));

/** 未完成或需要处理的传输；失败任务也必须留在面板中供重试。 */
export const activeTransfers = (tasks: TransferTask[]) =>
  tasks.filter((task) => task.phase !== "done");

export const hasActiveUploads = (tasks: TransferTask[]) =>
  tasks.some(
    (task) =>
      task.direction === "up" &&
      ["queued", "hashing", "uploading"].includes(task.phase),
  );

export const hasPausedUploads = (tasks: TransferTask[]) =>
  tasks.some((task) => task.direction === "up" && task.phase === "paused");

export const transferProgress = (task: TransferTask) =>
  task.size > 0 ? Math.min(1, task.offset / task.size) : 0;

export function supportsDownloadTasks() {
  return (
    typeof window !== "undefined" &&
    typeof (window as unknown as { showSaveFilePicker?: unknown })
      .showSaveFilePicker === "function"
  );
}

/** 浏览器不支持文件流写入时退回原生下载，并明确告知没有进度面板。 */
export function browserDownload(url: string, name: string) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
}

export async function startDownload(
  url: string,
  name: string,
  size = 0,
): Promise<"task" | "cancelled" | "unsupported"> {
  return useTransfers.getState().addDownload(url, name, size);
}
