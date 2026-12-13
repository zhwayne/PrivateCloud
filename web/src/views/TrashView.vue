<script setup lang="ts">
/**
 * 回收站。
 * 「恢复全部」与「清空回收站」是独立入口，不要求先加载全部条目：
 * 数量与占用来自服务端统计，永久删除前先取影响范围再确认。
 */
import { computed, ref, watch } from "vue";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/vue-query";
import { CheckSquare, RefreshCw, RotateCcw, Trash2 } from "@lucide/vue";
import type { Node } from "@/api/types";
import {
  batchPurge,
  batchPurgeScope,
  emptyTrash,
  listTrash,
  purgeScope,
  restoreAllTrash,
  trashSummary,
} from "@/api/drive";
import { describe, formatSize } from "@/api/client";
import { runNodeBatch } from "@/lib/batch";
import { toast } from "@/lib/toast";
import type { MenuItem } from "@/lib/menu";
import { modKey, useShortcuts } from "@/composables/useShortcuts";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import SelectionBar from "@/components/ui/SelectionBar.vue";
import FileBrowser from "@/components/drive/FileBrowser.vue";

const cache = useQueryClient();

const listing = useInfiniteQuery({
  queryKey: ["drive", "trash"],
  initialPageParam: "",
  queryFn: ({ pageParam }) =>
    listTrash({ cursor: pageParam || undefined, limit: 100 }),
  getNextPageParam: (page) => page.next_cursor,
});

const summary = useQuery({
  queryKey: ["drive", "trash-summary"],
  queryFn: trashSummary,
});

const items = computed(
  () => listing.data.value?.pages.flatMap((page) => page.items) ?? [],
);
const selected = ref<Set<string>>(new Set());
const selectedNodes = computed(() =>
  items.value.filter((node) => selected.value.has(node.id)),
);
const menuTarget = ref<Node | null>(null);
const busy = ref(false);
const browser = ref<InstanceType<typeof FileBrowser>>();

const purge = ref<{
  count: number;
  bytes: number;
  confirmation: string;
  items: Node[] | null;
} | null>(null);

function applySelection(ids: string[], mode: "replace" | "add" | "toggle") {
  const next = new Set(mode === "replace" ? [] : selected.value);
  for (const id of ids) {
    if (mode === "toggle" && next.has(id)) next.delete(id);
    else next.add(id);
  }
  selected.value = next;
}

async function refresh() {
  selected.value = new Set();
  await Promise.all([
    cache.invalidateQueries({ queryKey: ["drive", "trash"] }),
    cache.invalidateQueries({ queryKey: ["drive", "trash-summary"] }),
  ]);
}

