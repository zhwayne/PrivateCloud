<script setup lang="ts">
/**
 * 网盘文件浏览器。
 * 列表与网格共用一个虚拟化容器：无论目录多大，DOM 里只保留可视区的行。
 * 框选按内容坐标纯计算命中，不依赖 DOM 节点，因此虚拟化不会让选区错位。
 */
import { computed, ref, watch } from "vue";
import { useVirtualizer } from "@tanstack/vue-virtual";
import { useElementSize } from "@vueuse/core";
import type { Component } from "vue";
import { Download } from "@lucide/vue";
import type { Node } from "@/api/types";
import { formatSize, formatSmart } from "@/api/client";
import { previewUrl } from "@/api/drive";
import { cn } from "@/lib/cn";
import type { MenuItem } from "@/lib/menu";
import { useMarquee, type Rect } from "@/composables/useMarquee";
import Checkbox from "@/components/ui/Checkbox.vue";
import ContextMenu from "@/components/ui/ContextMenu.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import Spinner from "@/components/ui/Spinner.vue";
import FileIcon from "./FileIcon.vue";
import FileThumbnail from "./FileThumbnail.vue";

const ROW_HEIGHT = 40;
const CELL_WIDTH = 176;
const CELL_HEIGHT = 196;
const GAP = 12;
const PADDING = 16;
const DRAG_TYPE = "application/x-privatecloud-nodes";

const props = withDefaults(
  defineProps<{
    items: Node[];
    view: "list" | "grid";
    selected: Set<string>;
    /** 右键菜单内容由父组件根据当前目标计算。 */
    menuItems: MenuItem[];
    /** 正在重命名的节点 ID。 */
    renaming?: string;
    loading?: boolean;
    loadingMore?: boolean;
    hasMore?: boolean;
    emptyTitle: string;
    emptyDescription?: string;
    emptyIcon?: Component;
    /** 回收站等只读场景：禁用拖拽与拖入上传。 */
    readOnly?: boolean;
    /** 列表里是否显示下载入口。 */
    downloadable?: boolean;
  }>(),
  {
    renaming: "",
    loading: false,
    loadingMore: false,
    hasMore: false,
    emptyDescription: undefined,
    emptyIcon: undefined,
    readOnly: false,
    downloadable: true,
  },
);

const emit = defineEmits<{
  open: [node: Node];
  select: [ids: string[], mode: "replace" | "add" | "toggle"];
  menu: [node: Node | null];
  menuSelect: [item: MenuItem];
  loadMore: [];
  rename: [id: string, name: string];
  cancelRename: [];
  upload: [files: File[]];
  dropNodes: [ids: string[], target: Node];
}>();

const container = ref<HTMLElement | null>(null);
const { width } = useElementSize(container);

/** 网格四周留白；列表没有留白，偏移量为 0。 */
const inset = computed(() => (props.view === "grid" ? PADDING : 0));

const columns = computed(() =>
  props.view === "grid"
    ? Math.max(
        2,
        Math.floor((width.value - PADDING * 2 + GAP) / (CELL_WIDTH + GAP)),
      )
    : 1,
);

const rowHeight = computed(() =>
  props.view === "grid" ? CELL_HEIGHT : ROW_HEIGHT,
);
const rowGap = computed(() => (props.view === "grid" ? GAP : 0));

const virtualizer = useVirtualizer(
  computed(() => ({
    count: props.items.length,
    getScrollElement: () => container.value,
    estimateSize: () => rowHeight.value,
    lanes: columns.value,
    gap: rowGap.value,
    overscan: 6,
    getItemKey: (index: number) => props.items[index]?.id ?? index,
  })),
);

const rows = computed(() =>
  virtualizer.value.getVirtualItems().filter((row) => props.items[row.index]),
);
const totalSize = computed(
  () => virtualizer.value.getTotalSize() + inset.value * 2,
);

// 滚动接近末尾时提前取下一页，避免用户看到「加载更多」。
watch(rows, (current) => {
  const last = current.at(-1);
  if (!last || !props.hasMore || props.loadingMore) return;
  if (last.index >= props.items.length - 24) emit("loadMore");
});

