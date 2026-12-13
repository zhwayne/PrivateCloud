<script setup lang="ts">
/**
 * 照片时间轴。
 * 三条核心原则：
 * 1. 无感加载：虚拟化 + 预取，没有「加载更多」按钮，滚动到末尾自动续页。
 * 2. 无感选择：选择用声明式模型描述（作用域全选 + 区间 + 例外），
 *    不依赖已加载的资源，也不依赖 DOM，因此跨分页、跨筛选都精确。
 * 3. 批量操作直接按模型交给服务端执行，客户端不循环单资源接口。
 */
import { computed, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/vue-query";
import { useVirtualizer } from "@tanstack/vue-virtual";
import { useElementSize } from "@vueuse/core";
import {
  Calendar,
  FolderPlus,
  Heart,
  Images,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  ZoomIn,
  Archive,
  EyeOff,
  Download,
  RotateCcw,
} from "@lucide/vue";
import type { Asset } from "@/api/types";
import {
  assetPreviewUrl,
  getAlbum,
  listAlbums,
  listAssets,
  selectionAction,
  selectionExportUrl,
  selectionStats,
  photoActions,
  getAsset,
  photoUsage,
  type AssetScope,
  type PhotoAction,
} from "@/api/photos";
import { describe, formatSize } from "@/api/client";
import {
  addTerm,
  exclude,
  has,
  include,
  invert,
  isEmpty,
  local,
  none,
  range,
  serialize,
  whole,
  type Model,
  type Row as SelectionRow,
} from "@/selection";
import { toast } from "@/lib/toast";
import { usePrefs } from "@/stores/prefs";
import { useTransfers } from "@/stores/transfers";
import { useMarquee, type Rect } from "@/composables/useMarquee";
import { modKey, useShortcuts } from "@/composables/useShortcuts";
import PageHeader from "@/components/layout/PageHeader.vue";
import ContextMenu from "@/components/ui/ContextMenu.vue";
import Button from "@/components/ui/Button.vue";
import Input from "@/components/ui/Input.vue";
import Menu from "@/components/ui/Menu.vue";
import Checkbox from "@/components/ui/Checkbox.vue";
import Dialog from "@/components/ui/Dialog.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import SelectionBar from "@/components/ui/SelectionBar.vue";
import Spinner from "@/components/ui/Spinner.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import PhotoThumb from "@/components/photos/PhotoThumb.vue";
import PhotoViewer from "@/components/photos/PhotoViewer.vue";
import type { MenuItem } from "@/lib/menu";

const PADDING = 12;
const GAP = 4;
const HEADER_HEIGHT = 34;
/** 缩略图目标边长（像素），对应偏好里的密度档位。 */
const DENSITY = [300, 230, 176, 136, 104, 76];
/** 跳转日期时使用的排序键后缀：大于任何时区标记，保证包含当天全部照片。 */
const SEEK_SUFFIX = "T23:59:59~";

type TimelineRow =
  | { key: string; header: string; count: number }
  | { key: string; items: Asset[] };

const route = useRoute();
const router = useRouter();
const cache = useQueryClient();
const prefs = usePrefs();
const transfers = useTransfers();

const scope = computed<AssetScope>(() => ({
  ...(route.query.trash === "1"
    ? { trash: true }
    : {
        subtype: String(route.query.subtype ?? "") || undefined,
        extension: String(route.query.extension ?? "") || undefined,
        source: String(route.query.source ?? "") || undefined,
        near: String(route.query.near ?? "") || undefined,
        minBytes: String(route.query.minBytes ?? "") || undefined,
        minPixels: String(route.query.minPixels ?? "") || undefined,
        from: String(route.query.from ?? "") || undefined,
        until: String(route.query.until ?? "") || undefined,
        hidden: route.query.hidden === "1" || undefined,
        archived: route.query.archived === "1" || undefined,
        duplicates: route.query.duplicates === "1" || undefined,
        unfiled: route.query.unfiled === "1" || undefined,
        album: (route.query.album as string) || undefined,

        kind: (route.query.kind as string) || undefined,
        favorite: route.query.favorite === "1" || undefined,
      }),
  q: (route.query.q as string) || undefined,
}));
const filtersOpen = ref(false);
const usageOpen = ref(false);
const usage = useQuery({
  queryKey: ["photo-usage"],
  queryFn: photoUsage,
  enabled: computed(() => filtersOpen.value || usageOpen.value),
});
const filters = ref<Record<string, string>>({});
const fields = [
  "subtype",
  "extension",
  "source",
  "near",
  "minBytes",
  "minPixels",
  "from",
  "until",
];
const advanced = computed(() => fields.some((key) => !!route.query[key]));
function openFilters() {
  filters.value = Object.fromEntries(
    fields.map((key) => [key, String(route.query[key] ?? "")]),
  );
  filters.value.from = filters.value.from.slice(0, 10);
  if (Number.isFinite(Date.parse(filters.value.until)))
    filters.value.until = new Date(Date.parse(filters.value.until) - 86400000)
      .toISOString()
      .slice(0, 10);
  filtersOpen.value = true;
}
function applyFilters(reset = false) {
  const query = { ...route.query };
  for (const key of fields) {
    const value = String(filters.value[key] ?? "").trim();
    if (reset || !value) delete query[key];
    else query[key] = value;
  }
  if (query.from) query.from += "T00:00:00Z";
  if (query.until)
    query.until =
      new Date(Date.parse(String(query.until)) + 86400000)
        .toISOString()
        .slice(0, 19) + "Z";
  if (query.from && query.until && query.from >= query.until) {
    toast.error("结束日期不能早于开始日期");
    return;
  }
  filtersOpen.value = false;
  void router.replace({ query });
}
const scopeKey = computed(() => JSON.stringify(scope.value));
const inTrash = computed(() => scope.value.trash === true);

const seek = ref("");
const term = ref(String(route.query.q ?? ""));
const searchPending = computed(
  () => term.value.trim() !== String(scope.value.q ?? ""),
);
let timer: ReturnType<typeof setTimeout> | undefined;
watch(
  () => route.query.q,
  (q) => (term.value = String(q ?? "")),
);
watch(term, (value, _, cleanup) => {
  cleanup(() => clearTimeout(timer));
  model.value = none();
  if (value === (route.query.q ?? "")) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    router.replace({ query: { ...route.query, q: value.trim() || undefined } });
  }, 300);
});

