export type Entry = {
  id: string;
  parent_id: string | null;
  kind: "file" | "folder";
  name: string;
  revision: number;
  size: number | null;
  created_at: string;
  available: boolean;
};
export type Page = {
  items: Entry[];
  root_id: string;
  next_cursor: string | null;
};
export const base = "/api/v1";
let csrf = "";
let session = new AbortController();
export function setSession(value: string) {
  session.abort();
  session = new AbortController();
  csrf = value;
}
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public offset?: number,
  ) {
    super(message);
  }
}
export async function api<T>(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  const binary = body instanceof Blob;
  const res = await fetch(base + path, {
    method,
    cache: "no-store",
    signal: signal ? AbortSignal.any([session.signal, signal]) : session.signal,
    headers: {
      ...(method === "GET" ? {} : { "X-CSRF-Token": csrf }),
      ...(body === undefined
        ? {}
        : {
            "Content-Type": binary
              ? "application/octet-stream"
              : "application/json",
          }),
      ...headers,
    },
    body: binary ? body : JSON.stringify(body),
  });
  if (!res.ok) {
    const problem = (await res.json().catch(() => null))?.error;
    if (res.status === 401 && path !== "/sessions")
      window.dispatchEvent(new Event("session-expired"));
    throw new ApiError(
      res.status,
      problem?.message || "请求失败",
      problem?.details?.offset,
    );
  }
  if (res.status === 202) return { pending: true } as T;
  return res.status === 204 ? (undefined as T) : res.json();
}
export function size(n: number | null) {
  if (n === null) return "—";
  let i = 0;
  while (n >= 1024 && i < 4) {
    n /= 1024;
    i++;
  }
  return (i ? n.toFixed(1) : n) + " " + ["B", "KB", "MB", "GB", "TB"][i];
}
export function description(e: unknown) {
  if (e instanceof ApiError)
    return (
      (
        {
          409: "名称或状态冲突，请刷新后重试",
          412: "文件已变更，请刷新后重试",
          507: "服务器空间不足",
          429: "操作太频繁，请稍后重试",
        } as Record<number, string>
      )[e.status] ?? e.message
    );
  return e instanceof TypeError
    ? "连接中断，请检查网络"
    : e instanceof Error
      ? e.message
      : "操作失败";
}
export function selection(items: Entry[], ids: string[]) {
  return items.filter((item) => ids.includes(item.id));
}