const anchor = ref("");
const dragOver = ref("");
const dropActive = ref(false);
const renameValue = ref("");

watch(
  () => props.renaming,
  (id) => {
    renameValue.value = props.items.find((item) => item.id === id)?.name ?? "";
  },
);

function indexOf(id: string) {
  return props.items.findIndex((item) => item.id === id);
}

function selectRow(node: Node, event: MouseEvent) {
  if (event.shiftKey && anchor.value) {
    const from = indexOf(anchor.value);
    const to = indexOf(node.id);
    if (from >= 0 && to >= 0) {
      const [lo, hi] = from < to ? [from, to] : [to, from];
      emit(
        "select",
        props.items.slice(lo, hi + 1).map((item) => item.id),
        event.metaKey || event.ctrlKey ? "add" : "replace",
      );
      return;
    }
  }
  if (event.metaKey || event.ctrlKey) {
    emit("select", [node.id], "toggle");
    anchor.value = node.id;
    return;
  }
  emit("select", [node.id], "replace");
  anchor.value = node.id;
}

function toggleRow(node: Node) {
  emit("select", [node.id], "toggle");
  anchor.value = node.id;
}

function onContextMenu(event: MouseEvent) {
  const row = (event.target as HTMLElement).closest<HTMLElement>(
    "[data-node-row]",
  );
  const node = row
    ? props.items.find((item) => item.id === row.dataset.nodeRow)
    : null;
  if (!node || !props.selected.has(node.id))
    emit("select", node ? [node.id] : [], "replace");
  emit("menu", node ?? null);
}

/** 框选命中：按内容坐标计算，虚拟化只渲染可视区也不会漏选。 */
function hitTest(rect: Rect): string[] {
  const ids: string[] = [];
  const cols = columns.value;
  const itemWidth = props.view === "grid" ? CELL_WIDTH : width.value;
  props.items.forEach((item, index) => {
    const row = Math.floor(index / cols);
    const col = index % cols;
    const top = inset.value + row * (rowHeight.value + rowGap.value);
    const left =
      inset.value + (props.view === "grid" ? col * (CELL_WIDTH + GAP) : 0);
    const overlap =
      rect.x < left + itemWidth &&
      rect.x + rect.width > left &&
      rect.y < top + rowHeight.value &&
      rect.y + rect.height > top;
    if (overlap) ids.push(item.id);
  });
  return ids;
}

const marquee = useMarquee({
  container,
  isBackground: (event) =>
    !(event.target as HTMLElement).closest("[data-node-row]"),
  onUpdate: (rect) => {
    if (rect) emit("select", hitTest(rect), "replace");
  },
  onEnd: () => {
    anchor.value = "";
  },
});

watch(container, (element, previous) => {
  if (previous) marquee.detach(previous);
  if (element) marquee.attach(element);
});

const marqueeStyle = computed(() => {
  const rect = marquee.rect.value;
  if (!rect) return null;
  return {
    transform: `translate(${rect.x}px, ${rect.y}px)`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
  };
});

// 拖拽：内部节点拖到文件夹上移动，外部文件拖到空白处上传。
function onDragStart(event: DragEvent, node: Node) {
  if (props.readOnly || !event.dataTransfer) return;
  const ids = props.selected.has(node.id) ? [...props.selected] : [node.id];
  event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(ids));
  event.dataTransfer.effectAllowed = "move";
}

function onDragOverNode(event: DragEvent, node: Node) {
  if (props.readOnly || node.kind !== "folder" || !event.dataTransfer) return;
  if (!event.dataTransfer.types.includes(DRAG_TYPE)) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "move";
  dragOver.value = node.id;
}

function onDropNode(event: DragEvent, node: Node) {
  dragOver.value = "";
  if (props.readOnly || node.kind !== "folder" || !event.dataTransfer) return;
  const raw = event.dataTransfer.getData(DRAG_TYPE);
  if (!raw) return;
  event.preventDefault();
  event.stopPropagation();
  try {
    const ids = (JSON.parse(raw) as string[]).filter((id) => id !== node.id);
    if (ids.length) emit("dropNodes", ids, node);
  } catch {
    // 外部拖入的数据不是本组件写入的，忽略即可。
  }
}

