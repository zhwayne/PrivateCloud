/**
 * 统一 API 客户端。
 * 负责会话与 CSRF、错误归一化、可重试请求的有限退避，以及用户可读文案。
 * 业务模块只经由这里访问网络，不直接处理 Cookie、请求头或错误结构。
 */

export const API_BASE = "/api/v1";

const SESSION_EXPIRED = "pc:session-expired";

let csrfToken = "";
let epoch = new AbortController();

/** 登录、切换用户或退出时轮换请求代次，中断上一个身份的残留请求。 */
export function setSession(csrf: string) {
  csrfToken = csrf;
  epoch.abort();
  epoch = new AbortController();
}

export function clearSession() {
  csrfToken = "";
  epoch.abort();
  epoch = new AbortController();
}

/**
 * 从已有 Cookie 恢复会话时只同步 CSRF 令牌。
 * 不能调用 setSession：轮换代次会中断启动阶段同批发出的请求。
 */
export function syncSession(csrf: string) {
  csrfToken = csrf;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = "",
    public readonly details: Record<string, unknown> = {},
    public readonly requestId = "",
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export type ApiOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** 仅对幂等请求（GET 或带 Idempotency-Key 的写入）启用有限重试。 */
  retry?: boolean;
  /** 服务端的 202 有明确业务含义（如导入排队）时返回 { pending: true }。 */
  allowPending?: boolean;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function retryable(status: number) {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export async function api<T>(
  path: string,
  options: ApiOptions = {},
): Promise<T> {
  const {
    method = "GET",
    body,
    headers = {},
    signal,
    retry = false,
    allowPending = false,
  } = options;
  const binary =
    body instanceof Blob ||
    body instanceof ArrayBuffer ||
    ArrayBuffer.isView(body);
  const idempotent = method === "GET" || "Idempotency-Key" in headers;
  const attempts = retry && idempotent ? 3 : 1;
  const session = epoch.signal;
  const token = csrfToken;
  let lastError: unknown;

  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      const response = await fetch(API_BASE + path, {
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

      if (!response.ok) {
        const problem = (await response.json().catch(() => null))?.error;
        // 登录接口本身和初始会话探测不应触发全局过期处理。
        if (
          !session.aborted &&
          response.status === 401 &&
          !["/sessions", "/sessions/current", "/setup"].includes(path)
        ) {
          window.dispatchEvent(new CustomEvent(SESSION_EXPIRED));
        }
        const error = new ApiError(
          response.status,
          problem?.message || "",
          problem?.code || "",
          problem?.details || {},
          problem?.request_id || response.headers.get("X-Request-ID") || "",
        );
        if (retry && attempt < attempts - 1 && retryable(response.status)) {
          const after = Number(response.headers.get("Retry-After") || 0);
          await sleep(
            after > 0 ? Math.min(after * 1000, 3000) : 400 * (attempt + 1),
          );
          lastError = error;
          continue;
        }
        throw error;
      }

      if (response.status === 202) {
        if (allowPending) return { pending: true } as T;
        return undefined as T;
      }
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      if (signal?.aborted || session.aborted) throw error;
      lastError = error;
      if (attempt < attempts - 1) {
        await sleep(400 * (attempt + 1));
        continue;
      }
      throw error;
    }
  }
  throw lastError;
}

const STATUS_TEXT: Record<number, string> = {
  400: "请求无效",
  401: "登录已失效，请重新登录",
  403: "没有操作权限",
  404: "内容不存在或已被删除",
  409: "状态已变化，请刷新后重试",
  410: "内容已过期",
  412: "内容已被修改，请刷新后重试",
  413: "文件超出大小限制",
  415: "不支持的格式",
  422: "参数不符合要求",
  429: "操作太频繁，请稍后重试",
  507: "服务器存储空间不足",
};

/** 服务端中文错误可以直接展示；没有文案时才按状态码兜底。 */
export function describe(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return STATUS_TEXT[401]!;
    return error.message || STATUS_TEXT[error.status] || "请求失败";
  }
  if (error instanceof TypeError) return "网络中断，请检查连接后重试";
  if (error instanceof DOMException && error.name === "AbortError")
    return "操作已取消";
  if (error instanceof Error && error.message) return error.message;
  return "操作失败";
}

export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