async function restore(nodes: Node[]) {
  if (!nodes.length) return;
  busy.value = true;
  try {
    const { updated, failed } = await runNodeBatch("restore", nodes);
    await refresh();
    if (failed.length) {
      toast.error(`${failed.length} 项无法恢复`, {
        description: "原位置可能已被删除或存在同名文件",
      });
    }
    if (updated.length) toast.success(`已恢复 ${updated.length} 项`);
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

const restoreOpen = ref(false);
async function restoreAll() {
  restoreOpen.value = false;
  busy.value = true;
  try {
    const result = await restoreAllTrash();
    await refresh();
    if (result.failed.length) {
      toast.error(`${result.failed.length} 项无法恢复`, {
        description: result.failed.map((row) => row.name).join("、"),
      });
    }
    if (result.restored) toast.success(`已恢复 ${result.restored} 项`);
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

/** 永久删除前先向服务端取影响范围，确认框里展示真实数量与占用。 */
async function askPurge(nodes: Node[] | null) {
  if (busy.value || (nodes && !nodes.length)) return;
  busy.value = true;
  try {
    if (nodes && nodes.length > 500) {
      toast.warning(
        "单次最多永久删除 500 项。要清空全部内容，请选择清空回收站。",
      );
      return;
    }
    const scope = nodes?.length
      ? await batchPurgeScope(
          nodes.map((node) => ({ node: node.id, revision: node.revision })),
        )
      : await purgeScope();
    if (scope.count === 0) {
      toast.info("回收站已经是空的");
      return;
    }
    purge.value = { ...scope, items: nodes?.length ? nodes : null };
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

async function confirmPurge() {
  if (!purge.value) return;
  busy.value = true;
  try {
    const target = purge.value;
    const result = target.items
      ? await batchPurge(
          target.items.map((node) => ({
            node: node.id,
            revision: node.revision,
          })),
          target.confirmation,
        )
      : await emptyTrash(target.confirmation);
    purge.value = null;
    await refresh();
    toast.success(`已永久删除 ${result.count} 项`);
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

const menuItems = computed<MenuItem[]>(() => {
  if (!menuTarget.value) {
    return [
      { key: "restore-all", label: "恢复全部", icon: RotateCcw },
      { key: "empty", label: "清空回收站", icon: Trash2, danger: true },
      { key: "sep", separator: true },
      {
        key: "select-all",
        label: "全选",
        icon: CheckSquare,
        shortcut: `${modKey}A`,
      },
    ];
  }
  return [
    { key: "restore", label: "恢复", icon: RotateCcw },
    { key: "sep2", separator: true },
    { key: "purge", label: "永久删除", icon: Trash2, danger: true },
  ];
});

async function selectAll() {
  if (busy.value) return;
  busy.value = true;
  try {
    while (listing.hasNextPage.value) {
      const result = await listing.fetchNextPage({ cancelRefetch: false });
      if (result.isError) throw result.error;
    }
    applySelection(
      items.value.map((node) => node.id),
      "replace",
    );
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}
function onMenuSelect(item: MenuItem) {
  const nodes = selectedNodes.value;
  switch (item.key) {
    case "restore":
      void restore(nodes);
      break;
    case "restore-all":
      restoreOpen.value = true;
      break;
    case "purge":
      void askPurge(nodes);
      break;
    case "empty":
      void askPurge(null);
      break;
    case "select-all":
      void selectAll();
      break;
  }
}

useShortcuts(() => [
  {
    key: "a",
    meta: true,
    handler: () => void selectAll(),
  },
  { key: "escape", handler: () => (selected.value = new Set()) },
  { key: "delete", handler: () => void askPurge(selectedNodes.value) },
]);

watch(items, (list) => {
  // 列表刷新后清掉已不存在的选中项，避免对看不见的范围执行操作。
  const alive = new Set(list.map((node) => node.id));
  selected.value = new Set([...selected.value].filter((id) => alive.has(id)));
});
</script>

<template>
  <div class="relative flex h-full min-h-0 flex-col">
    <PageHeader>
      <div class="min-w-0 flex-1">
        <h1 class="text-[14px] font-semibold">文件回收站</h1>
        <p class="text-xs text-fg-muted">
          删除的项目会保留在这里，可以随时恢复；永久删除后无法找回。
        </p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        icon
        aria-label="刷新"
        :loading="listing.isFetching.value && !listing.isFetchingNextPage.value"
        @click="refresh"
      >
        <RefreshCw />
      </Button>
    </PageHeader>

    <div
      class="flex min-h-10 flex-wrap py-1 shrink-0 items-center gap-2 border-b border-line px-4"
    >
      <Button
        size="sm"
        :disabled="!summary.data.value?.items || busy"
        @click="restoreOpen = true"
      >
        <RotateCcw />恢复全部
      </Button>
      <Button
        size="sm"
        variant="danger-ghost"
        :disabled="!summary.data.value?.items || busy"
        @click="askPurge(null)"
      >
        <Trash2 />清空回收站
      </Button>
      <Button size="sm" variant="ghost" :disabled="busy" @click="selectAll"
        >全选</Button
      >
      <span class="ml-auto text-xs text-fg-subtle tabular">
        <template v-if="summary.data.value">
          {{ summary.data.value.items }} 项 · 共
          {{ summary.data.value.nodes }} 个对象 ·
          {{ formatSize(summary.data.value.bytes) }}
        </template>
      </span>
    </div>

    <p
      v-if="listing.isError.value"
      class="border-b border-danger/30 bg-danger-soft px-4 py-2 text-xs text-danger"
      role="alert"
    >
      无法读取回收站
    </p>

    <FileBrowser
      ref="browser"
      :items="items"
      view="list"
      :selected="selected"
      :menu-items="menuItems"
      :loading="listing.isPending.value"
      :loading-more="listing.isFetchingNextPage.value"
      :has-more="!!listing.hasNextPage.value"
      empty-title="回收站是空的"
      empty-description="删除的文件会出现在这里，可以随时恢复。"
      :empty-icon="Trash2"
      read-only
      :downloadable="false"
      @select="applySelection"
      @menu="menuTarget = $event"
      @menu-select="onMenuSelect"
      @load-more="listing.fetchNextPage()"
    />

    <SelectionBar
      :count="selected.size"
      :busy="busy"
      @clear="selected = new Set()"
    >
      <Button size="sm" variant="ghost" @click="restore(selectedNodes)">
        <RotateCcw />恢复
      </Button>
      <Button size="sm" variant="danger-ghost" @click="askPurge(selectedNodes)">
        <Trash2 />永久删除
      </Button>
    </SelectionBar>

    <ConfirmDialog
      v-model:open="restoreOpen"
      title="恢复全部文件"
      description="将恢复文件回收站中的全部文件和文件夹，包括尚未加载的项目。"
      confirm-label="恢复全部"
      @confirm="restoreAll"
    />
    <ConfirmDialog
      :open="!!purge"
      title="永久删除"
      :description="`将永久删除 ${purge?.count ?? 0} 个对象，占用 ${formatSize(purge?.bytes ?? 0)} 空间。删除后无法恢复。`"
      confirm-label="永久删除"
      danger
      :busy="busy"
      @update:open="!$event && (purge = null)"
      @confirm="confirmPurge"
    />
  </div>
</template>
