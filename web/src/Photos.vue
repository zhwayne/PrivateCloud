<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch, nextTick } from "vue";
import {
  addTerm,
  count,
  exclude,
  same,
  has,
  include,
  isEmpty,
  invert,
  local,
  none,
  query,
  range,
  serialize,
  toggle,
  whole,
  type Model,
  type Row,
  type Term,
} from "./selection";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/vue-query";
import { Images, Folder, Heart, Plus, X, Download } from "@lucide/vue";
import { api, ApiError, base, description, size } from "./api";
import Media from "./Media.vue";
import { useUploads } from "./uploads";
import { useRouter } from "vue-router";
const queue = useUploads(),
  router = useRouter();
const filePicker = ref<HTMLInputElement>();
function uploadMedia() {
  const files = filePicker.value?.files;
  if (!files?.length) return;
  queue.add(Array.from(files), "", true);
  void router.push("/transfers");
}
type Collection = {
  cover: string | null;
  asset_count: number;
  video_count: number;
  id: string;
  parent: string | null;
  kind: "folder" | "album";
  title: string;
  source: string;
  position: number;
  revision: number;
  removed: boolean;
};
type Resource = {
  id: string;
  version: number;
  name: string;
  role: string;
  size: number;
};
type Asset = {
  order_key: string;
  archived: number;
  hidden: number;
  caption: string;
  trashed: number;
  id: string;
  kind: string;
  version: number;
  taken: string | null;
  favorite: boolean;
  revision: number;
  removed: boolean;
};
type Detail = Asset & {
  source: string;
  original_taken: string | null;
  adjusted_taken: string | null;
  albums: string[];
  resources: Resource[];
  metadata: Record<string, unknown>;
};
type Page = { items: Asset[]; next_cursor: string | null };
const cache = useQueryClient();
const error = ref(""),
  focus = ref(""),
  photo = ref<Detail>(),
  viewer = ref<HTMLDialogElement>(),
  editor = ref<HTMLDialogElement>();
const target = ref(""),
  position = ref<number | string | null>(null),
  playing = ref(false);
const tree = useQuery({
  queryKey: ["photos", "tree"],
  queryFn: async () => {
    const parts = await Promise.all(
      ["/album-folders", "/albums"].map((p) => api<{ items: Collection[] }>(p)),
    );
    return parts
      .flatMap((p) => p.items)
      .sort(
        (a, b) =>
          a.position - b.position ||
          (a.title < b.title ? -1 : a.title > b.title ? 1 : 0),
      );
  },
});
const collections = computed(() => tree.data.value ?? []);
const cloud = (item: Collection) => item.source.startsWith("cloud:");
const selected = computed(() =>
  collections.value.find((i) => i.id === focus.value),
);
const album = computed(() =>
  selected.value?.kind === "album" ? focus.value : "",
);
const mode = ref(""),
  search = ref(""),
  destination = ref("");
const trash = computed(() => mode.value === "trash");
const kindNames: Record<string, string> = {
  photo: "照片",
  video: "视频",
  live: "实况",
  raw: "RAW",
};
type Usage = {
  source: string;
  label: string | null;
  kind: string;
  assets: number;
  bytes: number;
};
const analyzing = ref(false);
const usage = useQuery({
  queryKey: ["photos", "usage"],
  enabled: analyzing,
  queryFn: () => api<{ items: Usage[] }>("/photo-usage"),
});
function inspect(row: Usage) {
  draft.value = { ...blank(), source: row.source, kind: row.kind };
  applyFilters();
}
const blank = () => ({
  subtype: "",
  near: "",
  pixels: 0,
  source: "",
  extension: "",
  minimum: 0,
  duplicates: false,
  q: "",
  kind: "",
  start: "",
  end: "",
  unfiled: false,
  asc: false,
});
const draft = ref(blank()),
  filters = ref<Record<string, string>>({});
function applyFilters() {
  const { q, kind, start, end, unfiled, asc } = draft.value;
  function boundary(day: string, next = false) {
    const d = new Date(day + "T00:00:00");
    if (next) d.setDate(d.getDate() + 1);
    return d.toISOString().replace(".000Z", "Z");
  }
  filters.value = {
    ...(draft.value.subtype ? { subtype: draft.value.subtype } : {}),
    ...(draft.value.near.trim()
      ? { near: draft.value.near.trim().replace("，", ",") }
      : {}),
    ...(draft.value.pixels
      ? { min_pixels: String(Math.ceil(draft.value.pixels * 1000000)) }
      : {}),
    ...(draft.value.source ? { source: draft.value.source } : {}),
    ...(draft.value.extension.trim()
      ? { extension: draft.value.extension.trim().replace(/^\./, "") }
      : {}),
    ...(draft.value.minimum
      ? { min_bytes: String(Math.ceil(draft.value.minimum * 1048576)) }
      : {}),
    ...(draft.value.duplicates ? { duplicates: "1" } : {}),
    ...(q.trim() ? { q: q.trim() } : {}),
    ...(kind ? { kind } : {}),
    ...(start ? { from: boundary(start) } : {}),
    ...(end ? { until: boundary(end, true) } : {}),
    ...(unfiled ? { unfiled: "1" } : {}),
    ...(asc ? { sort: "asc" } : {}),
  };
}
async function nearby() {
  const meta = photo.value!.metadata;
  close();
  browse("");
  await nextTick();
  draft.value = {
    ...blank(),
    near: String(meta.latitude) + "," + String(meta.longitude),
  };
  applyFilters();
}
function resetFilters() {
  draft.value = blank();
  applyFilters();
}
watch([focus, mode], resetFilters);
const scope = computed(() =>
  new URLSearchParams({
    ...filters.value,
    ...(mode.value ? { [mode.value]: "1" } : {}),
    ...(album.value ? { album: album.value } : {}),
  }).toString(),
);
// 选择只保存描述，与加载、分页和缓存回收无关，成员集合和数量由服务端解析。
type Selection = { count: number; snapshot: string };
const model = ref(none()),
  active = ref(false),
  busy = ref(false),
  notice = ref("");
