<script setup lang="ts">
/**
 * 应用外壳的入口。
 * 登录态决定渲染登录页还是带侧栏的主界面；会话失效时统一退回登录页。
 */
import { onBeforeUnmount, watch } from "vue";
import { useRouter } from "vue-router";
import { useSession } from "@/stores/session";
import { usePrefs } from "@/stores/prefs";
import { useTransfers } from "@/stores/transfers";
import AppShell from "@/components/layout/AppShell.vue";

import { clearPreviewCache } from "@/composables/usePreview";
import { useQueryClient } from "@tanstack/vue-query";
import { toast } from "@/lib/toast";
const cache = useQueryClient();
const session = useSession();
const prefs = usePrefs();
const transfers = useTransfers();
const router = useRouter();

watch(
  () => session.signedIn,
  (signedIn) => {
    if (signedIn) {
      // 刷新页面后从服务端恢复未完成的上传会话。
      void transfers.restore().catch(() => {
        if (session.signedIn) toast.error("未能读取待续传任务，请刷新重试");
      });
      return;
    }
    clearPreviewCache();
    cache.clear();
    prefs.reset();
    transfers.reset();
    void router.replace("/login");
  },
  { immediate: true },
);

function onExpired() {
  session.clear();
}

window.addEventListener("session-expired", onExpired);
onBeforeUnmount(() => window.removeEventListener("session-expired", onExpired));
</script>

<template>
  <AppShell v-if="session.signedIn" />
  <RouterView v-else-if="$route.path === '/login'" />
</template>
