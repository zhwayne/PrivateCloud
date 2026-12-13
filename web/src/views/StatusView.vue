<script setup lang="ts">
/** 服务器状态：存储、备份校验、设备批次与已授权设备。 */
import { computed } from "vue";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  TriangleAlert,
} from "@lucide/vue";
import { listDevices, revokeDevice, serverStatus } from "@/api/accounts";
import { describe, formatDateTime, formatSize } from "@/api/client";
import { toast } from "@/lib/toast";
import { useSession } from "@/stores/session";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import Progress from "@/components/ui/Progress.vue";
import Badge from "@/components/ui/Badge.vue";
import Skeleton from "@/components/ui/Skeleton.vue";

const session = useSession();
const cache = useQueryClient();

const status = useQuery({
  queryKey: ["status"],
  queryFn: serverStatus,
  refetchInterval: 30_000,
});

const devices = useQuery({ queryKey: ["devices"], queryFn: listDevices });

const used = computed(() => {
  const data = status.data.value;
  return data ? data.total - data.free : 0;
});
const usedRatio = computed(() => {
  const data = status.data.value;
  return data && data.total ? (used.value / data.total) * 100 : 0;
});

async function revoke(id: string) {
  try {
    await revokeDevice(id);
    await cache.invalidateQueries({ queryKey: ["devices"] });
    toast.success("已撤销设备授权");
  } catch (error) {
    toast.error(describe(error));
  }
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <PageHeader>
      <div class="min-w-0 flex-1">
        <h1 class="text-[14px] font-semibold">服务器</h1>
        <p class="text-xs text-fg-muted">存储空间、备份校验与设备备份状态。</p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        icon
        aria-label="刷新"
        :loading="status.isFetching.value"
        @click="status.refetch()"
      >
        <RefreshCw />
      </Button>
    </PageHeader>

    <div class="min-h-0 flex-1 space-y-4 overflow-auto p-4">
      <section class="rounded-lg border border-line bg-surface p-4">
        <div class="flex items-center gap-2">
          <HardDrive class="size-4 text-fg-subtle" />
          <h2 class="text-[13px] font-medium">存储空间</h2>
          <Badge v-if="status.data.value?.low_space" tone="danger"
            >空间不足</Badge
          >
        </div>
        <div v-if="status.isPending.value" class="mt-3 space-y-2">
          <Skeleton class="h-3 w-48" />
          <Skeleton class="h-1.5 w-full" />
        </div>
        <template v-else-if="status.data.value">
          <p class="mt-2 text-xs text-fg-muted tabular">
            已用 {{ formatSize(used) }} /
            {{ formatSize(status.data.value.total) }}，剩余
            {{ formatSize(status.data.value.free) }}
          </p>
          <Progress
            class="mt-2"
            :value="usedRatio"
            :tone="status.data.value.low_space ? 'danger' : 'accent'"
            label="已用存储空间"
          />
          <p
            v-if="status.data.value.low_space"
            class="mt-2 flex items-center gap-1.5 text-xs text-danger"
          >
            <TriangleAlert class="size-3.5" />可用空间不足 1 GB，请清理后再上传
          </p>
          <p
            v-if="status.data.value.storage_issues"
            class="mt-2 text-xs text-warning"
          >
            启动对账发现
            {{ status.data.value.storage_issues }} 项异常，请检查服务器日志
          </p>
        </template>
        <p v-else class="mt-2 text-xs text-danger">无法读取服务器状态</p>
      </section>

      <section
        v-if="session.isAdmin"
        class="rounded-lg border border-line bg-surface p-4"
      >
        <div class="flex items-center gap-2">
          <ShieldCheck class="size-4 text-fg-subtle" />
          <h2 class="text-[13px] font-medium">备份校验</h2>
        </div>
        <p
          v-if="status.data.value?.backup"
          class="mt-2 text-xs leading-relaxed text-fg-muted"
        >
          最近校验：{{ formatDateTime(status.data.value.backup.snapshot) }} ·
          {{ status.data.value.backup.files }} 个文件 ·
          {{
            status.data.value.backup.same_volume
              ? "同卷副本"
              : "不同卷，介质独立性未验证"
          }}
          <span v-if="status.data.value.backup.issues">
            · {{ status.data.value.backup.issues }} 项提示
          </span>
        </p>
        <p v-else class="mt-2 text-xs text-fg-muted">暂无校验记录。</p>
      </section>

      <section class="rounded-lg border border-line bg-surface p-4">
        <div class="flex items-center gap-2">
          <Smartphone class="size-4 text-fg-subtle" />
          <h2 class="text-[13px] font-medium">设备备份</h2>
        </div>
        <p
          v-if="!status.data.value?.scans.length"
          class="mt-2 text-xs text-fg-muted"
        >
          还没有设备提交备份批次。
        </p>
        <ul v-else class="mt-2 divide-y divide-line">
          <li
            v-for="scan in status.data.value.scans"
            :key="scan.device + scan.epoch"
            class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-xs text-fg-muted"
          >
            <span class="font-medium text-fg"
              >设备 {{ scan.device.slice(0, 8) }}</span
            >
            <span class="tabular">第 {{ scan.sequence }} 批</span>
            <span class="tabular">{{ formatDateTime(scan.completed) }}</span>
            <Badge :tone="scan.access === 'limited' ? 'warning' : 'neutral'">
              {{ scan.access === "limited" ? "有限授权" : "完整授权" }}
            </Badge>
            <span v-if="scan.unread" class="tabular"
              >未读 {{ scan.unread }}</span
            >
            <span v-if="scan.failures" class="text-danger tabular"
              >失败 {{ scan.failures }}</span
            >
          </li>
        </ul>
      </section>

      <section class="rounded-lg border border-line bg-surface p-4">
        <h2 class="text-[13px] font-medium">已授权设备</h2>
        <p
          v-if="!devices.data.value?.items.length"
          class="mt-2 text-xs text-fg-muted"
        >
          还没有设备登录。
        </p>
        <ul v-else class="mt-2 divide-y divide-line">
          <li
            v-for="device in devices.data.value.items"
            :key="device.device_id"
            class="flex items-center gap-3 py-2"
          >
            <span class="min-w-0 flex-1 truncate text-[13px]">{{
              device.label || device.device_id
            }}</span>
            <Button
              size="sm"
              variant="danger-ghost"
              @click="revoke(device.device_id)"
            >
              撤销
            </Button>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>