const selecting = computed(() => active.value || !isEmpty(model.value));
const countKey = computed(() => JSON.stringify(serialize(model.value)));
const counted = ref<{ key: string; count: number; snapshot: string }>();
const anchor = ref<Row>();
const rows = computed<Row[]>(() =>
  ordered.value.map((i) => ({
    id: i.id,
    order_key: i.order_key,
    taken: i.taken,
  })),
);
const rowMap = computed(() => new Map(rows.value.map((r) => [r.id, r])));
const isChosen = (id: string) => {
  const row = rowMap.value.get(id);
  return !!row && has(model.value, row);
};
// 已加载窗口是列表里连续的一段，条件全部落在其中时数量可以本地一次性算出。
function contained(list: Row[]) {
  const m = model.value;
  if (!list.length || m.all) return false;
  const first = list[0],
    last = list[list.length - 1],
    ids = new Set(list.map((r) => r.id));
  const head = first.taken ? Date.parse(first.taken) : NaN;
  const tail = last.taken ? Date.parse(last.taken) : NaN;
  const inside = (t: Term) => {
    if ("id" in t) return ids.has(t.id);
    if ("lo" in t) return t.lo >= first.order_key && t.hi <= last.order_key;
    return t.from * 1000 >= head && t.to * 1000 <= tail;
  };
  return [...m.plus, ...m.minus].every(inside);
}
const localCount = computed(() => contained(rows.value));
const totalSelected = computed(() => {
  const known = counted.value;
  if (!localCount.value && known?.key === countKey.value) return known.count;
  return count(model.value, rows.value);
});
let countToken = 0;
// 服务端是数量的唯一权威来源，未加载区域和日期分组也计入。
async function resolve(sel: Model) {
  const id = ++countToken;
  const result = await api<Selection>(
    "/photo-selection?" + scope.value + "&" + query(sel),
  );
  if (id === countToken) counted.value = { key: JSON.stringify(serialize(sel)), ...result };
  return result;
}
function applyModel(next: Model, row?: Row) {
  model.value = next;
  active.value = true;
  notice.value = "";
  if (row) anchor.value = row;
}
// 清空选择但保留选择模式，批量操作后仍可继续挑选，切换筛选也不退出。
function clearSelection() {
  model.value = none();
  counted.value = undefined;
  anchor.value = undefined;
  notice.value = "";
  error.value = "";
}
function exitSelection() {
  clearSelection();
  active.value = false;
}
watch([focus, mode, filters, album], () => {
  clearSelection();
});
async function selectAll() {
  busy.value = true;
  try {
    const result = await resolve(whole());
    if (!result.count) {
      notice.value = "没有匹配的项目";
      return;
    }
    applyModel(whole());
  } finally {
    busy.value = false;
  }
}
function invertSelection() {
  applyModel(invert(model.value));
}
const actionNames: Record<string, string> = {
  trash: "移到相册回收站",
  restore: "从相册回收站恢复",
  purge: "永久删除",
  favorite: "收藏",
  unfavorite: "取消收藏",
  archive: "归档",
  unarchive: "取消归档",
  hide: "隐藏",
  unhide: "取消隐藏",
  add: "加入目标相册",
  remove: "移出当前相册",
};
function area() {
  if (album.value) return "相册「" + selected.value!.title + "」";
  return (
    {
      trash: "相册回收站",
      favorite: "我的收藏",
      hidden: "已隐藏",
      archived: "已归档",
    } as Record<string, string>
  )[mode.value] || "时间轴";
}
const reversible: Record<string, string> = {
  trash: "restore",
  favorite: "unfavorite",
  archive: "unarchive",
  hide: "unhide",
};
const stateAfter: Record<string, [keyof Asset, number | boolean]> = {
  trash: ["trashed", 1],
  favorite: ["favorite", true],
  archive: ["archived", 1],
  hide: ["hidden", 1],
};
// 只有破坏性或会把照片移出当前视图的动作需要声明范围，其余直接执行并给出提示。
const confirmActions = new Set(["purge", "trash", "remove"]);
async function applyBulk(action: string, extra: Record<string, unknown> = {}) {
  if (busy.value || isEmpty(model.value)) return;
  const sel = model.value;
  busy.value = true;
  error.value = "";
  try {
    // 提交前重新解析一次，数量和快照都对应同一份选择与实际成员。
    const { count: total, snapshot } = await resolve(sel);
    if (!total) {
      notice.value = "没有匹配的项目";
      return;
    }
    if (confirmActions.has(action)) {
      const scopeName =
        area() + (Object.keys(filters.value).length ? "的当前筛选结果" : "");
      const detail = album.value ? "，仅影响当前相册，云端原件保留" : "";
      const warning =
        action === "purge"
          ? "，无法撤销"
          : action === "trash"
            ? "，可恢复，手机原件保留"
            : "";
      if (
        !confirm(
          scopeName +
            "中选中的 " +
            total +
            " 项（含未加载项）将" +
            actionNames[action] +
            detail +
            warning +
            "。继续吗？",
        )
      )
        return;
    }
    await api(
      "/photo-selection?" + scope.value,
      "POST",
      { action, count: total, snapshot, selection: serialize(sel), ...extra },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    // 选中项全部在已加载范围内时保留逐项撤销，范围式选择只给出结果提示。
    const [flag, value] = stateAfter[action] ?? [];
    undo.value =
      flag && precise.value && total <= 500
        ? {
            action: reversible[action],
            items: chosenItems.value.map((item) => ({
              ...item,
              revision: item.revision + 1,
              [flag]: value,
            })),
          }
        : undefined;
    clearSelection();
    notice.value = "已" + actionNames[action] + " " + total + " 项";
    await refresh();
  } catch (e) {
    if (e instanceof ApiError && e.status === 412) {
      clearSelection();
      await refresh();
      throw Error("照片或选择范围已变化，本次未执行。请重新确认。");
    }
    throw e;
  } finally {
    busy.value = false;
  }
}
async function addToAlbum() {
  const target = editable.value.find((c) => c.id === destination.value);
  if (!target) return;
  await applyBulk("add", { target: target.id, target_revision: target.revision });
}
async function newAlbum() {
  if (busy.value || !totalSelected.value) return;
  const title = prompt("用所选 " + totalSelected.value + " 项新建云端相册")?.trim();
  if (!title) return;
  const created = await api<Collection>(
    "/albums",
    "POST",
    { title, parent: null },
    { "Idempotency-Key": crypto.randomUUID() },
  );
  destination.value = created.id;
  await refresh();
  await applyBulk("add", {
    target: created.id,
    target_revision: created.revision,
  });
}
// 打包下载由服务端一次性生成，不逐条调用单资源接口。
function download() {
  const link = document.createElement("a");
  link.href =
    base + "/photo-selection/export?" + scope.value + "&" + query(model.value);
  link.download = "";
  link.click();
}
async function trashAll() {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await resolve(whole());
    if (!result.count) return;
    if (!confirm("将把相册回收站中 " + result.count + " 项永久删除及其全部历史版本，无法撤销。继续吗？")) return;
    await api(
      "/photo-selection?trash=1",
      "POST",
      { action: "purge", count: result.count, snapshot: result.snapshot },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    clearSelection();
    notice.value = "已清空回收站 " + result.count + " 项";
    await refresh();
  } finally {
    busy.value = false;
  }
}
async function restoreAll() {
  if (busy.value) return;
  busy.value = true;
  try {
    const result = await resolve(whole());
    if (!result.count) return;
    if (!confirm("将从相册回收站恢复 " + result.count + " 项。继续吗？")) return;
    await api(
      "/photo-selection?trash=1",
      "POST",
      { action: "restore", count: result.count, snapshot: result.snapshot },
      { "Idempotency-Key": crypto.randomUUID() },
    );
    clearSelection();
    notice.value = "已恢复 " + result.count + " 项";
    await refresh();
  } finally {
    busy.value = false;
  }
}
const managing = ref(false);
const popup = ref<HTMLElement>(),
  menuCollection = ref<Collection>(),
  menuAsset = ref<Asset>();
// 整理菜单用浮层展示：展开时不撑高工具栏，进入选择模式前后网格布局保持一致。
const moreMenu = ref<HTMLElement>(),
  moreOpen = ref(false);
async function openMore(event: MouseEvent) {
  const anchor = (event.currentTarget as HTMLElement).getBoundingClientRect();
  await nextTick();
  const el = moreMenu.value!;
  el.showPopover();
  el.style.left =
    Math.max(8, Math.min(anchor.left, innerWidth - el.offsetWidth - 8)) + "px";
  el.style.top =
    Math.max(8, Math.min(anchor.bottom + 6, innerHeight - el.offsetHeight - 8)) +
    "px";
  el.querySelector("button")?.focus();
}
// 菜单内的「调整拍摄时间」会改变浮层高度，展开后重新贴边，保证按钮仍在视口内。
function fitMore() {
  const el = moreMenu.value;
  if (!el) return;
  const box = el.getBoundingClientRect();
  if (box.bottom > innerHeight - 8)
    el.style.top = Math.max(8, innerHeight - 8 - box.height) + "px";
}
async function showMenu(event: MouseEvent, c?: Collection, item?: Asset) {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
  menuCollection.value = c;
  menuAsset.value = item;
  await nextTick();
  const el = popup.value!;
  el.showPopover();

  const x = event.clientX || box?.left || 8,
    y = event.clientY || box?.bottom || 8;
  el.style.left =
    Math.max(8, Math.min(x, innerWidth - el.offsetWidth - 8)) + "px";
  el.style.top =
    Math.max(8, Math.min(y, innerHeight - el.offsetHeight - 8)) + "px";
  el.querySelector("button")?.focus();
}
function enter(c: Collection) {
  focus.value = c.id;
  search.value = "";
  if (c.kind === "album") managing.value = false;
}
async function quick(action: string) {
  const item = menuAsset.value!;
  if (action === "select") {
    const row = rowMap.value.get(item.id);
    if (row) applyModel(include(none(), [row]), row);
  } else await batch(action, [item]);
}
function browse(next: string) {
  managing.value = false;
  focus.value = "";
  mode.value = next;
  search.value = "";
  active.value = next === "trash";
}
// 单击的行为取决于是否已有选择：没有选择时打开预览，有选择时切换该项。
// 双击始终打开预览，与 Finder、Google Photos 一致；第二次点击不再重复切换。
function click(item: Asset, event: MouseEvent) {
  if (suppress) {
    suppress = false;
    return;
  }
  if (event.detail > 1) return;
  const row = rowMap.value.get(item.id);
  if (!row) return;
  if (event.metaKey || event.ctrlKey) {
    applyModel(toggle(model.value, row), row);
    return;
  }
  if (event.shiftKey && anchor.value)
    return applyModel(
      range(model.value, anchor.value.order_key, row.order_key, true),
    );
  if (selecting.value) return applyModel(toggle(model.value, row), row);
  active.value = false;
  void open(item);
}
function pickFlag(item: Asset) {
  const row = rowMap.value.get(item.id);
  if (row) applyModel(toggle(model.value, row), row);
}
// 日期分组按整段区间选择，跨越未加载区域时也准确；相册只有一组，等同全选。
function bounds(items: Asset[]): Term {
  const first = items[0];
  if (!first?.taken) return { lo: "", hi: "" };
  const day = new Date(first.taken),
    year = day.getFullYear(),
    month = day.getMonth();
  const from =
    scale.value === "year"
      ? new Date(year, 0, 1)
      : scale.value === "month"
        ? new Date(year, month, 1)
        : new Date(year, month, day.getDate());
  const to =
    scale.value === "year"
      ? new Date(year + 1, 0, 1)
      : scale.value === "month"
        ? new Date(year, month + 1, 1)
        : new Date(year, month, day.getDate() + 1);
  return { from: Math.round(from.getTime() / 1000), to: Math.round(to.getTime() / 1000) };
}
function groupState(items: Asset[]) {
  const chosen = items.filter((i) => isChosen(i.id)).length;
  return chosen === 0 ? 0 : chosen === items.length ? 2 : 1;
}
// 需要逐项版本的整理动作只在全部选中项都已加载时可用。
const chosenItems = computed(() => ordered.value.filter((i) => isChosen(i.id)));
const precise = computed(
  () => totalSelected.value > 0 && chosenItems.value.length === totalSelected.value,
);
function groupPick(items: Asset[]) {
  if (album.value)
    return applyModel(
      model.value.all && !model.value.minus.length ? none() : whole(),
    );
  const on = groupState(items) < 2;
  const next = addTerm(model.value, bounds(items), on);
  if (!on) return applyModel(next);
  // 半选状态点一次要补齐整组：去掉该组内已加载的例外项，未加载成员由区间覆盖。
  const ids = new Set(items.map((i) => i.id));
  applyModel({
    ...next,
    minus: next.minus.filter((t) => !("id" in t && ids.has(t.id))),
  });
}
// 一次手势只做一件事：点在照片上是划过选择，点在空白处是框选。
// 两者都只更新声明式选择，超出已加载窗口的成员仍由服务端解析。
type Drag = {
  paint: boolean;
  drop: boolean;
  base: Model;
  hits: Set<string>;
  seen: Set<string>;
  x: number;
  y: number;
  startX: number;
  startY: number;
  // 起点在内容坐标里的位置：自动滚动后视口在动，框选的锚点必须跟着内容走。
  startContentY: number;
  moved: boolean;
  frame: number;
};
let drag: Drag | null = null;
let suppress = false;
// 手势起点所在照片：拖动开始时补上，避免快速移动漏掉第一张。
let origin: string | undefined;
let rectCache: Map<string, DOMRect> | null = null;
const groups = ref<HTMLElement>(),
  box = ref<{ x: number; y: number; w: number; h: number }>();
function rects() {
  if (rectCache) return rectCache;
  rectCache = new Map();
  for (const el of groups.value?.querySelectorAll<HTMLElement>("[data-id]") ?? [])
    rectCache.set(el.dataset.id!, el.getBoundingClientRect());
  return rectCache;
}
function startDrag(event: MouseEvent) {
  if (event.button !== 0 || !event.target) return;
  const el = event.target as HTMLElement;
  if (el.closest(".pick, h2, .selection-bar")) return;
  const tile = el.closest("[data-id]") as HTMLElement | null;
  const row = tile ? rowMap.value.get(tile.dataset.id!) : undefined;
  drag = {
    paint: !!row,
    drop: !!row && has(model.value, row),
    base: model.value,
    hits: new Set(),
    seen: new Set(),
    x: event.clientX,
    y: event.clientY,
    startX: event.clientX,
    startY: event.clientY,
    startContentY: event.clientY + scrollY,
    moved: false,
    frame: 0,
  };
  suppress = false;
  rectCache = null;
  // 记录按下的那一张：真正开始拖动时它也要计入，但单击时不能改动选择，否则会挡住预览。
  origin = row?.id;
  event.preventDefault();
  document.body.style.userSelect = "none";
  window.addEventListener("mousemove", moveDrag);
  window.addEventListener("mouseup", endDrag);
}
function moveDrag(event: MouseEvent) {
  if (!drag) return;
  drag.x = event.clientX;
  drag.y = event.clientY;
  if (!drag.moved && Math.hypot(drag.x - drag.startX, drag.y - drag.startY) < 4)
    return;
  drag.moved = true;
  // 划过选择按事件采样：快速拖动时一帧内的多个位置都要算进去，不能只取帧末点。
  if (drag.paint && origin && !drag.seen.has(origin)) {
    const row = rowMap.value.get(origin);
    drag.seen.add(origin);
    if (row) {
      drag.hits.add(origin);
      commitDrag();
    }
  }
  samplePaint();
  if (!drag.frame) drag.frame = requestAnimationFrame(tick);
}
// 只记录指针经过的照片，交给声明式选择累积，已加载窗口之外的部分不受影响。
function samplePaint() {
  if (!drag?.paint) return;
  const el = document.elementFromPoint(drag.x, drag.y) as HTMLElement | null;
  const tile = el?.closest("[data-id]") as HTMLElement | null;
  const row = tile ? rowMap.value.get(tile.dataset.id!) : undefined;
  if (row && !drag.seen.has(row.id)) {
    drag.seen.add(row.id);
    drag.hits.add(row.id);
    commitDrag();
  }
}
function tick() {
  if (!drag) return;
  drag.frame = requestAnimationFrame(tick);
  // 靠近容器上下边缘时持续滚动，并在接近末尾时继续加载，手势本身不中断。
  const edge = 90,
    reach = 34;
  const delta =
    drag.y < edge
      ? -Math.ceil(((edge - drag.y) / edge) * reach)
      : drag.y > innerHeight - edge
        ? Math.ceil(((drag.y - (innerHeight - edge)) / edge) * reach)
        : 0;
  if (delta) {
    window.scrollBy(0, delta);
    rectCache = null;
  }
  if (
    list.hasNextPage.value &&
    !list.isFetchingNextPage.value &&
    innerHeight + scrollY >= document.documentElement.scrollHeight - 600
  )
    void list.fetchNextPage();
  if (drag.paint) {
    samplePaint();
  } else {
    // 框选范围用内容坐标计算：自动滚动时已经框进过的照片不会因为滚出视口而掉出选择。
    const x1 = Math.min(drag.startX, drag.x),
      x2 = Math.max(drag.startX, drag.x),
      y1 = Math.min(drag.startContentY, drag.y + scrollY),
      y2 = Math.max(drag.startContentY, drag.y + scrollY);
    box.value = { x: x1, y: y1 - scrollY, w: x2 - x1, h: y2 - y1 };
    drag.hits = new Set(
      [...rects()]
        .filter(
          ([, r]) =>
            r.right >= x1 &&
            r.left <= x2 &&
            r.bottom + scrollY >= y1 &&
            r.top + scrollY <= y2,
        )
        .map(([id]) => id),
    );
    commitDrag();
  }
}
function commitDrag() {
  if (!drag) return;
  const picked = [...drag.hits]
    .map((id) => rowMap.value.get(id))
    .filter((r): r is Row => !!r);
  const next = drag.drop
    ? exclude(drag.base, picked)
    : include(drag.base, picked);
  if (same(next, model.value)) return;
  model.value = next;
  if (picked.length) active.value = true;
}
function endDrag() {
  window.removeEventListener("mousemove", moveDrag);
  window.removeEventListener("mouseup", endDrag);
  if (!drag) return;
  cancelAnimationFrame(drag.frame);
  suppress = drag.moved;
  drag = null;
  box.value = undefined;
  rectCache = null;
  document.body.style.userSelect = "";
  if (!suppress) return;
  notice.value = "";
  countNow();
}
function countNow() {
  if (isEmpty(model.value) || localCount.value) return;
  const sel = model.value;
  guard(async () => {
    await resolve(sel);
  });
}
function keys(event: KeyboardEvent) {
  if (
    (event.target as HTMLElement | null)?.closest?.(
      "input,select,textarea,dialog,video",
    )
  )
    return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
    event.preventDefault();
    return guard(selectAll);
  }
  if (event.key === "Escape" && selecting.value && !photo.value) {
    event.preventDefault();
    exitSelection();
  }
}
// 列表末尾的哨兵只在实际滚动到附近时才继续分页，避免内容变高本身反复触发加载。
const sentinel = ref<HTMLElement>();
let observer: IntersectionObserver | undefined;
function observe(el: HTMLElement | null, drop?: HTMLElement | null) {
  if (drop) observer?.unobserve(drop);
  if (el && observer) observer.observe(el);
}
function more() {
  if (drag || !sentinel.value) return;
  if (!list.hasNextPage.value || list.isFetchingNextPage.value) return;
  void list.fetchNextPage();
}
watch(sentinel, (el, old) => observe(el ?? null, old ?? null));
onMounted(() => {
  observer = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) more();
    },
    { rootMargin: "300px" },
  );
  observe(sentinel.value ?? null);
  window.addEventListener("keydown", keys);
  window.addEventListener("resize", invalidate);
});
onUnmounted(() => {
  observer?.disconnect();
  window.removeEventListener("keydown", keys);
  window.removeEventListener("resize", invalidate);
});
function invalidate() {
  rectCache = null;
}
const adjusted = ref("");
const undo = ref<{ action: string; items: Asset[] }>();
async function batch(action: string, items: Asset[]) {
  if (action === "set_taken" && !adjusted.value)
    throw Error("请选择拍摄日期和时间");
  if (
    ["set_taken", "reset_taken"].includes(action) &&
    !confirm(
      (action === "set_taken"
        ? "统一设置为 " + adjusted.value.replace("T", " ")
        : "恢复来源拍摄时间") +
        "，影响 " +
        items.length +
        " 项。仅修改云端记录，继续？",
    )
  )
    return;

  const title =
    action === "create_album"
      ? prompt("用所选 " + items.length + " 项新建云端相册")?.trim()
      : undefined;
  if (action === "create_album" && !title) return;
  const dest = editable.value.find((c) => c.id === destination.value);
  const from = action === "add" ? dest : selected.value;
  if (
    action === "purge" &&
    !confirm(
      "永久删除选中的 " + items.length + " 项及其全部历史版本？无法撤销。",
    )
  )
    return;
  if (
    action === "trash" &&
    !confirm(
      "将选中的 " +
        items.length +
        " 项从所有相册移到云端回收站？手机原件保留。",
    )
  )
    return;
  const pos =
    action === "order" ? prompt("起始位置，从 0 开始", "0") : undefined;
  if (pos === null) return;
  await api(
    "/photo-actions",
    "POST",
    {
      action,
      title,
      ...(action === "set_taken"
        ? { taken: new Date(adjusted.value).toISOString() }
        : {}),
      items: items.map(({ id, revision }) => ({ id, revision })),
      album: from?.id,
      revision: from?.revision,
      target: dest?.id,
      target_revision: dest?.revision,
      position: pos === undefined ? undefined : chosen(pos),
    },
    { "Idempotency-Key": crypto.randomUUID() },
  );
  const inverse: Record<string, [string, keyof Asset, boolean]> = {
    archive: ["unarchive", "archived", true],
    unarchive: ["archive", "archived", false],
    hide: ["unhide", "hidden", true],
    unhide: ["hide", "hidden", false],
    trash: ["restore", "trashed", true],
    favorite: ["unfavorite", "favorite", true],
    unfavorite: ["favorite", "favorite", false],
  };
  const info = inverse[action];
  const changed = info
    ? items.filter((i) => Boolean(i[info[1]]) !== info[2])
    : [];
  undo.value = changed.length
    ? {
        action: info[0],
        items: changed.map((i) => ({ ...i, revision: i.revision + 1 })),
      }
    : undefined;
  if (local(model.value)) clearSelection();
  if (action === "trash" && photo.value) close();
  await refresh();
}
async function revert() {
  const previous = undo.value;
  if (!previous) return;
  await batch(previous.action, previous.items);
  undo.value = undefined;
}
async function organize(action: string) {
  const active = photo.value!;
  await batch(action, [active]);
  if (action !== "trash" && photo.value?.id === active.id) close();
}
async function copyAlbum(item = selected.value!) {
  const title = prompt("独立云端副本的名称", item.title);
  if (!title?.trim()) return;
  const copy = await api<Collection>(
    "/albums/" + item.id + "/copies",
    "POST",
    { title },
    {
      "If-Match": String(item.revision),
      "Idempotency-Key": crypto.randomUUID(),
    },
  );
  await refresh();
  managing.value = false;
  focus.value = copy.id;
}
async function automatic() {
  await api("/albums/" + album.value + "/cover", "DELETE", undefined, {
    "If-Match": String(selected.value!.revision),
  });
  await refresh();
}
async function caption() {
  const p = photo.value!;
  await api(
    "/assets/" + p.id,
    "PATCH",
    { caption: p.caption },
    { "If-Match": String(p.revision) },
  );
  await refresh();
}
const list = useInfiniteQuery({
  queryKey: computed(() => [
    "photos",
    "assets",
    album.value,
    mode.value,
    filters.value,
  ]),
  initialPageParam: "",
  queryFn: ({ pageParam }) =>
    api<Page>(
      "/assets?" +
        scope.value +
        (pageParam ? "&cursor=" + encodeURIComponent(pageParam) : ""),
    ),
  getNextPageParam: (p) => p.next_cursor,
  retry: false,
});
const scale = ref("day");
const timeline = computed(() => {
  const formatter = new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: scale.value === "year" ? undefined : "long",
    day: scale.value === "day" ? "numeric" : undefined,
  });
  const groups = new Map<string, Asset[]>();
  const seen = new Set<string>();
  for (const page of list.data.value?.pages ?? [])
    for (const asset of page.items) {
      if (seen.has(asset.id)) continue;
      seen.add(asset.id);
      const label = album.value
        ? selected.value!.title
        : asset.taken
          ? formatter.format(new Date(asset.taken))
          : "拍摄时间未知";
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label)!.push(asset);
    }
  return groups;
});
function path(c: Collection) {
  const names = [c.title];
  while (c.parent) {
    const parent = collections.value.find((i) => i.id === c.parent);
    if (!parent) break;
    names.unshift(parent.title);
    c = parent;
  }
  return names.join(" / ");
}
const entries = computed(() =>
  collections.value.filter((c) =>
    search.value
      ? c.title.toLowerCase().includes(search.value.toLowerCase())
      : c.parent === (selected.value?.kind === "folder" ? focus.value : null),
  ),
);
const editable = computed(() => collections.value.filter(cloud));
const paired = computed(() =>
  photo.value?.resources.find(
    (r) => r.version === photo.value?.version && r.role === "pairedVideo",
  ),
);
const density = ref(155);
const ordered = computed(() => Array.from(timeline.value.values()).flat());
let countTimer: ReturnType<typeof setTimeout> | undefined;
// 监听放在列表与已加载窗口之后：watch 创建时会立即读取一次来源。
watch([countKey, scope, localCount], () => {
  clearTimeout(countTimer);
  if (isEmpty(model.value) || localCount.value || drag) return;
  countTimer = setTimeout(() => {
    if (drag) return;
    guard(async () => {
      await resolve(model.value);
    });
  }, 150);
});
const current = computed(() =>
  ordered.value.findIndex((i) => i.id === photo.value?.id),
);
let requestID = 0;
async function step(delta: number) {
  const previous = photo.value;
  if (!previous || current.value < 0) return;
  if (previous.caption !== originalCaption && !confirm("放弃尚未保存的说明？"))
    return;
  if (
    delta > 0 &&
    current.value === ordered.value.length - 1 &&
    list.hasNextPage.value
  )
    await list.fetchNextPage({ throwOnError: true });
  if (photo.value !== previous || current.value < 0) return;
  const item = ordered.value[current.value + delta];
  if (item) await open(item);
}
function navigate(event: KeyboardEvent) {
  if ((event.target as HTMLElement).closest("input,select,textarea,video"))
    return;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    void guard(() => step(event.key === "ArrowRight" ? 1 : -1));
  }
}
let originalCaption = "";
function close() {
  requestID++;
  viewer.value?.close();
  photo.value = undefined;
  playing.value = false;
  target.value = "";
  error.value = "";
}
async function guard(work: () => Promise<void>) {
  error.value = "";
  try {
    await work();
  } catch (e) {
    error.value = description(e);
  }
}
async function refresh() {
  // 刷新会重取已加载的所有分页；恢复滚动位置，从详情或批量操作返回时视图不跳。
  const { scrollY: y } = window;
  await cache.invalidateQueries({ queryKey: ["photos"] });
  await nextTick();
  if (window.scrollY !== y) window.scrollTo(0, y);
  const active = photo.value;
  if (active) {
    const detail = await api<Detail>("/assets/" + active.id);
    if (photo.value === active) {
      photo.value = detail;
      originalCaption = detail.caption;
    }
  }
}
async function open(item: Asset) {
  const id = ++requestID;
  const result = await api<Detail>("/assets/" + item.id);
  if (id !== requestID) return;
  photo.value = result;
  originalCaption = result.caption;
  playing.value = false;
  target.value = "";
  position.value = null;
  viewer.value?.showModal();
}
const form = ref({
  id: "",
  kind: "album",
  title: "",
  parent: "",
  position: null as number | string | null,
  revision: 0,
  key: "",
});
function edit(kind: string, item?: Collection) {
  form.value = {
    id: item?.id ?? "",
    title: item?.title ?? "",
    parent:
      item?.parent ??
      (selected.value &&
      cloud(selected.value) &&
      selected.value.kind === "folder"
        ? focus.value
        : ""),
    kind,
    position: item?.position ?? null,
    revision: item?.revision ?? 0,
    key: crypto.randomUUID(),
  };
  editor.value?.showModal();
}
// 空值表示由服务器追加到末尾；固定发 0 会让所有新相册、新成员争用同一位置。
function chosen(value: number | string | null) {
  if (value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}
function endpoint(kind: string) {
  return kind === "album" ? "/albums" : "/album-folders";
}
async function save() {
  const f = form.value;
  const body: Record<string, unknown> = {
    title: f.title,
    parent: f.parent || null,
  };
  const pos = chosen(f.position);
  if (pos !== null) body.position = pos;
  const row = await api<Collection>(
    endpoint(f.kind) + (f.id ? "/" + f.id : ""),
    f.id ? "PATCH" : "POST",
    body,
    f.id ? { "If-Match": String(f.revision) } : { "Idempotency-Key": f.key },
  );
  editor.value?.close();
  await refresh();
  enter(row);
}
async function remove(c: Collection) {
  // 文件夹删除不会连带删除子项。客户端先明确提示，服务端仍会以 409 兜底。
  if (c.kind === "folder") {
    const children = collections.value.filter((i) => i.parent === c.id).length;
    if (children) {
      error.value =
        "「" +
        c.title +
        "」中还有 " +
        children +
        " 个相册或文件夹。请先移走或删除它们，照片不会被删除。";
      return;
    }
  }
  if (!confirm("删除「" + c.title + "」？照片和视频仍会保留。")) return;
  await api(endpoint(c.kind) + "/" + c.id, "DELETE", undefined, {
    "If-Match": String(c.revision),
  });
  focus.value = c.parent || "";
  await refresh();
}
async function membership(c: Collection, remove = false) {
  // 不填顺序表示追加，服务端按当前最大位置 +1 落位。
  const pos = chosen(position.value);
  await api(
    "/albums/" + c.id + "/assets/" + photo.value!.id,
    remove ? "DELETE" : "PUT",
    remove ? undefined : pos === null ? {} : { position: pos },
    { "If-Match": String(c.revision) },
  );
  await refresh();
}
async function favorite() {
  const p = photo.value!;
  await api(
    "/assets/" + p.id,
    "PATCH",
    { favorite: !p.favorite },
    { "If-Match": String(p.revision) },
  );
  await refresh();
}
</script>
<template>
  <section>
    <div class="toolbar">
      <button
        :class="{ primary: !managing && !focus && !mode }"
        @click="browse('')"
      >
        时间轴</button
      ><button
        :class="{ primary: managing }"
        @click="
          browse('');
          managing = true;
        "
      >
        相册管理
      </button>
      <button
        :class="{ primary: mode === 'favorite' }"
        @click="browse('favorite')"
      >
        我的收藏
      </button>
      <button
        :class="{ primary: mode === 'archived' }"
        @click="browse('archived')"
      >
        已归档
      </button>
      <button :class="{ primary: mode === 'hidden' }" @click="browse('hidden')">
        已隐藏
      </button>
      <button :class="{ primary: trash }" @click="browse('trash')">
        相册回收站
      </button>
      <template v-if="!mode">
        <input
          v-if="!focus"
          type="file"
          multiple
          accept="image/*,video/*"
          hidden
          ref="filePicker"
          @change="uploadMedia"
        />
        <button v-if="!focus" @click="filePicker?.click()">
          上传照片和视频
        </button>
        <input
          v-if="!album"
          v-model.trim="search"
          placeholder="搜索相册或文件夹"
          type="search"
        />
        <button @click="edit('folder')"><Folder />新建相册文件夹</button>
        <button @click="edit('album')"><Plus />新建相册</button></template
      >
    </div>
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-if="tree.isError.value || list.isError.value" role="alert">
      无法加载相册，请刷新重试
    </p>
    <div v-if="selected" class="toolbar">
      <button @click="focus = selected.parent || ''">← 返回</button
      ><strong>{{ path(selected) }}</strong>
      <template v-if="cloud(selected)"
        ><button @click="edit(selected.kind, selected)">编辑</button
        ><button class="danger" @click="guard(() => remove(selected!))">
          删除
        </button></template
      >
      <template v-else
        ><span>来源只读</span
        ><button v-if="album" @click="guard(copyAlbum)">
          复制到云端
        </button></template
      >
    </div>
    <template v-if="managing"
      ><h2>相册管理</h2>
      <p>点击相册或文件夹打开，使用「⋯」或右键管理。手机来源只读。</p>
      <p v-if="!entries.length">暂无相册或文件夹</p></template
    >
    <div v-if="!album && !mode" class="albums">
      <div
        class="album-card"
        v-for="c in entries"
        :key="c.id"
        @contextmenu.prevent="showMenu($event, c)"
      >
        <button @click="enter(c)">
          <Media
            v-if="c.cover"
            :key="c.cover"
            :path="'/assets/' + c.cover"
          /><component v-else :is="c.kind === 'folder' ? Folder : Images" />{{
            c.title
          }}<small v-if="c.kind === 'album'">{{ c.asset_count }} 项</small
          ><small>{{
            cloud(c) ? "云端" : c.removed ? "来源已移除" : "来源只读"
          }}</small></button
        ><button
          aria-label="更多操作"
          :title="c.title + ' · 更多操作'"
          @click="showMenu($event, c)"
        >
          ⋯
        </button>
      </div>
    </div>
    <template v-if="!managing && selected?.kind !== 'folder'">
      <details
        v-if="!album && !mode"
        @toggle="analyzing = ($event.target as HTMLDetailsElement).open"
      >
        <summary>存储分析</summary>
        <p>
          按来源统计在库资产当前版本的逻辑大小。共享原件会重复计入，实际可释放空间可能更少。
        </p>
        <p v-if="usage.isLoading.value">正在统计…</p>
        <button v-else-if="usage.isError.value" @click="usage.refetch()">
          统计失败，重试
        </button>
        <div v-else class="toolbar">
          <button
            v-for="row in usage.data.value?.items"
            :key="row.source + row.kind"
            @click="inspect(row)"
          >
            {{
              row.source.startsWith("cloud:")
                ? "云端导入"
                : (row.label || "备份设备") + " · " + row.source.slice(-6)
            }}
            · {{ kindNames[row.kind] }} · {{ row.assets }} 项 ·
            {{ size(row.bytes) }}
          </button>
          <span v-if="!usage.data.value?.items.length">暂无在库资产</span>
        </div>
      </details>
      <p v-if="mode === 'hidden'">
        隐藏只影响图库和相册中的展示，不会加密原件。取消隐藏后保留原相册关系。
      </p>
      <p v-if="mode === 'archived'">
        归档会从时间轴移除，仍可在所属相册、收藏和文件名搜索中找到。
      </p>
      <form class="toolbar library-search" @submit.prevent="applyFilters">
        <span v-if="draft.source">{{
          draft.source.startsWith("cloud:")
            ? "云端导入"
            : "备份来源 · " + draft.source.slice(-6)
        }}</span>
        <input type="search" placeholder="文件名或说明" v-model="draft.q" />
        <select aria-label="媒体类型" v-model="draft.kind">
          <option value="">全部类型</option>
          <option value="photo">照片</option>
          <option value="video">视频</option>
          <option value="live">Live Photo</option>
          <option value="raw">RAW</option>
        </select>
        <details
          :open="
            !!(
              filters.from ||
              filters.until ||
              filters.unfiled ||
              filters.sort ||
              filters.subtype ||
              filters.near ||
              filters.min_pixels ||
              filters.min_bytes ||
              filters.extension ||
              filters.duplicates
            )
          "
        >
          <summary>更多筛选</summary>
          <div class="conditions">
            <label
              >照片属性<select v-model="draft.subtype">
                <option value="">不限</option>
                <option value="screenshot">截图</option>
                <option value="panorama">全景</option>
                <option value="burst">连拍</option>
              </select></label
            >
            <label
              >百万像素下限<input
                type="number"
                min="0"
                step="any"
                v-model.number="draft.pixels"
            /></label>
            <label
              >附近 ±0.1° <input placeholder="纬度,经度" v-model="draft.near"
            /></label>
            <label
              >扩展名<input placeholder="例如 HEIC" v-model="draft.extension"
            /></label>
            <label
              >最小体积（MiB）<input
                type="number"
                min="0"
                step="any"
                v-model.number="draft.minimum"
            /></label>
            <label v-if="!trash"
              ><input
                type="checkbox"
                v-model="draft.duplicates"
              />当前资源完全重复</label
            >
            <label
              >拍摄自
              <input
                type="date"
                v-model="draft.start"
                :max="draft.end || undefined"
            /></label>
            <label
              >至
              <input
                type="date"
                v-model="draft.end"
                :min="draft.start || undefined"
            /></label>
            <label v-if="!album"
              ><input
                type="checkbox"
                v-model="draft.unfiled"
              />未加入云端相册</label
            >
            <label><input type="checkbox" v-model="draft.asc" />反向排序</label>
          </div>
        </details>
        <button>筛选</button
        ><button
          v-if="Object.keys(filters).length"
          type="button"
          @click="resetFilters"
        >
          清除筛选
        </button>
      </form>
      <div class="toolbar" :class="{ selecting }">
        <template v-if="album && selected"
          >{{ selected.asset_count }} 项 · {{ selected.video_count }} 个视频
          <button v-if="cloud(selected)" @click="guard(automatic)">
            自动封面
          </button></template
        >
        <!-- 回收站的两个整体动作独立于勾选：不需要先选区也能一次恢复或清空。 -->
        <template v-if="trash">
          <button :disabled="busy || !ordered.length" @click="guard(restoreAll)">
            恢复全部
          </button>
          <button
            :disabled="busy || !ordered.length"
            class="danger"
            @click="guard(trashAll)"
          >
            清空回收站
          </button>
        </template>
        <select
          v-if="!album && !selecting && !trash"
          v-model="scale"
          aria-label="时间分组"
        >
          <option value="day">按日</option>
          <option value="month">按月</option>
          <option value="year">按年</option>
        </select>
        <select v-if="!selecting" v-model="density" aria-label="网格密度">
          <option :value="96">紧凑</option>
          <option :value="155">标准</option>
          <option :value="235">大图</option>
        </select>
        <button v-if="!selecting" @click="active = true">批量选择</button>
        <template v-if="selecting">
          <span class="count" aria-live="polite"
            >已选 {{ totalSelected }} 项{{
              model.all ? "（跨全部页面）" : ""
            }}</span
          >
          <button
            class="primary"
            v-if="!model.all"
            :disabled="busy"
            @click="guard(selectAll)"
          >
            {{ busy ? "处理中…" : "全选所有匹配项" }}
          </button>
          <button :disabled="busy" @click="invertSelection">反向选择</button>
          <button :disabled="busy" @click="exitSelection">取消选择</button>
          <template v-if="trash">
            <button
              :disabled="busy || !totalSelected"
              @click="guard(() => applyBulk('restore'))"
            >
              恢复
            </button>
            <button
              class="danger"
              :disabled="busy || !totalSelected"
              @click="guard(() => applyBulk('purge'))"
            >
              永久删除
            </button>
          </template>
          <template v-else>
            <select v-model="destination" aria-label="批量目标">
              <option value="">选择云端相册</option>
              <option
                v-for="c in editable.filter(
                  (i) => i.kind === 'album' && i.id !== album,
                )"
                :key="c.id"
                :value="c.id"
              >
                {{ path(c) }}
              </option>
            </select>
            <button
              :disabled="busy || !destination || !totalSelected"
              @click="guard(addToAlbum)"
            >
              批量加入
            </button>
            <button
              v-if="album && selected && cloud(selected)"
              :disabled="busy || !totalSelected"
              @click="guard(() => applyBulk('remove'))"
            >
              移出当前相册
            </button>
            <template v-if="album && selected && cloud(selected)">
              <button
                v-if="precise && chosenItems.length === 1"
                @click="guard(() => batch('cover', chosenItems))"
              >
                设为封面
              </button>
              <button
                :disabled="!precise"
                @click="guard(() => batch('order', chosenItems))"
              >
                调整顺序
              </button>
            </template>
            <button :disabled="busy || !totalSelected" @click="download">
              下载
            </button>
            <button :aria-expanded="!!moreOpen" @click="openMore($event)">
              更多整理
            </button>
            <button
              class="danger"
              :disabled="busy || !totalSelected"
              @click="guard(() => applyBulk('trash'))"
            >
              {{ busy ? "处理中…" : "移到回收站" }}
            </button>
          </template>
        </template>
      </div>
      <p v-if="notice" role="status">{{ notice }}</p>
      <p v-if="undo" role="status">
        已更新 {{ undo.items.length }} 项
        <button @click="guard(revert)">撤销</button>
      </p>
      <p v-if="filters.duplicates">
        这些资产在图库中有相同的当前资源。说明、历史版本和所属相册可能不同，请逐项核对后再删除。
      </p>
      <p v-if="list.isPending.value">正在读取…</p>
      <div class="empty" v-else-if="!timeline.size && !list.isError.value">
        <Images />{{
          Object.keys(filters).length
            ? "没有匹配的照片或视频"
            : mode
              ? "暂无内容"
              : album
                ? "在时间轴打开照片后加入此相册"
                : "可从我的文件选择照片或视频加入时间轴"
        }}
      </div>
      <div ref="groups" class="groups" @mousedown="startDrag">
        <template v-for="[label, items] in timeline" :key="label">
          <h2 class="group-head">
            <label class="group-pick">
              <input
                type="checkbox"
                :checked="groupState(items) === 2"
                :indeterminate="groupState(items) === 1"
                :aria-label="'选择 ' + label + ' 的全部照片'"
                @change="groupPick(items)"
              />
            </label>
            {{ label }}
            <small v-if="selecting">已加载 {{ items.length }} 项</small>
          </h2>
          <div class="grid-photos" :style="{ '--tile': density + 'px' }">
            <button
              v-for="item in items"
              :key="item.id"
              v-memo="[
                item.id,
                item.version,
                item.favorite,
                selecting,
                isChosen(item.id),
              ]"
              :data-id="item.id"
              :aria-pressed="selecting ? isChosen(item.id) : undefined"
              aria-label="查看资产"
              @click="click(item, $event)"
              @dblclick.prevent="open(item)"
              @contextmenu.prevent="!model.all && showMenu($event, undefined, item)"
            >
              <Media
                :path="'/assets/' + item.id"
                :key="item.id + ':' + item.version"
              />
              <i class="pick"
                role="checkbox"
                :aria-checked="isChosen(item.id)"
                :aria-label="'选择照片 ' + item.id"
                @click.stop.prevent="pickFlag(item)"
              ></i>
              <span v-if="item.kind !== 'photo'">{{
                item.kind === "live"
                  ? "Live Photo"
                  : item.kind === "video"
                    ? "视频"
                    : "RAW"
              }}</span><Heart v-if="item.favorite" fill="white" />
            </button>
          </div>
        </template>
      </div>
      <div ref="sentinel">
        <button v-if="list.hasNextPage.value" @click="list.fetchNextPage()">
          加载更多
        </button>
      </div>
    </template>
    <div
      v-if="box"
      class="marquee"
      :style="{
        left: box.x + 'px',
        top: box.y + 'px',
        width: box.w + 'px',
        height: box.h + 'px',
      }"
    ></div>
    <dialog ref="editor" @cancel="error = ''">
      <form @submit.prevent="guard(save)">
        <header>
          <h2>
            {{ form.id ? "编辑" : "新建"
            }}{{ form.kind === "folder" ? "相册文件夹" : "相册" }}
          </h2>
          <button type="button" @click="editor?.close()" aria-label="关闭">
            <X />
          </button>
        </header>
        <p v-if="error" role="alert">{{ error }}</p>
        <input placeholder="名称" v-model="form.title" autofocus required />
        <label
          >位置<select v-model="form.parent">
            <option value="">顶层</option>
            <option
              v-for="c in editable.filter(
                (i) => i.kind === 'folder' && i.id !== form.id,
              )"
              :key="c.id"
              :value="c.id"
            >
              {{ path(c) }}
            </option>
          </select></label
        >
        <label
          >顺序<input
            type="number"
            min="0"
            placeholder="末尾"
            v-model.number="form.position"
        /></label>
        <footer><button class="primary">保存</button></footer>
      </form>
    </dialog>
    <dialog
      ref="viewer"
      class="viewer"
      @keydown="navigate"
      @cancel.prevent="close"
    >
      <template v-if="photo">
        <header>
          <h2>
            {{
              photo.taken
                ? new Date(photo.taken).toLocaleString()
                : "拍摄时间未知"
            }}
          </h2>
          <button
            aria-label="上一张"
            :disabled="current <= 0"
            @click="guard(() => step(-1))"
          >
            ←
          </button>
          <button
            aria-label="下一张"
            :disabled="
              current < 0 ||
              (current === ordered.length - 1 && !list.hasNextPage.value)
            "
            @click="guard(() => step(1))"
          >
            →
          </button>
          <button
            :aria-label="photo.favorite ? '取消收藏' : '收藏'"
            @click="guard(favorite)"
          >
            <Heart :fill="photo.favorite ? '#cc5b50' : 'none'" />
          </button>
          <button aria-label="关闭" @click="close"><X /></button>
        </header>
        <p v-if="error" role="alert">{{ error }}</p>
        <Media
          v-if="playing && paired"
          :path="'/asset-resources/' + paired.id"
          large
        />
        <Media v-else :key="photo.id" :path="'/assets/' + photo.id" large />
        <button v-if="paired" @click="playing = !playing">
          {{ playing ? "查看静态图" : "播放 Live Photo" }}
        </button>
        <div class="toolbar">
          <input
            v-model="photo.caption"
            maxlength="2048"
            placeholder="照片说明"
          /><button @click="guard(caption)">保存说明</button>
        </div>
        <div class="toolbar">
          <button
            @click="
              guard(() => organize(photo!.archived ? 'unarchive' : 'archive'))
            "
          >
            {{ photo.archived ? "取消归档" : "归档（保留相册）" }}
          </button>
          <button
            @click="guard(() => organize(photo!.hidden ? 'unhide' : 'hide'))"
          >
            {{ photo.hidden ? "取消隐藏" : "隐藏（不加密）" }}
          </button>
        </div>
        <button class="danger" @click="guard(() => organize('trash'))">
          移到云端回收站
        </button>
        <p v-if="photo.removed">来源已移除，云端仍保留原件</p>
        <div class="toolbar">
          <button @click="guard(() => batch('create_album', [photo!]))">
            新建相册并加入
          </button>
          <select aria-label="目标相册" v-model="target">
            <option value="">选择云端相册</option>
            <option
              v-for="c in editable.filter((i) => i.kind === 'album')"
              :value="c.id"
              :key="c.id"
            >
              {{ path(c) }}
            </option>
          </select>
          <input
            aria-label="成员顺序"
            type="number"
            min="0"
            placeholder="末尾"
            v-model.number="position"
          />
          <button
            class="primary"
            :disabled="!target"
            @click="
              guard(() => membership(editable.find((c) => c.id === target)!))
            "
          >
            {{ photo.albums.includes(target) ? "更新顺序" : "加入相册" }}
          </button>
        </div>
        <div
          v-for="c in collections.filter((i) => photo?.albums.includes(i.id))"
          :key="c.id"
        >
          {{ path(c)
          }}<button v-if="cloud(c)" @click="guard(() => membership(c, true))">
            移出相册
          </button>
        </div>
        <dl class="facts">
          <dt>来源</dt>
          <dd>
            {{
              photo.source.startsWith("cloud:")
                ? "云端导入"
                : "备份来源 · " + photo.source.slice(-6)
            }}
          </dd>
          <template v-if="photo.adjusted_taken"
            ><dt>来源时间</dt>
            <dd>
              {{
                photo.original_taken
                  ? new Date(photo.original_taken).toLocaleString()
                  : "未知"
              }}
            </dd></template
          >
          <template v-if="photo.metadata.width && photo.metadata.height"
            ><dt>尺寸</dt>
            <dd>
              {{ photo.metadata.width }} × {{ photo.metadata.height }}
            </dd></template
          >
          <template v-if="Number(photo.metadata.duration) > 0"
            ><dt>时长</dt>
            <dd>
              {{ Number(photo.metadata.duration).toFixed(1) }} 秒
            </dd></template
          >
          <template
            v-if="
              photo.metadata.latitude != null &&
              photo.metadata.longitude != null
            "
            ><dt>拍摄坐标</dt>
            <dd>
              {{ photo.metadata.latitude }}, {{ photo.metadata.longitude }}
              <button @click="nearby">查看附近照片</button>
            </dd></template
          >
        </dl>
        <details>
          <summary>元数据</summary>
          <pre>{{ JSON.stringify(photo.metadata, null, 2) }}</pre>
        </details>
        <a
          v-for="r in photo.resources"
          :key="r.id"
          :href="base + '/asset-resources/' + r.id + '/content'"
          ><Download />v{{ r.version }} · {{ r.role }} · {{ r.name }} ·
          {{ size(r.size) }}</a
        >
      </template>
    </dialog>
    <div
      ref="moreMenu"
      popover="auto"
      class="photo-menu more-menu"
      @toggle="moreOpen = ($event as ToggleEvent).newState === 'open'"
      @click="moreMenu?.hidePopover()"
    >
      <button
        :disabled="busy"
        @click="
          guard(() =>
            applyBulk(mode === 'favorite' ? 'unfavorite' : 'favorite'),
          )
        "
      >
        {{ mode === "favorite" ? "取消收藏" : "收藏" }}
      </button>
      <button
        :disabled="busy"
        @click="
          guard(() => applyBulk(mode === 'archived' ? 'unarchive' : 'archive'))
        "
      >
        {{ mode === "archived" ? "取消归档" : "归档" }}
      </button>
      <button
        :disabled="busy"
        @click="
          guard(() => applyBulk(mode === 'hidden' ? 'unhide' : 'hide'))
        "
      >
        {{ mode === "hidden" ? "取消隐藏" : "隐藏（不加密）" }}
      </button>
      <button :disabled="busy" @click="guard(newAlbum)">
        用所选项目新建相册
      </button>
      <details @click.stop @toggle="fitMore">
        <summary>调整拍摄时间</summary>
        <input
          type="datetime-local"
          aria-label="新的拍摄时间"
          v-model="adjusted"
        />
        <button
          :disabled="!precise || !adjusted"
          @click="guard(() => batch('set_taken', chosenItems))"
        >
          统一设置
        </button>
        <button
          :disabled="!precise"
          @click="guard(() => batch('reset_taken', chosenItems))"
        >
          恢复来源时间
        </button>
      </details>
      <p v-if="!precise">调整时间、顺序和封面需要所选项目都在已加载范围内。</p>
    </div>
    <div
      ref="popup"
      popover="auto"
      class="photo-menu"
      @click="popup?.hidePopover()"
    >
      <template v-if="menuCollection">
        <button @click="enter(menuCollection)">打开</button>
        <template v-if="cloud(menuCollection)">
          <button @click="edit(menuCollection.kind, menuCollection)">
            重命名、移动或排序
          </button>
          <button class="danger" @click="guard(() => remove(menuCollection!))">
            删除{{ menuCollection.kind === "folder" ? "文件夹" : "相册" }}
          </button>
        </template>
        <button
          v-if="menuCollection.kind === 'album'"
          @click="guard(() => copyAlbum(menuCollection!))"
        >
          复制到云端
        </button>
      </template>
      <template v-else-if="menuAsset">
        <template v-if="trash">
          <button @click="guard(() => quick('restore'))">恢复</button>
          <button class="danger" @click="guard(() => quick('purge'))">
            永久删除
          </button>
        </template>
        <template v-else>
          <button @click="guard(() => open(menuAsset!))">查看详情与下载</button>
          <button
            @click="
              guard(() =>
                quick(menuAsset!.favorite ? 'unfavorite' : 'favorite'),
              )
            "
          >
            {{ menuAsset.favorite ? "取消收藏" : "收藏" }}
          </button>
          <button @click="guard(() => quick('select'))">选择目标相册…</button>
          <template v-if="album && selected && cloud(selected)">
            <button @click="guard(() => quick('cover'))">设为封面</button>
            <button @click="guard(() => quick('order'))">调整顺序</button>
            <button @click="guard(() => quick('remove'))">移出当前相册</button>
          </template>
          <button class="danger" @click="guard(() => quick('trash'))">
            移到云端回收站
          </button>
        </template></template
      >
    </div>
  </section>
