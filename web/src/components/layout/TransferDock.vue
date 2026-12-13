<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { ArrowDownUp, ChevronDown, ChevronUp, X } from "@lucide/vue";
import { formatSize } from "@/api/client";
import { useTransfers, type Transfer } from "@/stores/transfers";
import Button from "@/components/ui/Button.vue";
import Progress from "@/components/ui/Progress.vue";

const transfers = useTransfers();
const route = useRoute();
const collapsed = ref(false);

// 传输页本身已经展示完整列表，这里只在其他页面提供不打断操作的浮层。
const settled = ref(false);
watch(
  () => transfers.tasks.map((t) => t.phase),
  (phases, _, cleanup) => {
    settled.value = false;
    if (phases.length && phases.every((state) => state === "done")) {
      const timer = setTimeout(() => (settled.value = true), 3500);
      cleanup(() => clearTimeout(timer));
    }
  },
);
const visible = computed(
  () =>
    !settled.value && route.path !== "/transfers" && transfers.tasks.length > 0,
);
const running = computed(() =>
  transfers.tasks.filter((t) => t.phase !== "done"),
);

function percent(task: Transfer) {
  return task.size ? Math.round((task.offset / task.size) * 100) : 0;
}

const phaseLabel: Record<string, string> = {
  queued: "排队中",
  hashing: "校验中",
  uploading: "上传中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
  conflict: "重名",
  missing: "待重选文件",
};
</script>

<template>
  <div
    v-if="visible"
    class="fixed right-4 bottom-20 max-w-[90vw] z-30 w-80 overflow-hidden rounded-lg border border-line bg-surface shadow-lg"
  >
    <header class="flex items-center gap-2 border-b border-line px-3 py-2">
      <ArrowDownUp class="size-4 text-accent" />
      <span class="text-[13px] font-medium">
        {{ running.length ? `正在传输 ${running.length} 项` : "传输完成" }}
      </span>
      <span v-if="transfers.totalSpeed" class="text-xs text-fg-subtle tabular">
        {{ formatSize(transfers.totalSpeed) }}/s
      </span>
      <Button
        variant="ghost"
        size="sm"
        icon
        class="ml-auto"
        :aria-label="collapsed ? '展开传输列表' : '收起传输列表'"
        @click="collapsed = !collapsed"
      >
        <ChevronUp v-if="collapsed" />
        <ChevronDown v-else />
      </Button>
    </header>
    <ul v-if="!collapsed" class="max-h-56 overflow-auto">
      <li v-for="task in transfers.tasks" :key="task.key" class="px-3 py-2">
        <div class="flex items-center gap-2">
          <span class="min-w-0 flex-1 truncate text-xs text-fg">{{
            task.name
          }}</span>
          <span class="shrink-0 text-[11px] text-fg-subtle tabular"
            >{{ percent(task) }}%</span
          >
          <button
            v-if="task.phase !== 'done'"
            type="button"
            aria-label="取消传输"
            class="rounded-sm p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg"
            @click="transfers.cancel(task)"
          >
            <X class="size-3.5" />
          </button>
        </div>
        <Progress
          class="mt-1.5"
          :value="percent(task)"
          :tone="
            task.phase === 'failed'
              ? 'danger'
              : task.phase === 'done'
                ? 'success'
                : 'accent'
          "
          :label="`${task.name} ${phaseLabel[task.phase]}`"
        />
        <p class="mt-1 text-[11px] text-fg-subtle">
          {{ phaseLabel[task.phase] }}
          <span v-if="task.error" class="text-danger">· {{ task.error }}</span>
        </p>
      </li>
    </ul>
    <RouterLink
      to="/transfers"
      class="block border-t border-line px-3 py-2 text-center text-xs text-accent hover:bg-accent-soft"
    >
      打开传输中心
    </RouterLink>
  </div>
</template>
