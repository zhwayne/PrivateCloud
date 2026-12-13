<script setup lang="ts">
import { useMediaQuery } from "@vueuse/core";
import { useRoute } from "vue-router";
import {
  DialogRoot,
  DialogPortal,
  DialogOverlay,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from "reka-ui";
import { Menu } from "@lucide/vue";
import { ref, watch } from "vue";
import { ToastProvider } from "reka-ui";
import { toastManager } from "@/lib/toast";
import { useShortcuts } from "@/composables/useShortcuts";
import Sidebar from "./Sidebar.vue";
import GlobalSearch from "./GlobalSearch.vue";
import TransferDock from "./TransferDock.vue";
import Toaster from "@/components/ui/Toaster.vue";

const mobile = useMediaQuery("(max-width: 767px)");
const nav = ref(false);
const route = useRoute();
watch(
  () => route.fullPath,
  () => (nav.value = false),
);
const searchOpen = ref(false);

useShortcuts(() => [
  {
    key: "k",
    meta: true,
    handler: () => (searchOpen.value = true),
    allowInInput: true,
  },
]);
</script>

<template>
  <ToastProvider :toast-manager="toastManager" :duration="5000">
    <div class="flex h-full overflow-hidden bg-bg">
      <Sidebar v-if="!mobile" />
      <DialogRoot v-else v-model:open="nav">
        <DialogTrigger
          class="absolute top-1 left-1 z-10 grid size-10 place-items-center rounded-md bg-surface"
          aria-label="打开导航"
          ><Menu class="size-5"
        /></DialogTrigger>
        <DialogPortal>
          <DialogOverlay class="fixed inset-0 z-40 bg-overlay/45" />
          <DialogContent
            class="fixed inset-y-0 left-0 z-50"
            :aria-describedby="undefined"
          >
            <DialogTitle class="sr-only">导航</DialogTitle>
            <Sidebar
              drawer
              @click="($event.target as Element).closest('a') && (nav = false)"
            />
          </DialogContent>
        </DialogPortal>
      </DialogRoot>
      <main class="relative flex min-w-0 flex-1 flex-col overflow-hidden">
        <RouterView />
      </main>
      <TransferDock />
      <GlobalSearch v-model:open="searchOpen" />
    </div>
    <Toaster />
  </ToastProvider>
</template>