</template>
<style scoped>
.album-card {
  display: flex;
  max-width: 100%;
  gap: 2px;
}
.album-card button:first-child {
  min-width: 0;
}
.photo-menu {
  position: fixed;
  inset: auto;
  margin: 0;
  padding: 6px;
  border: 1px solid #d9e2e2;
  border-radius: 14px;
  box-shadow: 0 8px 32px #15353626;
  max-height: calc(100dvh - 16px);
}
.photo-menu button {
  width: 100%;
  justify-content: flex-start;
  display: flex;
  background: white;
}
.photo-menu button:hover,
.photo-menu button:focus-visible {
  background: #eef5f4;
}

.albums .media {
  width: 48px;
  flex: none;
}
/* 选择条与普通工具栏同高且不换行：进入选择模式不改变网格布局，也不造成页面跳动。 */
.toolbar,
.toolbar.selecting {
  min-height: 42px;
}
.toolbar.selecting {
  height: 42px;
  flex-wrap: nowrap;
  overflow-x: auto;
  overflow-y: hidden;
  align-items: center;
  gap: 8px;
  margin-bottom: 20px;
}
@media (min-width: 900px) {
  .toolbar.selecting {
    position: sticky;
    top: 0;
    z-index: 6;
    background: #fff;
    border-bottom: 1px solid var(--line);
  }
}
.toolbar.selecting .count {
  white-space: nowrap;
  font-weight: 600;
}
.groups {
  position: relative;
}
.group-head {
  display: flex;
  align-items: center;
  gap: 10px;
}
.group-pick {
  display: grid;
  place-items: center;
  margin: 0;
  opacity: 0;
  transition: opacity 0.12s;
}
.group-head:hover .group-pick,
.selecting .group-pick {
  opacity: 1;
}
.group-pick input {
  width: 18px;
  height: 18px;
  margin: 0;
  accent-color: #087e76;
}
/* 悬停时才出现的圆点按钮，选中状态不遮挡照片内容。 */
.grid-photos .pick {
  position: absolute;
  top: 8px;
  left: 8px;
  bottom: auto;
  display: grid;
  place-items: center;
  width: 22px;
  height: 22px;
  padding: 0;
  box-sizing: border-box;
  border: 2px solid #ffffffd9;
  border-radius: 50%;
  background: #10212466;
  color: #fff;
  font-size: 12px;
  font-style: normal;
  font-weight: 700;
  opacity: 0;
  transition: opacity 0.12s, background 0.12s;
  cursor: pointer;
}
.grid-photos button:hover .pick,
.grid-photos button:focus-visible .pick,
.grid-photos .pick[aria-checked="true"] {
  opacity: 1;
}
.grid-photos .pick[aria-checked="true"] {
  background: #087e76;
  border-color: #fff;
}
.grid-photos .pick[aria-checked="true"]::after {
  content: "✓";
}
.marquee {
  position: fixed;
  z-index: 30;
  border: 1px solid #087e76;
  border-radius: 4px;
  background: #087e7624;
  pointer-events: none;
}
.more-menu {
  min-width: 208px;
  max-height: calc(100dvh - 24px);
  overflow: auto;
}
.more-menu summary {
  padding: 6px 8px;
  cursor: pointer;
}
.more-menu details button {
  margin-top: 4px;
}
.grid-photos button {
  scroll-margin-top: 165px;
}
.grid-photos button[aria-pressed="true"] {
  outline: 2px solid #087e76;
  outline-offset: 1px;
}
.grid-photos strong {
  padding: 20px 10px;
  white-space: normal;
}
.albums {
  display: flex;
  gap: 10px;
  flex-wrap: wrap;
  margin: 20px 0;
}
.albums button {
  background: #f3f6f6;
  max-width: 100%;
  white-space: normal;
  word-break: break-word;
}
.albums small {
  color: #6a797c;
}
.grid-photos {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, var(--tile)), 1fr));
  gap: 10px;
  margin: 15px 0 30px;
}
.grid-photos button {
  padding: 0;
  position: relative;
  overflow: hidden;
}
.grid-photos span,
.grid-photos svg {
  position: absolute;
  bottom: 10px;
  left: 10px;
  color: white;
  background: #102124a8;
  padding: 3px 7px;
  border-radius: 6px;
  font-size: 12px;
}
.grid-photos svg {
  top: 10px;
  padding: 3px;
  width: 24px;
  height: 24px;
}
.facts {
  display: grid;
  grid-template-columns: auto 1fr;
  gap: 10px;
}
.facts dt {
  color: var(--muted);
}
.facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.library-search select {
  margin: 0;
}
.library-search input[type="search"] {
  flex: 1;
  min-width: 140px;
}
.library-search details[open] {
  order: 2;
  flex-basis: 100%;
}
.conditions {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: 12px;
  padding: 16px 0;
}
.conditions label {
  display: flex;
  align-items: center;
  gap: 8px;
}
.conditions input:not([type="checkbox"]) {
  min-width: 0;
  width: 120px;
  flex: 1;
}
summary {
  cursor: pointer;
}
.viewer {
  width: min(94vw, 1080px);
}
.viewer .toolbar {
  margin: 18px 0;
}
.viewer input {
  width: 90px;
  margin: 0;
}
.viewer a,
pre {
  display: flex;
  white-space: pre-wrap;
  word-break: break-all;
}
select {
  max-width: 100%;
  background: #f4f6f7;
}
label {
  display: block;
  margin-top: 15px;
}
summary {
  cursor: pointer;
  padding: 10px 0;
}
</style>
