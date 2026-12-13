<script setup lang="ts">
/**
 * 网盘主视图。
 * 负责目录数据、选择状态与批量操作；列表渲染和框选交给 FileBrowser。
 * 可逆操作（移入回收站）只给轻量反馈加撤销入口，不弹确认框。
 */
import { computed, onBeforeUnmount, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/vue-query";
import {
  ArrowUpDown,
  CheckSquare,
  ChevronRight,
  Copy,
  Download,
  FileText,
  FolderInput,
  FolderOpen,
  FolderPlus,
  House,
  Images,
  LayoutGrid,
  List,
  Pencil,
  RefreshCw,
  Search,
  Trash2,
  Upload,
} from "@lucide/vue";
import type { Node } from "@/api/types";
import {
  ancestors,
  contentUrl,
  createFolder,
  importToTimeline,
  listNodes,
  renameNode,
  type NodeCategory,
} from "@/api/drive";
import { describe } from "@/api/client";
import { runNodeBatch } from "@/lib/batch";
import { toast } from "@/lib/toast";
import type { MenuItem } from "@/lib/menu";
import { usePrefs, type DriveSort } from "@/stores/prefs";
import { useTransfers } from "@/stores/transfers";
import { modKey, useShortcuts } from "@/composables/useShortcuts";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Menu from "@/components/ui/Menu.vue";
import Segmented from "@/components/ui/Segmented.vue";
import SelectionBar from "@/components/ui/SelectionBar.vue";
import PromptDialog from "@/components/ui/PromptDialog.vue";
import FileBrowser from "@/components/drive/FileBrowser.vue";
import FilePreviewDialog from "@/components/drive/FilePreviewDialog.vue";
import FolderPickerDialog from "@/components/drive/FolderPickerDialog.vue";

const CATEGORIES: { value: NodeCategory; label: string }[] = [
  { value: "image", label: "图片" },
  { value: "video", label: "视频" },
  { value: "audio", label: "音频" },
  { value: "document", label: "文档" },
  { value: "archive", label: "压缩包" },
  { value: "other", label: "其他" },
];

const route = useRoute();
const router = useRouter();
const cache = useQueryClient();
const prefs = usePrefs();
const transfers = useTransfers();

const folderId = computed(() => String(route.params.id ?? ""));
const category = computed(
  () => (route.query.category as NodeCategory) || undefined,
);
const focusId = computed(() => String(route.query.focus ?? ""));

const term = ref("");
const debounced = ref("");
let timer: ReturnType<typeof setTimeout> | undefined;
watch(term, (value) => {
  clearTimeout(timer);
  timer = setTimeout(() => (debounced.value = value.trim()), 260);
});

const listing = useInfiniteQuery({
  queryKey: computed(() => [
    "drive",
    folderId.value,
    debounced.value,
    category.value ?? "",
    prefs.driveSort,
  ]),
  initialPageParam: "",
  queryFn: ({ pageParam }) =>
    listNodes({
      parent: folderId.value || undefined,
      query: debounced.value || undefined,
      category: category.value,
      sort: prefs.driveSort,
      cursor: pageParam || undefined,
      limit: 100,
    }),
  getNextPageParam: (page) => page.next_cursor,
});

const items = computed(
  () => listing.data.value?.pages.flatMap((page) => page.items) ?? [],
);
const rootId = computed(() => listing.data.value?.pages[0]?.root_id ?? "");
const currentParent = computed(() => folderId.value || rootId.value);
const searching = computed(() => debounced.value.length > 0);

const crumbs = useQuery({
  queryKey: computed(() => ["drive", "ancestors", folderId.value]),
  enabled: computed(() => !!folderId.value),
  queryFn: () => ancestors(folderId.value),
});

const selected = ref<Set<string>>(new Set());
const selectedNodes = computed(() =>
  items.value.filter((node) => selected.value.has(node.id)),
);
const menuTarget = ref<Node | null>(null);
const renaming = ref("");
const busy = ref(false);
const newFolderOpen = ref(false);
const pickerMode = ref<"" | "move" | "copy">("");
const previewNode = ref<Node | null>(null);
const browser = ref<InstanceType<typeof FileBrowser>>();
const fileInput = ref<HTMLInputElement>();

function applySelection(ids: string[], mode: "replace" | "add" | "toggle") {
  const next = new Set(mode === "replace" ? [] : selected.value);
  for (const id of ids) {
    if (mode === "toggle" && next.has(id)) next.delete(id);
    else next.add(id);
  }
  selected.value = next;
}

function clearSelection() {
  selected.value = new Set();
}

// 切换目录、搜索或分类时选择必须清空，否则会对上一个范围执行操作。
watch([folderId, debounced, category], () => {
  clearSelection();
  renaming.value = "";
});

const scrollMemory = new Map<string, number>();
const listKey = computed(
  () =>
    `${folderId.value}|${category.value ?? ""}|${debounced.value}|${prefs.driveSort}`,
);

// 切换列表范围时记录旧位置的滚动偏移，新数据就绪后恢复，浏览完再返回不会回到顶部。
watch(listKey, (_next, previous) => {
  scrollMemory.set(previous, browser.value?.getScrollTop() ?? 0);
});

let restoredKey = "";
watch(
  () => listing.data.value,
  (data) => {
    if (!data || restoredKey === listKey.value) return;
    restoredKey = listKey.value;
    const offset = scrollMemory.get(listKey.value) ?? 0;
    requestAnimationFrame(() => browser.value?.scrollToOffset(offset));
  },
);

watch(
  () => [items.value.length, focusId.value] as const,
  ([length, focus]) => {
    if (!focus || !length) return;
    const node = items.value.find((item) => item.id === focus);
    if (!node) return;
    applySelection([node.id], "replace");
    browser.value?.scrollToNode(node.id);
    router.replace({ query: { ...route.query, focus: undefined } });
  },
);

onBeforeUnmount(() => {
  scrollMemory.set(listKey.value, browser.value?.getScrollTop() ?? 0);
});

async function refresh() {
  clearSelection();
  await cache.invalidateQueries({ queryKey: ["drive"] });
}

function isMedia(node: Node) {
  return /\.(jpe?g|png|gif|webp|heic|bmp|avif|mp4|mov|m4v|webm|mkv)$/i.test(
    node.name,
  );
}

async function open(node: Node) {
  prefs.touch({
    id: node.id,
    name: node.name,
    kind: node.kind,
    parent: node.parent_id,
  });
  if (node.kind === "folder") {
    await router.push("/files/" + node.id);
    return;
  }
  previewNode.value = node;
}

const selecting = ref(false);
async function selectAll() {
  if (selecting.value || term.value.trim() !== debounced.value) return;
  const key = listKey.value;
  selecting.value = true;
  try {
    while (listing.hasNextPage.value) {
      const result = await listing.fetchNextPage({ cancelRefetch: false });
      if (listKey.value !== key) return;
      if (result.isError) throw result.error;
    }
    applySelection(
      items.value.map((node) => node.id),
      "replace",
    );
  } catch (error) {
    toast.error(describe(error));
  } finally {
    selecting.value = false;
  }
}

function moveCursor(delta: number) {
  const list = items.value;
  if (!list.length) return;
  const current = [...selected.value][0];
  const index = current ? list.findIndex((node) => node.id === current) : -1;
  const next = list[Math.min(list.length - 1, Math.max(0, index + delta))];
  applySelection([next.id], "replace");
  browser.value?.scrollToNode(next.id);
}

async function trash(nodes: Node[]) {
  if (!nodes.length || term.value.trim() !== debounced.value) return;
  busy.value = true;
  try {
    const { updated, failed } = await runNodeBatch("trash", nodes);
    await refresh();
    if (failed.length) {
      toast.error(`${failed.length} 项未能移入回收站`, {
        description: failed.map((node) => node.name).join("、"),
      });
    }
    if (updated.length) {
      toast.undo(`已移入回收站 ${updated.length} 项`, async () => {
        const result = await runNodeBatch("restore", updated);
        await refresh();
        if (result.failed.length)
          toast.error(`${result.failed.length} 项恢复失败`);
        else toast.success("已恢复");
      });
    }
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

async function transferTo(
  nodes: Node[],
  parent: string,
  action: "move" | "copy",
) {
  if (!nodes.length || term.value.trim() !== debounced.value) return;
  busy.value = true;
  try {
    const { failed } = await runNodeBatch(action, nodes, parent);
    pickerMode.value = "";
    await refresh();
    if (failed.length) {
      applySelection(
        failed.map((node) => node.id),
        "replace",
      );
      toast.error(`${failed.length} 项未完成`, {
        description:
          failed.map((node) => node.name).join("、") +
          "：目标目录可能存在同名文件，请改名后重试",
      });
    } else {
      toast.success(action === "copy" ? "已复制" : "已移动");
    }
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

function download(nodes: Node[]) {
  const files = nodes.filter((node) => node.kind === "file" && node.available);
  if (!files.length) {
    toast.warning("没有可下载的文件");
    return;
  }
  if (files.length !== nodes.length) {
    toast.warning("请只选择可用的文件，文件夹需要打开后再选择内容");
    return;
  }
  if (files.length > 10000) {
    toast.warning("每次最多打包一万个文件，请分批下载");
    return;
  }
  const params = new URLSearchParams();
  for (const file of files) params.append("id", file.id);
  window.location.href =
    files.length === 1
      ? contentUrl(files[0].id)
      : "/api/v1/node-export?" + params;
}

async function rename(id: string, name: string) {
  const node = items.value.find((item) => item.id === id);
  renaming.value = "";
  if (!node) return;
  try {
    await renameNode(id, name, node.revision);
    await refresh();
    toast.success("已重命名");
  } catch (error) {
    toast.error(describe(error));
  }
}

async function createNewFolder(name: string) {
  if (!currentParent.value) return;
  busy.value = true;
  try {
    await createFolder(currentParent.value, name);
    newFolderOpen.value = false;
    await refresh();
    toast.success("已新建文件夹");
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

async function addToTimeline(node: Node) {
  busy.value = true;
  const key = crypto.randomUUID();
  try {
    for (let attempt = 0; attempt < 90; attempt++) {
      const result = await importToTimeline(node.id, node.revision, key);
      if (!result.pending) {
        await cache.invalidateQueries({ queryKey: ["photos"] });
        toast.success("已加入时间轴");
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    toast.error("处理超时，请稍后在照片中查看");
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

function upload(files: File[]) {
  if (!files.length || !currentParent.value) return;
  transfers.add(files, currentParent.value);
  toast.info(`已加入传输队列：${files.length} 个文件`);
}

const menuItems = computed<MenuItem[]>(() => {
  const target = menuTarget.value;
  if (!target) {
    return [
      { key: "upload", label: "上传文件", icon: Upload },
      { key: "new-folder", label: "新建文件夹", icon: FolderPlus },
      { key: "sep-all", separator: true },
      {
        key: "select-all",
        label: "全选",
        icon: CheckSquare,
        shortcut: `${modKey}A`,
      },
    ];
  }
  const nodes = selectedNodes.value.length ? selectedNodes.value : [target];
  const single = nodes.length === 1 ? nodes[0] : null;
  const list: MenuItem[] = [
    {
      key: "open",
      label: single?.kind === "folder" ? "打开" : "预览",
      icon: single?.kind === "folder" ? FolderOpen : FileText,
    },
  ];
  if (nodes.some((node) => node.kind === "file")) {
    list.push({ key: "download", label: "下载", icon: Download });
  }
  if (single) {
    list.push({ key: "rename", label: "重命名", icon: Pencil, shortcut: "F2" });
    if (single.kind === "file" && isMedia(single)) {
      list.push({ key: "timeline", label: "加入时间轴", icon: Images });
    }
  }
  list.push(
    { key: "sep-transfer", separator: true },
    { key: "copy", label: "复制到…", icon: Copy },
    { key: "move", label: "移动到…", icon: FolderInput },
    { key: "sep-danger", separator: true },
    {
      key: "trash",
      label: "移入回收站",
      icon: Trash2,
      danger: true,
      shortcut: "Del",
    },
  );
  return list;
});

function onMenuSelect(item: MenuItem) {
  const target = menuTarget.value;
  const nodes = target
    ? selectedNodes.value.length
      ? selectedNodes.value
      : [target]
    : [];
  switch (item.key) {
    case "upload":
      fileInput.value?.click();
      break;
    case "new-folder":
      newFolderOpen.value = true;
      break;
    case "select-all":
      void selectAll();
      break;
    case "open":
      if (target) void open(target);
      break;
    case "download":
      download(nodes);
      break;
    case "rename":
      if (target) renaming.value = target.id;
      break;
    case "timeline":
      if (target) void addToTimeline(target);
      break;
    case "copy":
      pickerMode.value = "copy";
      break;
    case "move":
      pickerMode.value = "move";
      break;
    case "trash":
      void trash(nodes);
      break;
  }
}

const sortItems = computed<MenuItem[]>(() => [
  { key: "name", label: "按名称", checked: prefs.driveSort === "name" },
  { key: "newest", label: "最新创建", checked: prefs.driveSort === "newest" },
  { key: "created", label: "最早创建", checked: prefs.driveSort === "created" },
  { key: "size", label: "按大小", checked: prefs.driveSort === "size" },
]);

const categoryItems = computed<MenuItem[]>(() => [
  { key: "", label: "全部文件", checked: !category.value },
  ...CATEGORIES.map((entry) => ({
    key: entry.value,
    label: entry.label,
    checked: category.value === entry.value,
  })),
]);

function setCategory(key: string) {
  router.push({ path: "/files", query: key ? { category: key } : {} });
}

const viewOptions = [
  { value: "list", icon: List, title: "列表视图" },
  { value: "grid", icon: LayoutGrid, title: "网格视图" },
];

useShortcuts(() => [
  { key: "a", meta: true, handler: () => void selectAll() },
  {
    key: "escape",
    handler: () => (selected.value.size ? clearSelection() : (term.value = "")),
  },
  { key: "delete", handler: () => void trash(selectedNodes.value) },
  { key: "backspace", handler: () => void trash(selectedNodes.value) },
  {
    key: "f2",
    handler: () => singleSelected() && (renaming.value = singleSelected()!.id),
  },
  {
    key: "enter",
    handler: () => singleSelected() && void open(singleSelected()!),
  },
  { key: "arrowdown", handler: () => moveCursor(1) },
  { key: "arrowup", handler: () => moveCursor(-1) },
]);

function singleSelected() {
  return selectedNodes.value.length === 1 ? selectedNodes.value[0] : null;
}
</script>

<template>
  <div class="relative flex h-full min-h-0 flex-col">
    <PageHeader>
      <nav
        class="flex min-w-0 flex-1 items-center gap-1 text-[13px]"
        aria-label="路径"
      >
        <RouterLink
          to="/files"
          class="flex shrink-0 items-center gap-1 rounded-sm px-1.5 py-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
        >
          <House class="size-3.5" />全部文件
        </RouterLink>
        <template v-if="category">
          <ChevronRight class="size-3.5 shrink-0 text-fg-subtle" />
          <Menu
            :items="categoryItems"
            align="start"
            @select="setCategory(String($event.key))"
          >
            <template #trigger>
              <Button size="sm" variant="ghost">
                {{
                  CATEGORIES.find((entry) => entry.value === category)?.label
                }}
                <ArrowUpDown class="size-3" />
              </Button>
            </template>
          </Menu>
        </template>
        <template v-else-if="!searching">
          <template v-for="node in crumbs.data.value ?? []" :key="node.id">
            <ChevronRight class="size-3.5 shrink-0 text-fg-subtle" />
            <RouterLink
              :to="'/files/' + node.id"
              class="truncate rounded-sm px-1.5 py-1 text-fg-muted hover:bg-surface-2 hover:text-fg"
              :class="node.id === folderId && 'font-medium text-fg'"
            >
              {{ node.name }}
            </RouterLink>
          </template>
        </template>
        <template v-else>
          <ChevronRight class="size-3.5 shrink-0 text-fg-subtle" />
          <span class="truncate px-1.5 text-fg">搜索结果</span>
        </template>
      </nav>

      <div class="w-56">
        <Input
          v-model="term"
          type="search"
          size="sm"
          clearable
          placeholder="搜索全部文件"
          aria-label="搜索文件"
        >
          <template #prefix><Search /></template>
        </Input>
      </div>

      <Menu
        :items="sortItems"
        @select="prefs.driveSort = $event.key as DriveSort"
      >
        <template #trigger>
          <Button size="sm" variant="ghost" aria-label="排序方式">
            <ArrowUpDown />排序
          </Button>
        </template>
      </Menu>

      <Segmented
        v-model="prefs.driveView"
        :options="viewOptions"
        aria-label="视图切换"
      />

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
      <input
        ref="fileInput"
        type="file"
        multiple
        hidden
        @change="
          upload([...(($event.target as HTMLInputElement).files ?? [])]);
          ($event.target as HTMLInputElement).value = '';
        "
      />
      <Button
        variant="primary"
        size="sm"
        :disabled="!currentParent"
        @click="fileInput?.click()"
      >
        <Upload />上传
      </Button>
      <Button
        size="sm"
        :disabled="!currentParent"
        @click="newFolderOpen = true"
      >
        <FolderPlus />新建文件夹
      </Button>
      <Menu
        :items="categoryItems"
        align="start"
        @select="setCategory(String($event.key))"
      >
        <template #trigger>
          <Button size="sm" variant="ghost">分类</Button>
        </template>
      </Menu>
      <Button variant="ghost" size="sm" :loading="selecting" @click="selectAll"
        >全选</Button
      >
      <span class="ml-auto text-xs text-fg-subtle tabular">
        {{ items.length }} 项{{ listing.hasNextPage.value ? "+" : "" }}
      </span>
    </div>

    <p
      v-if="listing.isError.value"
      class="flex items-center gap-2 border-b border-danger/30 bg-danger-soft px-4 py-2 text-xs text-danger"
      role="alert"
    >
      无法读取目录
      <Button size="sm" variant="ghost" @click="listing.refetch()">重试</Button>
    </p>

    <FileBrowser
      ref="browser"
      :items="items"
      :view="prefs.driveView"
      :selected="selected"
      :menu-items="menuItems"
      :renaming="renaming"
      :loading="listing.isPending.value"
      :loading-more="listing.isFetchingNextPage.value"
      :has-more="!!listing.hasNextPage.value"
      :empty-title="searching || category ? '没有匹配的文件' : '这里还没有文件'"
      :empty-description="
        searching || category
          ? '换个关键词，或切换分类再试'
          : '把文件拖到这里，或点击上方的上传按钮'
      "
      :empty-icon="FolderOpen"
      @open="open"
      @select="applySelection"
      @menu="menuTarget = $event"
      @menu-select="onMenuSelect"
      @load-more="listing.fetchNextPage()"
      @rename="rename"
      @cancel-rename="renaming = ''"
      @upload="upload"
      @drop-nodes="
        (ids, target) =>
          transferTo(
            items.filter((node) => ids.includes(node.id)),
            target.id,
            'move',
          )
      "
    />

    <SelectionBar :count="selected.size" :busy="busy" @clear="clearSelection">
      <Button
        v-if="singleSelected()"
        size="sm"
        variant="ghost"
        @click="singleSelected() && open(singleSelected()!)"
      >
        {{ singleSelected()!.kind === "folder" ? "打开" : "预览" }}
      </Button>
      <Button
        v-if="selectedNodes.length === 1 && isMedia(selectedNodes[0])"
        size="sm"
        variant="ghost"
        @click="addToTimeline(selectedNodes[0])"
        >加入时间轴</Button
      >
      <Button size="sm" variant="ghost" @click="download(selectedNodes)">
        <Download />下载
      </Button>
      <Button size="sm" variant="ghost" @click="pickerMode = 'move'">
        <FolderInput />移动
      </Button>
      <Button size="sm" variant="ghost" @click="pickerMode = 'copy'">
        <Copy />复制
      </Button>
      <Button size="sm" variant="danger-ghost" @click="trash(selectedNodes)">
        <Trash2 />删除
      </Button>
    </SelectionBar>

    <PromptDialog
      :open="newFolderOpen"
      title="新建文件夹"
      label="文件夹名称"
      placeholder="未命名文件夹"
      confirm-label="创建"
      :busy="busy"
      @update:open="newFolderOpen = $event"
      @submit="createNewFolder"
    />

    <FolderPickerDialog
      :open="!!pickerMode"
      :title="pickerMode === 'copy' ? '复制到' : '移动到'"
      :confirm-label="pickerMode === 'copy' ? '复制' : '移动'"
      :exclude="
        selectedNodes
          .filter((node) => node.kind === 'folder')
          .map((node) => node.id)
      "
      @update:open="!$event && (pickerMode = '')"
      @confirm="
        transferTo(
          selectedNodes,
          $event,
          pickerMode === 'copy' ? 'copy' : 'move',
        )
      "
    />

    <FilePreviewDialog
      :open="!!previewNode"
      :node="previewNode"
      :siblings="items.filter((node) => node.kind === 'file')"
      @update:open="!$event && (previewNode = null)"
      @navigate="previewNode = $event"
    />
  </div>
</template>
