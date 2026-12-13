import { defineStore } from "pinia";
import { computed, ref } from "vue";
import { ApiError, setSession } from "@/api/client";
import * as accounts from "@/api/accounts";
import type { Session, SetupState } from "@/api/types";

/** 会话状态：登录、首次设置、退出与失效处理集中在这里，视图只读取。 */
export const useSession = defineStore("session", () => {
  const session = ref<Session | null>(null);
  const setup = ref<SetupState | null>(null);
  const failed = ref(false);
  const ready = ref(false);
  const signedIn = computed(() => session.value !== null);
  const isAdmin = computed(() => session.value?.role === "admin");

  async function bootstrap() {
    failed.value = false;
    try {
      setup.value = await accounts.setupState();
      if (!setup.value.required) {
        session.value = await accounts.currentSession();
        setSession(session.value.csrf_token);
      }
    } catch (error) {
      failed.value = !(error instanceof ApiError && error.status === 401);
      session.value = null;
    } finally {
      ready.value = true;
    }
  }

  async function signIn(username: string, password: string) {
    if (setup.value?.required) {
      await accounts.setupAdmin(password);
      setup.value = { ...setup.value, required: false };
    }
    session.value = await accounts.login(username.trim(), password);
    setSession(session.value.csrf_token);
    return session.value;
  }

  async function signOut() {
    try {
      await accounts.logout();
    } finally {
      clear();
    }
  }

  function clear() {
    session.value = null;
    setSession("");
  }

  return {
    session,
    setup,
    failed,
    ready,
    signedIn,
    isAdmin,
    bootstrap,
    signIn,
    signOut,
    clear,
  };
});