const listing = useInfiniteQuery({
  queryKey: computed(() => ["photos", scopeKey.value, seek.value]),
  initialPageParam: "",
  queryFn: ({ pageParam }) =>
    listAssets(scope.value, {
      cursor: pageParam || undefined,
      seek: pageParam ? undefined : seek.value || undefined,
      limit: 200,
    }),
  getNextPageParam: (page) => page.next_cursor,
});

const assets = computed(
  () => listing.data.value?.pages.flatMap((page) => page.items) ?? [],
);

const album = useQuery({
  queryKey: computed(() => ["album", scope.value.album ?? ""]),
  enabled: computed(() => !!scope.value.album),
  queryFn: () => getAlbum(scope.value.album!),
});

const editableAlbum = computed(() =>
  album.data.value?.source.startsWith("cloud:"),
);
const writableAlbums = computed(
  () =>
    albums.data.value?.items.filter((item) =>
      item.source.startsWith("cloud:"),
    ) ?? [],
);
async function setCover() {
  const parent = album.data.value;
  const asset = assets.value.find((row) => selectedIds.value.has(row.id));
  if (!parent || !asset || selectedCount.value !== 1) return;
  try {
    await photoActions({
      action: "cover",
      album: parent.id,
      revision: parent.revision,
      items: [{ id: asset.id, revision: asset.revision }],
    });
    await refresh();
    toast.success("已设置相册封面");
  } catch (error) {
    toast.error(describe(error));
  }
}
const title = computed(() => {
  if (scope.value.album) return album.data.value?.title ?? "相册";
  if (inTrash.value) return "照片回收站";
  if (scope.value.hidden) return "已隐藏";
  if (scope.value.archived) return "已归档";
  if (scope.value.favorite) return "收藏";
  return "时间轴";
});

const container = ref<HTMLElement | null>(null);
const { width } = useElementSize(container);

const target = computed(
  () => DENSITY[Math.min(DENSITY.length, Math.max(1, prefs.photoDensity)) - 1],
);
const columns = computed(() =>
  Math.max(
    2,
    Math.floor((width.value - PADDING * 2 + GAP) / (target.value + GAP)),
  ),
);
const cell = computed(() =>
  width.value
    ? (width.value - PADDING * 2 - (columns.value - 1) * GAP) / columns.value
    : target.value,
);

const grouping = ref("day");
function dateOf(asset: Asset) {
  if (inTrash.value)
    return new Date(asset.trashed * 1000).toLocaleDateString("sv-SE");
  return (
    (asset.taken ?? "").slice(
      0,
      grouping.value === "day" ? 10 : grouping.value === "month" ? 7 : 4,
    ) || "未知时间"
  );
}

const groups = computed(() => {
  const list: { date: string; items: Asset[] }[] = [];
  for (const asset of assets.value) {
    const date = dateOf(asset);
    const last = list.at(-1);
    if (last && last.date === date) last.items.push(asset);
    else list.push({ date, items: [asset] });
  }
  return list;
});

const rows = computed<TimelineRow[]>(() => {
  const out: TimelineRow[] = [];
  for (const group of groups.value) {
    out.push({
      key: `h:${group.items[0].id}`,
      header: group.date,
      count: group.items.length,
    });
    for (let index = 0; index < group.items.length; index += columns.value) {
      out.push({
        key: `r:${group.items[index].id}`,
        items: group.items.slice(index, index + columns.value),
      });
    }
  }
  return out;
});

const rowHeight = (row: TimelineRow) =>
  "header" in row ? HEADER_HEIGHT : cell.value + GAP;

/** 手工计算布局偏移：框选命中需要精确坐标，不能依赖虚拟化当前渲染的内容。 */
const layout = computed(() => {
  const out: { row: TimelineRow; top: number; height: number }[] = [];
  let y = PADDING;
  for (const row of rows.value) {
    const height = rowHeight(row);
    out.push({ row, top: y, height });
    y += height;
  }
  return { items: out, total: y + PADDING };
});

const virtualizer = useVirtualizer(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => container.value,
    estimateSize: (index: number) => rowHeight(rows.value[index]),
    overscan: 4,
    getItemKey: (index: number) => rows.value[index]?.key ?? index,
  })),
);

const visible = computed(() =>
  virtualizer.value
    .getVirtualItems()
    .filter((row) => rows.value[row.index])
    .map((row) => ({ row, item: rows.value[row.index] })),
);

watch(visible, (current) => {
  const last = current.at(-1);
  if (!last || !listing.hasNextPage.value || listing.isFetchingNextPage.value)
    return;
  if (last.row.index >= rows.value.length - 6) listing.fetchNextPage();
});

