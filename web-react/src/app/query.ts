import { QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/api/client";

/**
 * 服务端数据缓存。
 * 重试策略由 API 客户端按幂等性和状态码决定，这里不再叠加一层，
 * 避免同一请求在弱网下被放大成多倍流量。
 */
export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      gcTime: 10 * 60_000,
      refetchOnWindowFocus: false,
      retry: false,
      throwOnError: false,
    },
    mutations: {
      retry: false,
    },
  },
});

export function isUnauthorized(error: unknown) {
  return error instanceof ApiError && error.status === 401;
}
