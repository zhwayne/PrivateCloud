/**
 * 统一的 API 客户端。
 * 负责：会话与 CSRF、错误归一化、可重试请求的有限退避、用户可读的错误文案。
 * 业务模块只调用这里，不直接接触 fetch。
 */

export const base = "/api/v1";

let csrf = "";
let sessionController = new AbortController();

/** 登录或退出时调用：中断在途请求并更新写请求凭证。 */
export function setSession(token: string) {
  sessionController.abort();
  sessionController = new AbortController();
  csrf = token;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = "",
    public details: Record<string, unknown> = {},
    public requestId = "",
  ) {
    super(message);
    this.name = "ApiError";
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** 仅对幂等请求（GET 或带 Idempotency-Key 的写入）重试。 */
  retry?: boolean;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 断网、限流和临时服务端错误值得重试；其余错误交给用户处理。 */
function retryable(status: number) {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export async function api<T>(
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { method = "GET", body, headers = {}, signal, retry = false } = options;
  const binary =
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body);
  const attempts =
    retry && (method === "GET" || headers["Idempotency-Key"]) ? 3 : 1;
  const session = sessionController.signal;
  const token = csrf;
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const res = await fetch(base + path, {
        method,
        cache: "no-store",
        signal: signal ? AbortSignal.any([session, signal]) : session,
        headers: {
          ...(method === "GET" ? {} : { "X-CSRF-Token": token }),
          ...(body === undefined
            ? {}
            : {
                "Content-Type": binary
                  ? "application/octet-stream"
                  : "application/json",
              }),
          ...headers,
        },
        body: binary
          ? (body as BodyInit)
          : body === undefined
            ? undefined
            : JSON.stringify(body),
      });

      if (!res.ok) {
        const problem = (await res.json().catch(() => null))?.error;
        if (!session.aborted && res.status === 401 && path !== "/sessions") {
          window.dispatchEvent(new Event("session-expired"));
        }
        const error = new ApiError(
          res.status,
          problem?.message || "请求失败",
          problem?.code || "",
          problem?.details || {},
          problem?.request_id || res.headers.get("X-Request-ID") || "",
        );
        if (retry && attempt < attempts - 1 && retryable(res.status)) {
          const after = Number(res.headers.get("Retry-After") || 0);
          await wait(
            after > 0 ? Math.min(after * 1000, 3000) : 400 * (attempt + 1),
          );
          lastError = error;
          continue;
        }
        throw error;
      }
      if (res.status === 202) return { pending: true } as T;
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    } catch (error) {
      // 网络层失败（断网、DNS、连接重置）同样按可重试处理。
      if (error instanceof ApiError) throw error;
      if (signal?.aborted || session.aborted) throw error;
      lastError = error;
      if (attempt < attempts - 1) {
        await wait(400 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

/** 把异常翻译成普通用户能理解的文案，不暴露技术细节。 */
export function describe(error: unknown): string {
  if (error instanceof ApiError) {
    const byStatus: Record<number, string> = {
      401: "登录已失效，请重新登录",
      403: "没有操作权限",
      404: "内容不存在或已被删除",
      409: "名称或状态冲突，请刷新后重试",
      410: "上传已过期，请重新上传",
      412: "内容已变更，请刷新后重试",
      413: "文件超出大小限制",
      415: "不支持的格式",
      429: "操作太频繁，请稍后重试",
      507: "服务器空间不足",
    };
    return byStatus[error.status] ?? (error.message || "请求失败");
  }
  if (error instanceof TypeError) return "网络中断，请检查连接后重试";
  if (error instanceof Error) return error.message;
  return "操作失败";
}

const units = ["B", "KB", "MB", "GB", "TB"];

/** 字节数格式化，空值显示为占位符。 */
export function formatSize(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  let n = value;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${i === 0 ? n : n.toFixed(n >= 100 ? 0 : 1)} ${units[i]}`;
}

const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

export function formatDate(value: string | number | null | undefined): string {
  if (!value) return "—";
  const date =
    typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateFormatter.format(date);
}

export function formatDateTime(
  value: string | number | null | undefined,
): string {
  if (!value) return "—";
  const date =
    typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : dateTimeFormatter.format(date);
}

/** 今天显示时间，昨天和更早显示日期，避免列表里出现无意义的年份。 */
export function formatSmart(value: string | number | null | undefined): string {
  if (!value) return "—";
  const date =
    typeof value === "number" ? new Date(value * 1000) : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return date.toLocaleTimeString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  }
  return date.getFullYear() === now.getFullYear()
    ? `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`
    : dateFormatter.format(date);
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