// 选择模型：只保存描述，不保存资产列表。
const model = ref<Model>(none());
const anchor = ref<Asset | null>(null);

const selectionRows = computed<SelectionRow[]>(() =>
  assets.value.map((asset) => ({
    id: asset.id,
    order_key: asset.order_key,
    taken: asset.taken,
  })),
);

const selectedIds = computed(() => {
  const set = new Set<string>();
  for (const asset of assets.value) {
    if (
      has(model.value, {
        id: asset.id,
        order_key: asset.order_key,
        taken: asset.taken,
      })
    ) {
      set.add(asset.id);
    }
  }
  return set;
});

const trashSummary = useQuery({
  queryKey: ["photo-selection", "trash-summary"],
  enabled: inTrash,
  queryFn: () => selectionStats({ trash: true }, whole()),
});
const stats = useQuery({
  queryKey: computed(() => [
    "photo-selection",
    scopeKey.value,
    JSON.stringify(serialize(model.value)),
  ]),
  enabled: computed(() => !isEmpty(model.value) && !local(model.value)),
  queryFn: () => selectionStats(scope.value, model.value),
});

const selectedCount = computed(() =>
  isEmpty(model.value)
    ? 0
    : local(model.value)
      ? model.value.plus.length
      : (stats.data.value?.count ?? 0),
);

const contextAsset = ref<Asset | null>(null);
function onContext(item: MenuItem) {
  if (!contextAsset.value) return;
  if (item.key === "preview") viewer.value = contextAsset.value;
  else {
    if (!selectedIds.value.has(contextAsset.value.id))
      model.value = {
        all: false,
        plus: [{ id: contextAsset.value.id }],
        minus: [],
      };
    void prepare(inTrash.value ? "purge" : "trash");
  }
}
function rememberTarget(event: MouseEvent) {
  const id = (event.target as HTMLElement).closest<HTMLElement>("[data-asset]")
    ?.dataset.asset;
  contextAsset.value = assets.value.find((row) => row.id === id) ?? null;
}
let clickTimer: ReturnType<typeof setTimeout> | undefined;
let dragStart: Asset | undefined;
let dragged = false;
function beginRange(asset: Asset, event: PointerEvent) {
  if (event.pointerType === "touch" || event.button !== 0) return;
  dragStart = asset;
  dragged = false;
}
function extendRange(asset: Asset, event: PointerEvent) {
  if (
    !dragStart ||
    event.buttons !== 1 ||
    (asset.id === dragStart.id && !dragged)
  )
    return;
  dragged = true;
  model.value = range(none(), dragStart.order_key, asset.order_key, true);
  anchor.value = dragStart;
}
function selectSingle(asset: Asset, event: MouseEvent) {
  if (dragged) {
    dragged = false;
    return;
  }
  if (event.detail === 2) {
    clearTimeout(clickTimer);
    viewer.value = asset;
    return;
  }
  if (!event.shiftKey && !event.ctrlKey && !event.metaKey) {
    if (isEmpty(model.value)) {
      viewer.value = asset;
      return;
    }
    const before = model.value;
    clickTimer = setTimeout(() => {
      if (model.value === before && !viewer.value) toggleSingle(asset);
    }, 195);
    return;
  }
  const row: SelectionRow = {
    id: asset.id,
    order_key: asset.order_key,
    taken: asset.taken,
  };
  if (event.shiftKey && anchor.value) {
    model.value = range(
      model.value,
      anchor.value.order_key,
      asset.order_key,
      !(event.metaKey || event.ctrlKey),
    );
    return;
  }
  model.value = has(model.value, row)
    ? exclude(model.value, [row])
    : include(model.value, [row]);
  anchor.value = asset;
}

function toggleSingle(asset: Asset) {
  const row: SelectionRow = {
    id: asset.id,
    order_key: asset.order_key,
    taken: asset.taken,
  };
  model.value = has(model.value, row)
    ? exclude(model.value, [row])
    : include(model.value, [row]);
  anchor.value = asset;
}

function groupSelected(date: string) {
  const items = assets.value.filter((asset) => dateOf(asset) === date);
  const n = items.filter((asset) => selectedIds.value.has(asset.id)).length;
  return !n ? false : n === items.length ? true : ("indeterminate" as const);
}

// 时间轴直接按日期区间选择，未知时间和回收站按排序键的完整区间选择。
function selectGroup(date: string) {
  const on = groupSelected(date) !== true;
  const members = assets.value.filter((row) => dateOf(row) === date);
  const ids = new Set(members.map((row) => row.id));
  // 补齐半选分组时，清除覆盖该组的单项例外。
  if (on)
    model.value = {
      ...model.value,
      minus: model.value.minus.filter(
        (term) => !("id" in term && ids.has(term.id)),
      ),
    };
  const first =
    date.length === 4
      ? date + "-01-01"
      : date.length === 7
        ? date + "-01"
        : date;
  const from = Date.parse(first + "T00:00:00Z") / 1000;
  const next = new Date(from * 1000);
  if (date.length === 4) next.setUTCFullYear(next.getUTCFullYear() + 1);
  else if (date.length === 7) next.setUTCMonth(next.getUTCMonth() + 1);
  else next.setUTCDate(next.getUTCDate() + 1);
  if (inTrash.value) {
    const start = new Date(date + "T00:00:00");
    const end = new Date(start);
    end.setDate(start.getDate() + 1);
    const key = (d: Date) => String(d.getTime() / 1000).padStart(12, "0") + "!";
    model.value = addTerm(model.value, { lo: key(start), hi: key(end) }, on);
  } else if (from > 0) {
    model.value = addTerm(model.value, { from, to: next.getTime() / 1000 }, on);
  } else if (!scope.value.album) {
    const prefix = date === "未知时间" ? "!" : date;
    model.value = addTerm(model.value, { lo: prefix, hi: prefix + "~" }, on);
  } else {
    const matches = selectionRows.value.filter((row) => !row.taken);
    model.value = on
      ? include(model.value, matches)
      : exclude(model.value, matches);
  }
}

