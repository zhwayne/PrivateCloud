import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  clearSession as clearClientSession,
  setSession as setClientSession,
  ApiError,
} from "@/api/client";
import * as accounts from "@/api/accounts";
import type { Session } from "@/api/types";
import { queryKeys } from "@/app/queryKeys";

/** 未登录返回 null 而不是异常，登录页与守卫因此不需要区分错误类型。 */
async function fetchSession(): Promise<Session | null> {
  try {
    return await accounts.currentSession();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export function useSession() {
  return useQuery({
    queryKey: queryKeys.session,
    queryFn: fetchSession,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useSetupState() {
  return useQuery({
    queryKey: queryKeys.setup,
    queryFn: accounts.setupState,
    staleTime: Infinity,
    retry: false,
  });
}

export function useLogin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { username: string; password: string }) =>
      accounts.login(input.username, input.password),
    onSuccess: (session) => {
      setClientSession(session.csrf_token);
      client.setQueryData(queryKeys.session, session);
      client.invalidateQueries({ queryKey: queryKeys.status });
    },
  });
}

export function useSetupAdmin() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (password: string) => accounts.setupAdmin(password),
    onSuccess: () => {
      client.setQueryData(queryKeys.setup, {
        required: false,
        local: true,
      });
    },
  });
}

export function useLogout() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: accounts.logout,
    // 无论服务端是否成功，本地会话与缓存都必须立即失效。
    onSettled: () => {
      clearClientSession();
      client.cancelQueries();
      client.setQueryData(queryKeys.session, null);
      client.removeQueries({
        predicate: (query) => query.queryKey[0] !== "session",
      });
    },
  });
}

export function expiredSession(client: ReturnType<typeof useQueryClient>) {
  clearClientSession();
  client.cancelQueries();
  // 只丢弃业务缓存，保留会话键让路由守卫立即跳转。
  client.setQueryData(queryKeys.session, null);
  client.removeQueries({
    predicate: (query) => query.queryKey[0] !== "session",
  });
}
