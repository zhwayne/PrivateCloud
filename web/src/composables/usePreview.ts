/**
 * 预览图加载器。
 * 服务端生成预览是异步的：首次请求返回 202，客户端需要按 Retry-After 轮询。
 * 这里统一处理轮询、去重和对象 URL 缓存，组件只关心「有没有图」。
 */

let session = new AbortController();
const cache = new Map<string, string>();
const inflight = new Map<string, Promise<string | null>>();
const MAX_CACHE = 400;

function remember(key: string, url: string) {
  if (cache.has(key)) cache.delete(key);
  cache.set(key, url);
  while (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value as string;
    const url = cache.get(oldest);
    if (url) URL.revokeObjectURL(url);
    cache.delete(oldest);
  }
}

export function cachedPreview(key: string): string | undefined {
  return cache.get(key);
}

export async function loadPreview(
  key: string,
  url: string,
  signal?: AbortSignal,
): Promise<string | null> {
  signal = signal ? AbortSignal.any([session.signal, signal]) : session.signal;
  const hit = cache.get(key);
  if (hit) return hit;
  const pending = inflight.get(key);
  if (pending) return pending;

  const task = (async () => {
    for (let attempt = 0; attempt < 40; attempt++) {
      try {
        const res = await fetch(url, { credentials: "same-origin", signal });
        if (res.status === 202) {
          const wait = Number(res.headers.get("Retry-After") || 1) * 1000;
          await new Promise((resolve) =>
            setTimeout(resolve, Math.min(wait, 2000)),
          );
          continue;
        }
        if (!res.ok) return null;
        const blob = await res.blob();
        const objectUrl = URL.createObjectURL(blob);
        remember(key, objectUrl);
        return objectUrl;
      } catch (error) {
        if (signal?.aborted) return null;
        if (attempt > 3) return null;
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
    }
    return null;
  })();

  inflight.set(key, task);
  try {
    return await task;
  } finally {
    if (inflight.get(key) === task) inflight.delete(key);
  }
}

export function clearPreviewCache() {
  for (const url of cache.values()) URL.revokeObjectURL(url);
  session.abort();
  session = new AbortController();
  inflight.clear();
  cache.clear();
}

// 只取一个字节确认异步转码已完成，随后由播放器按 Range 读取。
export async function readyVideo(url: string, active: () => boolean) {
  const signal = session.signal;
  for (let i = 0; i < 40 && active() && !signal.aborted; i++) {
    const response = await fetch(url, {
      headers: { Range: "bytes=0-0" },
      signal,
    });
    await response.body?.cancel();
    if (response.status === 206) return url;
    if (response.status !== 202) break;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  return "";
}