function hitTest(rect: Rect): SelectionRow[] {
  const hits: SelectionRow[] = [];
  for (const entry of layout.value.items) {
    if ("header" in entry.row) continue;
    if (rect.y > entry.top + entry.height || rect.y + rect.height < entry.top)
      continue;
    entry.row.items.forEach((asset, index) => {
      const left = PADDING + index * (cell.value + GAP);
      if (rect.x < left + cell.value && rect.x + rect.width > left) {
        hits.push({
          id: asset.id,
          order_key: asset.order_key,
          taken: asset.taken,
        });
      }
    });
  }
  return hits;
}

const marquee = useMarquee({
  container,
  isBackground: (event) =>
    event.pointerType !== "touch" &&
    !(event.target as HTMLElement).closest('[data-asset],[role="checkbox"]'),
  onUpdate: (rect) => {
    if (!rect) return;
    const hits = hitTest(rect);
    if (!hits.length) {
      model.value = none();
      return;
    }
    // 矩形可能只覆盖每行的一列，不得扩大为首尾之间的所有照片。
    model.value = {
      all: false,
      plus: hits.map((row) => ({ id: row.id })),
      minus: [],
    };
  },
  onEnd: () => {
    anchor.value = null;
  },
});

watch(container, (element, previous) => {
  if (previous) marquee.detach(previous);
  if (element) marquee.attach(element);
});

const marqueeStyle = computed(() => {
  const rect = marquee.rect.value;
  return rect
    ? {
        transform: `translate(${rect.x}px, ${rect.y}px)`,
        width: `${rect.width}px`,
        height: `${rect.height}px`,
      }
    : null;
});

const busy = ref(false);
const viewer = ref<Asset | null>(null);
watch(
  () => route.query.open,
  async (id) => {
    if (typeof id !== "string") return;
    try {
      const asset = await getAsset(id);
      if (route.query.open === id) viewer.value = asset;
    } catch (error) {
      toast.error(describe(error));
    } finally {
      if (route.query.open === id)
        void router.replace({ query: { ...route.query, open: undefined } });
    }
  },
  { immediate: true },
);
watch(viewer, (item) => {
  if (!item) return;
  const index = assets.value.findIndex((row) => row.id === item.id);
  if (
    index >= 0 &&
    index + 6 >= assets.value.length &&
    listing.hasNextPage.value &&
    !listing.isFetchingNextPage.value
  )
    void listing.fetchNextPage();
});
function organize(action: "trash" | "archive" | "hide" | "add") {
  const asset = viewer.value;
  if (!asset) return;
  viewer.value = null;
  model.value = { all: false, plus: [{ id: asset.id }], minus: [] };
  if (action === "trash") void prepare("trash");
  else if (action === "add") albumDialog.value = true;
  else if (action === "hide")
    void run(
      asset.hidden ? "unhide" : "hide",
      asset.hidden ? "已取消隐藏" : "已隐藏",
    );
  else
    void run(
      asset.archived ? "unarchive" : "archive",
      asset.archived ? "已取消归档" : "已归档",
    );
}
const dateOpen = ref(false),
  adjusted = ref("");
