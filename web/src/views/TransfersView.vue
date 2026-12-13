<script setup lang="ts">
/**
 * 传输中心。
 * 队列跨页面保留，刷新后从服务端会话恢复；这里只负责展示与控制。
 */
import { computed, ref } from "vue";
import { useQuery } from "@tanstack/vue-query";
import {
  ArrowDownUp,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "@lucide/vue";
import { listNodes } from "@/api/drive";
import { describe, formatSize } from "@/api/client";
import { toast } from "@/lib/toast";
import { useTransfers, type Transfer } from "@/stores/transfers";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import Progress from "@/components/ui/Progress.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import PromptDialog from "@/components/ui/PromptDialog.vue";
import FileIcon from "@/components/drive/FileIcon.vue";

const transfers = useTransfers();
const input = ref<HTMLInputElement>();
const renaming = ref<Transfer | null>(null);
const busy = ref(false);

const root = useQuery({
  queryKey: ["drive", "root"],
  queryFn: async () => (await listNodes({ limit: 1 })).root_id,
});

const running = computed(() =>
  transfers.tasks.filter((task) => task.phase !== "done"),
);

const phaseLabel: Record<string, string> = {
  queued: "排队中",
  hashing: "校验中",
  uploading: "上传中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
  conflict: "重名冲突",
  missing: "需要重新选择文件",
};

function percent(task: Transfer) {
  return task.size ? Math.round((task.offset / task.size) * 100) : 0;
}

function addFiles(files: File[]) {
  if (!files.length || !root.data.value) return;
  transfers.add(files, root.data.value);
}

async function renameTask(name: string) {
  const task = renaming.value;
  renaming.value = null;
  if (!task) return;
  busy.value = true;
  try {
    await transfers.rename(task, name);
    toast.success("已改名并完成上传");
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <PageHeader>
      <div class="min-w-0 flex-1">
        <h1 class="text-[14px] font-semibold">传输</h1>
        <p class="text-xs text-fg-muted">
          {{
            running.length
              ? `正在进行 ${running.length} 项`
              : "没有进行中的任务"
          }}
          <span v-if="transfers.totalSpeed" class="tabular">
            · {{ formatSize(transfers.totalSpeed) }}/s
          </span>
        </p>
      </div>
      <input
        ref="input"
        type="file"
        multiple
        hidden
        @change="
          addFiles([...(($event.target as HTMLInputElement).files ?? [])]);
          ($event.target as HTMLInputElement).value = '';
        "
      />
      <Button
        size="sm"
        variant="primary"
        :disabled="!root.data.value"
        @click="input?.click()"
      >
        <Upload />添加文件
      </Button>
      <Button
        size="sm"
        variant="ghost"
        icon
        aria-label="从服务器恢复未完成的上传"
        @click="transfers.restore()"
      >
        <RefreshCw />
      </Button>
      <Button
        size="sm"
        variant="ghost"
        :disabled="!transfers.tasks.some((task) => task.phase === 'done')"
        @click="transfers.clearFinished()"
      >
        清除已完成
      </Button>
    </PageHeader>

    <div class="min-h-0 flex-1 overflow-auto">
      <EmptyState
        v-if="!transfers.tasks.length"
        :icon="ArrowDownUp"
        title="暂无传输任务"
        description="在网盘里上传文件，或点击右上角添加文件。"
      />
      <ul v-else class="divide-y divide-line">
        <li
          v-for="task in transfers.tasks"
          :key="task.key"
          class="flex items-center gap-3 px-4 py-3"
        >
          <FileIcon :name="task.name" kind="file" :size="20" />
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-2">
              <span class="truncate text-[13px] text-fg">{{ task.name }}</span>
              <span class="shrink-0 text-[11px] text-fg-subtle tabular"
                >{{ percent(task) }}%</span
              >
            </div>
            <Progress
              class="mt-1.5"
              :value="percent(task)"
              :tone="
                task.phase === 'failed' || task.phase === 'conflict'
                  ? 'danger'
                  : task.phase === 'done'
                    ? 'success'
                    : 'accent'
              "
              :label="`${task.name} ${phaseLabel[task.phase]}`"
            />
            <p class="mt-1 text-[11px] text-fg-subtle tabular">
              {{ phaseLabel[task.phase] }} · {{ formatSize(task.offset) }} /
              {{ formatSize(task.size) }}
              <span v-if="task.speed">· {{ formatSize(task.speed) }}/s</span>
              <span v-if="task.error" class="text-danger"
                >· {{ task.error }}</span
              >
            </p>
          </div>

          <div class="flex shrink-0 items-center gap-1">
            <Button
              v-if="['queued', 'hashing', 'uploading'].includes(task.phase)"
              size="sm"
              variant="ghost"
              icon
              aria-label="暂停"
              @click="transfers.pause(task)"
            >
              <Pause />
            </Button>
            <Button
              v-if="task.phase === 'paused' && task.file"
              size="sm"
              variant="ghost"
              icon
              aria-label="继续"
              @click="transfers.resume(task)"
            >
              <Play />
            </Button>
            <Button
              v-if="task.phase === 'failed' && task.file"
              size="sm"
              variant="ghost"
              @click="transfers.resume(task)"
            >
              重试
            </Button>
            <Button
              v-if="task.phase === 'conflict'"
              size="sm"
              variant="ghost"
              @click="renaming = task"
            >
              改名
            </Button>
            <label
              v-if="
                ['missing', 'failed', 'paused'].includes(task.phase) &&
                !task.file
              "
              class="inline-flex h-7 cursor-pointer items-center rounded-md border border-line px-2 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
            >
              重新选择
              <input
                type="file"
                hidden
                @change="
                  transfers.resume(
                    task,
                    ($event.target as HTMLInputElement).files?.[0],
                  );
                  ($event.target as HTMLInputElement).value = '';
                "
              />
            </label>
            <Button
              v-if="task.phase !== 'done'"
              size="sm"
              variant="ghost"
              icon
              aria-label="取消"
              @click="transfers.cancel(task)"
            >
              <X />
            </Button>
            <Button
              v-if="task.phase === 'done'"
              size="sm"
              variant="ghost"
              icon
              aria-label="移除记录"
              @click="transfers.remove(task)"
            >
              <Trash2 />
            </Button>
          </div>
        </li>
      </ul>
    </div>

    <PromptDialog
      :open="!!renaming"
      title="改名后继续上传"
      description="目标目录已存在同名文件，换一个名称即可完成上传。"
      :initial="renaming?.name ?? ''"
      confirm-label="改名并上传"
      :busy="busy"
      @update:open="!$event && (renaming = null)"
      @submit="renameTask"
    />
  </div>
</template>