function onDragOverContainer(event: DragEvent) {
  if (props.readOnly || !event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "copy";
  dropActive.value = true;
}

function onDropContainer(event: DragEvent) {
  dropActive.value = false;
  if (props.readOnly) return;
  const files = event.dataTransfer?.files;
  if (files?.length) {
    event.preventDefault();
    emit("upload", [...files]);
  }
}

function commitRename() {
  const id = props.renaming;
  if (!id) return;
  const name = renameValue.value.trim();
  const node = props.items.find((item) => item.id === id);
  if (!name || name === node?.name) {
    emit("cancelRename");
    return;
  }
  emit("rename", id, name);
}

function isPreviewable(node: Node) {
  return (
    node.kind === "file" &&
    /\.(jpe?g|png|gif|webp|bmp|avif|mp4|mov|m4v|webm|mkv)$/i.test(node.name)
  );
}

function cellStyle(row: { start: number; lane: number }) {
  const left =
    inset.value + (props.view === "grid" ? row.lane * (CELL_WIDTH + GAP) : 0);
  return {
    transform: `translate(${left}px, ${inset.value + row.start}px)`,
    width: props.view === "grid" ? `${CELL_WIDTH}px` : undefined,
    height: `${rowHeight.value}px`,
  };
}

function scrollToNode(id: string) {
  const index = indexOf(id);
  if (index >= 0) virtualizer.value.scrollToIndex(index, { align: "center" });
}

function scrollToOffset(offset: number) {
  container.value?.scrollTo({ top: offset });
}

function getScrollTop() {
  return container.value?.scrollTop ?? 0;
}

defineExpose({ scrollToNode, scrollToOffset, getScrollTop });
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <div
      v-if="view === 'list' && items.length"
      class="flex h-8 shrink-0 items-center gap-2 border-b border-line px-4 text-[11px] font-medium text-fg-subtle"
    >
      <span class="w-4" />
      <span class="min-w-0 flex-1">名称</span>
      <span class="w-20 md:w-24 text-right">大小</span>
      <span class="hidden md:block w-32 text-right">{{
        items[0]?.trashed_at ? "删除时间" : "创建时间"
      }}</span>
      <span class="w-7" />
    </div>

    <ContextMenu :items="menuItems" @select="emit('menuSelect', $event)">
      <div
        ref="container"
        role="region"
        aria-label="文件列表"
        class="relative min-h-0 flex-1 overflow-auto outline-none"
        :class="dropActive && 'ring-2 ring-accent/40 ring-inset'"
        @contextmenu="onContextMenu"
        @dragover="onDragOverContainer"
        @dragleave.self="dropActive = false"
        @drop="onDropContainer"
      >
        <div v-if="loading" class="flex h-40 items-center justify-center">
          <Spinner size="lg" />
        </div>
        <EmptyState
          v-else-if="!items.length"
          :icon="emptyIcon"
          :title="emptyTitle"
          :description="emptyDescription"
        >
          <slot name="empty" />
        </EmptyState>
        <div v-else class="relative" :style="{ height: `${totalSize}px` }">
          <div
            v-for="row in rows"
            :key="String(row.key)"
            :data-node-row="items[row.index].id"
            :draggable="!readOnly"
            class="absolute top-0 left-0 flex items-center"
            :class="
              view === 'grid' ? 'flex-col justify-start' : 'w-full gap-2 px-4'
            "
            :style="cellStyle(row)"
            @dragstart="onDragStart($event, items[row.index])"
            @dragover="onDragOverNode($event, items[row.index])"
            @dragleave="dragOver === items[row.index].id && (dragOver = '')"
            @drop="onDropNode($event, items[row.index])"
            @click="selectRow(items[row.index], $event)"
            @dblclick="emit('open', items[row.index])"
          >
            <template v-if="view === 'list'">
              <Checkbox
                :model-value="selected.has(items[row.index].id)"
                :aria-label="`选择 ${items[row.index].name}`"
                @click.stop
                @update:model-value="toggleRow(items[row.index])"
              />
              <div
                class="flex min-w-0 flex-1 items-center gap-2 rounded-sm px-1"
                :class="cn(selected.has(items[row.index].id) && 'text-accent')"
              >
                <FileIcon
                  :name="items[row.index].name"
                  :kind="items[row.index].kind"
                />
                <input
                  v-if="renaming === items[row.index].id"
                  v-model="renameValue"
                  class="h-6 min-w-0 flex-1 rounded-sm border border-accent bg-surface px-1 text-[13px] text-fg outline-none"
                  autofocus
                  @click.stop
                  @keydown.enter.stop="commitRename"
                  @keydown.esc.stop="emit('cancelRename')"
                  @blur="commitRename"
                />
                <span
                  v-else
                  class="truncate text-[13px]"
                  :title="items[row.index].name"
                >
                  {{ items[row.index].name }}
                </span>
              </div>
              <span
                class="w-20 md:w-24 shrink-0 text-right text-xs text-fg-muted tabular"
              >
                {{
                  items[row.index].kind === "folder"
                    ? "—"
                    : formatSize(items[row.index].size)
                }}
              </span>
              <span
                class="hidden md:block w-32 shrink-0 text-right text-xs text-fg-muted tabular"
              >
                {{
                  formatSmart(
                    items[row.index].trashed_at || items[row.index].created_at,
                  )
                }}
              </span>
              <a
                v-if="
                  downloadable &&
                  items[row.index].kind === 'file' &&
                  items[row.index].available
                "
                :href="`/api/v1/nodes/${items[row.index].id}/content`"
                download
                aria-label="下载"
                class="flex size-7 shrink-0 items-center justify-center rounded-sm text-fg-subtle hover:bg-surface-2 hover:text-fg"
                @click.stop
              >
                <Download class="size-4" />
              </a>
              <span v-else class="w-7 shrink-0" />
            </template>

            <template v-else>
              <div
                class="relative w-full overflow-hidden rounded-md border bg-surface-2 transition-colors"
                :class="
                  cn(
                    selected.has(items[row.index].id)
                      ? 'border-accent ring-2 ring-accent/30'
                      : 'border-line',
                    dragOver === items[row.index].id && 'ring-2 ring-accent',
                  )
                "
                :style="{ height: `${CELL_HEIGHT - 44}px` }"
              >
                <FileThumbnail
                  v-if="isPreviewable(items[row.index])"
                  :src="previewUrl(items[row.index].id, 320)"
                  :cache-key="`node:${items[row.index].id}:320`"
                  :name="items[row.index].name"
                  :kind="items[row.index].kind"
                />
                <div v-else class="flex size-full items-center justify-center">
                  <FileIcon
                    :name="items[row.index].name"
                    :kind="items[row.index].kind"
                    :size="40"
                  />
                </div>
                <Checkbox
                  class="absolute top-2 left-2"
                  :model-value="selected.has(items[row.index].id)"
                  :aria-label="`选择 ${items[row.index].name}`"
                  @click.stop
                  @update:model-value="toggleRow(items[row.index])"
                />
              </div>
              <input
                v-if="renaming === items[row.index].id"
                v-model="renameValue"
                class="mt-1.5 h-6 w-full rounded-sm border border-accent bg-surface px-1 text-center text-[13px] text-fg outline-none"
                autofocus
                @click.stop
                @keydown.enter.stop="commitRename"
                @keydown.esc.stop="emit('cancelRename')"
                @blur="commitRename"
              />
              <p
                v-else
                class="mt-1.5 w-full truncate px-1 text-center text-xs"
                :class="
                  selected.has(items[row.index].id) ? 'text-accent' : 'text-fg'
                "
                :title="items[row.index].name"
              >
                {{ items[row.index].name }}
              </p>
            </template>
          </div>

          <div
            v-if="marqueeStyle"
            class="pointer-events-none absolute top-0 left-0 rounded-xs border border-accent bg-accent/10"
            :style="marqueeStyle"
          />
        </div>

        <div v-if="loadingMore" class="flex h-10 items-center justify-center">
          <Spinner size="sm" />
        </div>
      </div>
    </ContextMenu>
  </div>
</template>