async function changeDate(reset = false) {
  if (!reset && !adjusted.value) return;
  const count = await act(
    reset ? "reset_taken" : "set_taken",
    reset ? {} : { taken: new Date(adjusted.value).toISOString() },
  );
  if (count) {
    dateOpen.value = false;
    toast.success(`已更新 ${count} 项`);
  }
}
const newAlbum = ref("");
async function createWithSelection() {
  if (!newAlbum.value.trim() || busy.value) return;
  const count = await act("create_album", { title: newAlbum.value.trim() });
  if (count) {
    albumDialog.value = false;
    newAlbum.value = "";
    toast.success(`已建相册并加入 ${count} 项`);
  }
}
const albumDialog = ref(false);
const purgeOpen = ref(false);
const pending = ref<{
  action: "trash" | "purge" | "restore";
  label: string;
  scope: AssetScope;
  selection: Model;
  state: Awaited<ReturnType<typeof selectionStats>>;
}>();
async function prepare(action: "trash" | "purge" | "restore", all = false) {
  if (busy.value || (!all && (searchPending.value || isEmpty(model.value))))
    return;
  const filter = all ? { trash: true } : scope.value;
  const selection = all ? whole() : model.value;
  const key = scopeKey.value;
  busy.value = true;
  try {
    const state = await selectionStats(filter, selection);
    if (key !== scopeKey.value) return;
    if (!state.count) return toast.info("没有可操作的照片");
    const label =
      action === "trash"
        ? "移入照片回收站"
        : action === "restore"
          ? "恢复全部照片"
          : all
            ? "清空照片回收站"
            : "永久删除";
    pending.value = { action, label, scope: filter, selection, state };
    purgeOpen.value = true;
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}
async function confirmSelection() {
  const target = pending.value;
  if (!target || busy.value) return;
  purgeOpen.value = false;
  busy.value = true;
  try {
    // 提交确认前的快照，期间新增的照片不能被悄悄纳入操作。
    const { count, snapshot } = target.state;
    await selectionAction(target.scope, target.selection, {
      action: target.action,
      count,
      snapshot,
    });
    await refresh();
    toast.success(`已处理 ${count} 项`);
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}
const fileInput = ref<HTMLInputElement>();

const albums = useQuery({
  queryKey: ["albums"],
  enabled: albumDialog,
  queryFn: () => listAlbums(),
});

async function refresh() {
  model.value = none();
  await Promise.all(
    ["photos", "albums", "album", "photo-selection", "photo-usage"].map((key) =>
      cache.invalidateQueries({ queryKey: [key] }),
    ),
  );
}

async function act(
  action: PhotoAction,
  extra: {
    target?: string;
    target_revision?: number;
    title?: string;
    taken?: string;
  } = {},
) {
  if (searchPending.value || isEmpty(model.value)) return;
  busy.value = true;
  try {
    const filter = scope.value,
      selection = model.value;
    const state = await selectionStats(filter, selection);
    if (!state.count) {
      toast.info("没有选中任何内容");
      return;
    }
    await selectionAction(filter, selection, {
      action,
      count: state.count,
      snapshot: state.snapshot,
      ...extra,
    });
    await refresh();
    return state.count;
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

async function run(
  action: PhotoAction,
  message: string,
  extra?: { target?: string; target_revision?: number },
) {
  const candidates = assets.value.filter((item) =>
    selectedIds.value.has(item.id),
  );
  const count = await act(action, extra);
  if (!count) return;
  const title = `${message} ${count} 项`;
  // 撤销只能命中原来修改的版本，不能以变化后的筛选范围再次执行。
  if (
    (action === "hide" || action === "archive") &&
    candidates.length === count &&
    count <= 500
  ) {
    const items = candidates
      .filter((item) => (action === "hide" ? !item.hidden : !item.archived))
      .map((item) => ({ id: item.id, revision: item.revision + 1 }));
    if (items.length) {
      toast.undo(title, async () => {
        try {
          await photoActions({
            action: action === "hide" ? "unhide" : "unarchive",
            items,
          });
          await refresh();
        } catch (error) {
          toast.error(describe(error));
        }
      });
      return;
    }
  }
  toast.success(title);
}

async function addToAlbum(id: string, revision: number) {
  albumDialog.value = false;
  const count = await act("add", { target: id, target_revision: revision });
  if (count) toast.success(`已加入相册 ${count} 项`);
}

function downloadSelection() {
  if (searchPending.value || isEmpty(model.value)) return;
  window.location.href = selectionExportUrl(scope.value, model.value);
}

function jumpTo(date: string) {
  if (!date) return;
  seek.value = date + SEEK_SUFFIX;
  container.value?.scrollTo({ top: 0 });
}

function upload(files: File[]) {
  if (!files.length) return;
  transfers.add(files, "", true);
  toast.info(`已加入传输队列：${files.length} 个文件`);
}

const densityItems = computed<MenuItem[]>(() =>
  DENSITY.map((size, index) => ({
    key: String(index + 1),
    label: `缩略图 ${size}px`,
    checked: prefs.photoDensity === index + 1,
  })),
);

useShortcuts(() =>
  viewer.value ||
  albumDialog.value ||
  purgeOpen.value ||
  filtersOpen.value ||
  usageOpen.value ||
  dateOpen.value ||
  searchPending.value
    ? []
    : [
        { key: "a", meta: true, handler: () => (model.value = whole()) },
        { key: "escape", handler: () => (model.value = none()) },
        {
          key: "delete",
          handler: () => {
            void prepare(inTrash.value ? "purge" : "trash");
          },
        },
      ],
);

watch(scopeKey, () => {
  model.value = none();
  anchor.value = null;
  purgeOpen.value = false;
  viewer.value = null;
  seek.value = "";
});

function label(date: string) {
  if (date === "未知时间") return date;
  const [year, month, day] = date.split("-");
  return (
    year +
    "年" +
    (month ? Number(month) + "月" : "") +
    (day ? Number(day) + "日" : "")
  );
}
</script>

<template>
  <div class="relative flex h-full min-h-0 flex-col">
    <PageHeader>
      <div class="min-w-0 flex-1">
        <h1 class="truncate text-[14px] font-semibold">{{ title }}</h1>
        <p class="text-xs text-fg-muted tabular">
          <template v-if="inTrash && trashSummary.data.value"
            >{{ trashSummary.data.value.count }} 项 ·
            {{ formatSize(trashSummary.data.value.bytes) }} ·
            保留至手动清空</template
          >
          <template v-else
            >{{ assets.length }} 项{{
              listing.hasNextPage.value ? "+" : ""
            }}</template
          >
          <span v-if="album.data.value">
            · {{ album.data.value.video_count }} 个视频 ·
            {{ formatSize(album.data.value.byte_count) }}</span
          >
          <span v-if="selectedCount" data-count
            >· 已选 {{ selectedCount }} 项{{
              model.all ? "（跨全部页面）" : ""
            }}</span
          >
        </p>
      </div>

      <div class="w-52">
        <Input
          v-model="term"
          type="search"
          size="sm"
          clearable
          placeholder="搜索照片"
          aria-label="搜索照片"
        >
          <template #prefix><Search /></template>
        </Input>
      </div>

      <Button
        v-if="!inTrash"
        size="sm"
        variant="ghost"
        @click="usageOpen = true"
        >存储分析</Button
      >
      <select
        v-if="!inTrash"
        v-model="grouping"
        aria-label="时间分组"
        class="bg-surface text-xs"
      >
        <option value="day">按日</option>
        <option value="month">按月</option>
        <option value="year">按年</option>
      </select>
      <Menu
        :items="densityItems"
        @select="prefs.photoDensity = Number($event.key)"
      >
        <template #trigger>
          <Button size="sm" variant="ghost" icon aria-label="缩略图大小"
            ><ZoomIn
          /></Button>
        </template>
      </Menu>

      <label
        v-if="!scope.album && !inTrash"
        class="flex h-7 items-center gap-1 rounded-md border border-line px-2 text-xs text-fg-muted"
      >
        <Calendar class="size-3.5" />
        <input
          type="date"
          class="bg-transparent outline-none"
          aria-label="跳转到日期"
          @change="jumpTo(($event.target as HTMLInputElement).value)"
        />
      </label>
      <Button v-if="seek" size="sm" variant="ghost" @click="seek = ''"
        >回到最新</Button
      >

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
        accept="image/*,video/*"
        hidden
        @change="
          upload([...(($event.target as HTMLInputElement).files ?? [])]);
          ($event.target as HTMLInputElement).value = '';
        "
      />
      <template v-if="!inTrash">
        <Button variant="primary" size="sm" @click="fileInput?.click()"
          ><Upload />上传照片</Button
        >
        <Button
          size="sm"
          :active="!!scope.favorite"
          @click="
            router.replace({
              query: {
                ...route.query,
                favorite: scope.favorite ? undefined : '1',
              },
            })
          "
        >
          <Heart />收藏
        </Button>
        <Button size="sm" :active="advanced" @click="openFilters">{{
          advanced ? "已筛选" : "筛选"
        }}</Button>
        <Button
          v-if="advanced"
          size="sm"
          variant="ghost"
          @click="applyFilters(true)"
          >清除筛选</Button
        >
        <select
          aria-label="照片类型"
          class="text-xs bg-surface rounded-md p-1"
          :value="scope.kind || ''"
          @change="
            router.replace({
              query: {
                ...route.query,
                kind: ($event.target as HTMLSelectElement).value || undefined,
              },
            })
          "
        >
          <option value="">全部类型</option>
          <option value="photo">照片</option>
          <option value="video">视频</option>
          <option value="live">实况</option>
          <option value="raw">RAW</option>
        </select>
        <select
          v-if="!scope.album"
          aria-label="图库范围"
          class="text-xs bg-surface rounded-md p-1"
          :value="
            ['hidden', 'archived', 'duplicates', 'unfiled'].find(
              (k) => route.query[k],
            ) || ''
          "
          @change="
            router.replace({
              query: {
                q: route.query.q,
                kind: scope.kind,
                ...(($event.target as HTMLSelectElement).value
                  ? { [($event.target as HTMLSelectElement).value]: '1' }
                  : {}),
              },
            })
          "
        >
          <option value="">时间轴</option>
          <option value="hidden">已隐藏</option>
          <option value="archived">已归档</option>
          <option value="duplicates">重复照片</option>
          <option value="unfiled">未加入相册</option>
        </select>
      </template>
      <template v-else>
        <Button size="sm" :disabled="busy" @click="prepare('restore', true)"
          >恢复全部</Button
        >
        <Button
          size="sm"
          variant="danger-ghost"
          :disabled="busy"
          @click="prepare('purge', true)"
          >清空照片回收站</Button
        >
      </template>
      <Button
        size="sm"
        :active="inTrash"
        @click="router.replace({ query: inTrash ? {} : { trash: '1' } })"
      >
        <Trash2 />{{ inTrash ? "返回时间轴" : "照片回收站" }}
      </Button>
      <Button
        size="sm"
        variant="ghost"
        :disabled="
          searchPending || listing.isPending.value || listing.isError.value
        "
        @click="model = whole()"
        >全选</Button
      >
      <Button
        size="sm"
        variant="ghost"
        :disabled="isEmpty(model)"
        @click="model = invert(model)"
      >
        反选
      </Button>
    </div>

    <p v-if="stats.isError.value" class="p-2 text-xs text-danger" role="alert">
      无法统计选择范围，请重新选择或
      <button @click="stats.refetch()">重试</button>
    </p>
    <p v-if="busy" role="status" class="p-2 text-xs">正在处理，请稍候…</p>
    <p
      v-if="listing.isError.value"
      class="border-b border-danger/30 bg-danger-soft px-4 py-2 text-xs text-danger"
      role="alert"
    >
      无法读取照片
    </p>

    <ContextMenu
      :items="[
        { key: 'preview', label: '查看详情与下载' },
        {
          key: 'trash',
          label: inTrash ? '永久删除' : '移到云端回收站',
          danger: true,
        },
      ]"
      @select="onContext"
    >
      <div
        ref="container"
        data-timeline
        class="relative min-h-0 flex-1 overflow-auto"
        @contextmenu="rememberTarget"
      >
        <div
          v-if="listing.isPending.value"
          class="flex h-40 items-center justify-center"
        >
          <Spinner size="lg" />
        </div>
        <EmptyState
          v-else-if="!assets.length"
          :icon="Images"
          :title="inTrash ? '回收站是空的' : '还没有照片'"
          :description="
            inTrash
              ? '删除的照片会在这里保留，可以恢复。'
              : '上传照片，或从网盘把图片加入时间轴。'
          "
        />
        <div v-else class="relative" :style="{ height: `${layout.total}px` }">
          <template v-for="entry in visible" :key="String(entry.row.key)">
            <div
              v-if="'header' in entry.item"
              class="absolute left-0 flex w-full items-center gap-2 px-3"
              :style="{
                transform: `translateY(${entry.row.start}px)`,
                height: `${entry.row.size}px`,
              }"
            >
              <Checkbox
                :model-value="groupSelected(entry.item.header)"
                :aria-label="`选择 ${label(entry.item.header)} 的全部照片`"
                @update:model-value="selectGroup(entry.item.header)"
              />
              <span
                class="text-xs font-medium text-fg"
                role="heading"
                aria-level="2"
                >{{ label(entry.item.header)
                }}{{ inTrash ? " 删除" : "" }}</span
              >
              <span class="text-[11px] text-fg-subtle tabular">{{
                entry.item.count
              }}</span>
            </div>
            <div
              v-else
              class="absolute left-0 flex w-full"
              :style="{
                transform: `translateY(${entry.row.start}px)`,
                height: `${entry.row.size}px`,
              }"
            >
              <div
                v-for="(asset, index) in entry.item.items"
                :key="asset.id"
                :data-asset="asset.id"
                class="group absolute top-0"
                :style="{
                  left: `${PADDING + index * (cell + GAP)}px`,
                  width: `${cell}px`,
                  height: `${cell}px`,
                }"
              >
                <PhotoThumb
                  :src="assetPreviewUrl(asset.id, 320)"
                  :cache-key="`asset:${asset.id}:${asset.version}:320`"
                  :alt="asset.caption || '照片'"
                  :kind="asset.kind"
                  :favorite="asset.favorite"
                  :selected="selectedIds.has(asset.id)"
                  class="cursor-pointer rounded-xs"
                  tabindex="0"
                  role="button"
                  :aria-label="asset.caption || '查看照片'"
                  @keydown.enter="viewer = asset"
                  @keydown.space.prevent="toggleSingle(asset)"
                  :aria-pressed="selectedIds.has(asset.id)"
                  @dragstart.prevent
                  @pointerdown="beginRange(asset, $event)"
                  @pointerenter="extendRange(asset, $event)"
                  @pointerup="dragStart = undefined"
                  @click="selectSingle(asset, $event)"
                  @dblclick="viewer = asset"
                />
                <Checkbox
                  class="absolute top-1.5 left-1.5 opacity-0 transition-opacity group-hover:opacity-100"
                  :class="selectedIds.has(asset.id) && 'opacity-100'"
                  :model-value="selectedIds.has(asset.id)"
                  :aria-label="`选择 ${asset.caption || asset.id}`"
                  @click.stop
                  @update:model-value="toggleSingle(asset)"
                />
              </div>
            </div>
          </template>

          <div
            v-if="marqueeStyle"
            data-marquee
            class="pointer-events-none absolute top-0 left-0 rounded-xs border border-accent bg-accent/10"
            :style="marqueeStyle"
          />
        </div>

        <div
          v-if="listing.isFetchingNextPage.value"
          class="flex h-10 items-center justify-center"
        >
          <Spinner size="sm" />
        </div>
      </div>
    </ContextMenu>
    <SelectionBar :count="selectedCount" :busy="busy" @clear="model = none()">
      <template v-if="inTrash">
        <Button size="sm" variant="ghost" @click="run('restore', '已恢复')">
          <RotateCcw />恢复
        </Button>
        <Button size="sm" variant="danger-ghost" @click="prepare('purge')">
          <Trash2 />永久删除
        </Button>
      </template>
      <template v-else>
        <Button size="sm" variant="ghost" @click="run('favorite', '已收藏')"
          ><Heart />收藏</Button
        >
        <Button
          size="sm"
          variant="ghost"
          @click="run('unfavorite', '已取消收藏')"
          >取消收藏</Button
        >
        <Button size="sm" variant="ghost" @click="albumDialog = true">
          <FolderPlus />加入相册
        </Button>
        <Button
          v-if="editableAlbum"
          size="sm"
          variant="ghost"
          @click="
            run('remove', '已移出相册', {
              target: scope.album,
              target_revision: album.data.value?.revision,
            })
          "
        >
          移出相册
        </Button>
        <Button
          v-if="editableAlbum && selectedCount === 1"
          size="sm"
          variant="ghost"
          @click="setCover"
          >设为封面</Button
        >
        <Button
          v-if="scope.archived"
          size="sm"
          variant="ghost"
          @click="run('unarchive', '已取消归档')"
          >取消归档</Button
        >
        <Button
          v-else
          size="sm"
          variant="ghost"
          @click="run('archive', '已归档')"
        >
          <Archive />归档
        </Button>
        <Button size="sm" variant="ghost" @click="dateOpen = true"
          >调整拍摄时间</Button
        >
        <Button
          v-if="scope.hidden"
          size="sm"
          variant="ghost"
          @click="run('unhide', '已取消隐藏')"
          >取消隐藏</Button
        >
        <Button v-else size="sm" variant="ghost" @click="run('hide', '已隐藏')">
          <EyeOff />隐藏
        </Button>
        <Button size="sm" variant="ghost" @click="downloadSelection"
          ><Download />下载</Button
        >
        <Button size="sm" variant="danger-ghost" @click="prepare('trash')">
          <Trash2 />删除
        </Button>
      </template>
    </SelectionBar>

    <Dialog
      v-model:open="dateOpen"
      title="调整拍摄时间"
      description="批量修改显示时间，保留原件中的拍摄时间。"
    >
      <form
        class="flex flex-wrap items-center gap-2"
        @submit.prevent="changeDate()"
      >
        <input
          aria-label="新的拍摄时间"
          type="datetime-local"
          v-model="adjusted"
          required
          class="rounded-md border border-line p-2 text-sm"
        />
        <Button type="submit" variant="primary">统一设置</Button
        ><Button @click="changeDate(true)">恢复原时间</Button>
      </form>
    </Dialog>
    <Dialog
      v-model:open="usageOpen"
      title="存储分析"
      description="当前可见资产按来源与媒体类型汇总，点击可筛选来源。"
    >
      <p v-if="usage.isError.value" role="alert">
        读取失败 <button @click="usage.refetch()">重试</button>
      </p>
      <p v-else-if="usage.isPending.value">读取中…</p>
      <p v-else-if="!usage.data.value?.items.length">暂无统计</p>
      <button
        v-for="item in usage.data.value?.items"
        :key="item.source + item.kind"
        class="flex w-full justify-between rounded-md p-2 text-sm hover:bg-surface-2"
        @click="
          usageOpen = false;
          router.replace({ query: { source: item.source, kind: item.kind } });
        "
      >
        <span
          >{{ item.label || "云端导入" }} ·
          {{
            item.kind === "photo"
              ? "照片"
              : item.kind === "video"
                ? "视频"
                : item.kind
          }}</span
        ><span>{{ item.assets }} 项 · {{ formatSize(item.bytes) }}</span>
      </button>
    </Dialog>
    <Dialog
      v-model:open="filtersOpen"
      title="筛选照片"
      description="按拍摄日期（UTC）、来源和文件属性组合筛选"
    >
      <form
        class="grid grid-cols-2 gap-3 text-xs [&_input]:mt-1 [&_select]:mt-1 [&_input]:w-full [&_select]:w-full [&_input]:p-2 [&_select]:p-2 [&_input]:border [&_select]:border [&_select]:bg-surface [&_input]:rounded-md [&_select]:rounded-md"
        @submit.prevent="applyFilters()"
      >
        <label>开始日期<input type="date" v-model="filters.from" /></label>
        <label
          >结束日期（含当天）<input type="date" v-model="filters.until"
        /></label>
        <label
          >来源<select v-model="filters.source">
            <option value="">全部来源</option>
            <option
              v-for="item in [
                ...new Map(
                  usage.data.value?.items.map((row) => [row.source, row]),
                ).values(),
              ]"
              :key="item.source"
              :value="item.source"
            >
              {{ item.label || "云端上传" }}
            </option>
          </select></label
        >
        <label
          >子类型<select v-model="filters.subtype">
            <option value="">全部</option>
            <option value="screenshot">截图</option>
            <option value="panorama">全景</option>
            <option value="burst">连拍</option>
          </select></label
        >
        <label
          >扩展名<input v-model="filters.extension" placeholder="jpg"
        /></label>
        <label
          >附近位置<input v-model="filters.near" placeholder="纬度,经度"
        /></label>
        <label
          >最小字节数<input type="number" min="1" v-model="filters.minBytes"
        /></label>
        <label
          >最小像素数<input type="number" min="1" v-model="filters.minPixels"
        /></label>
        <Button @click="applyFilters(true)">重置</Button
        ><Button type="submit" variant="primary">应用筛选</Button>
      </form>
    </Dialog>
    <Dialog
      :open="albumDialog"
      title="加入相册"
      description="选中的照片会加入所选相册。"
      size="sm"
      @update:open="albumDialog = $event"
    >
      <form class="mb-3 flex gap-2" @submit.prevent="createWithSelection">
        <Input
          v-model="newAlbum"
          placeholder="新相册名称"
          aria-label="新相册名称"
        /><Button type="submit" :loading="busy" :disabled="!newAlbum.trim()"
          >新建并加入</Button
        >
      </form>
      <ul
        v-if="writableAlbums.length"
        class="max-h-72 divide-y divide-line overflow-auto"
      >
        <li v-for="item in writableAlbums" :key="item.id">
          <button
            type="button"
            class="flex w-full items-center gap-2 rounded-sm px-2 py-2 text-left text-[13px] hover:bg-surface-2"
            @click="addToAlbum(item.id, item.revision)"
          >
            <Images class="size-4 text-fg-subtle" />
            <span class="min-w-0 flex-1 truncate">{{ item.title }}</span>
            <span class="text-xs text-fg-subtle tabular">{{
              item.asset_count
            }}</span>
          </button>
        </li>
      </ul>
      <p v-else class="py-6 text-center text-xs text-fg-subtle">
        输入名称即可新建相册。
      </p>
    </Dialog>

    <ConfirmDialog
      :open="purgeOpen"
      v-if="pending"
      :title="pending.label"
      :description="`将处理 ${pending.state.count} 项照片和视频${pending.state.bytes == null ? '' : '，共 ' + formatSize(pending.state.bytes)}。${pending.action === 'purge' ? '永久删除后无法恢复。' : pending.action === 'trash' ? '可在照片回收站恢复。' : '包含尚未加载的全部项目。'}`"
      :confirm-label="pending.label"
      :danger="pending.action !== 'restore'"
      :busy="busy"
      @update:open="purgeOpen = $event"
      @confirm="confirmSelection"
    />

    <PhotoViewer
      :open="!!viewer"
      :asset="viewer"
      :siblings="assets"
      @update:open="!$event && (viewer = null)"
      @organize="organize"
      @navigate="viewer = $event"
      @changed="refresh"
    />
  </div>
</template>
