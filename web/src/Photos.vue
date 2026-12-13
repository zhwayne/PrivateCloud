<script setup lang="ts">
import { computed, ref } from "vue";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/vue-query";
import { Images, Folder, Heart, Plus, X, Download } from "@lucide/vue";
import { api, base, description, size } from "./api";
import Media from "./Media.vue";
type Collection = {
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
  id: string;
  kind: string;
  version: number;
  taken: string | null;
  favorite: boolean;
  revision: number;
  removed: boolean;
};
type Detail = Asset & {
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
const list = useInfiniteQuery({
  queryKey: computed(() => ["photos", "assets", album.value]),
  initialPageParam: "",
  queryFn: ({ pageParam }) =>
    api<Page>(
      "/assets?" +
        new URLSearchParams({
          ...(album.value ? { album: album.value } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        }),
    ),
  getNextPageParam: (p) => p.next_cursor,
  retry: false,
});
const timeline = computed(() => {
  const groups = new Map<string, Asset[]>();
  for (const page of list.data.value?.pages ?? [])
    for (const asset of page.items) {
      const label = album.value
        ? selected.value!.title
        : asset.taken
          ? new Date(asset.taken).toLocaleDateString("zh-CN", {
              year: "numeric",
              month: "long",
              day: "numeric",
            })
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
  collections.value.filter(
    (c) =>
      c.parent === (selected.value?.kind === "folder" ? focus.value : null),
  ),
);
const editable = computed(() => collections.value.filter(cloud));
const paired = computed(() =>
  photo.value?.resources.find(
    (r) => r.version === photo.value?.version && r.role === "pairedVideo",
  ),
);
function close() {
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
  await cache.invalidateQueries({ queryKey: ["photos"] });
  if (photo.value) photo.value = await api<Detail>("/assets/" + photo.value.id);
}
async function open(item: Asset) {
  photo.value = await api<Detail>("/assets/" + item.id);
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
  focus.value = row.id;
}
async function remove(c: Collection) {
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
      <button :class="{ primary: !focus }" @click="focus = ''">时间轴</button>
      <button @click="edit('folder')"><Folder />新建相册文件夹</button>
      <button @click="edit('album')"><Plus />新建相册</button>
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
      <span v-else>来源只读</span>
    </div>
    <div v-if="!album" class="albums">
      <button v-for="c in entries" :key="c.id" @click="focus = c.id">
        <component :is="c.kind === 'folder' ? Folder : Images" />{{ c.title
        }}<small>{{
          cloud(c) ? "云端" : c.removed ? "来源已移除" : "来源只读"
        }}</small>
      </button>
    </div>
    <template v-if="selected?.kind !== 'folder'">
      <p v-if="list.isPending.value">正在读取…</p>
      <div class="empty" v-else-if="!timeline.size && !list.isError.value">
        <Images />{{
          album
            ? "在时间轴打开照片后加入此相册"
            : "可从我的文件选择照片或视频加入时间轴"
        }}
      </div>
      <template v-for="[label, items] in timeline" :key="label">
        <h2>{{ label }}</h2>
        <div class="grid-photos">
          <button
            v-for="item in items"
            :key="item.id"
            @click="guard(() => open(item))"
            aria-label="查看资产"
          >
            <Media
              :path="'/assets/' + item.id"
              :key="item.id + ':' + item.version"
            />
            <span v-if="item.kind !== 'photo'">{{
              item.kind === "live"
                ? "Live Photo"
                : item.kind === "video"
                  ? "视频"
                  : "RAW"
            }}</span><Heart v-if="item.favorite" fill="white" />
          </button></div
      ></template>
      <button v-if="list.hasNextPage.value" @click="list.fetchNextPage()">
        加载更多
      </button>
    </template>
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
    <dialog ref="viewer" class="viewer" @cancel.prevent="close">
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
        <Media v-else :path="'/assets/' + photo.id" large />
        <button v-if="paired" @click="playing = !playing">
          {{ playing ? "查看静态图" : "播放 Live Photo" }}
        </button>
        <p v-if="photo.removed">来源已移除，云端仍保留原件</p>
        <div class="toolbar">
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
  </section>
</template>
<style scoped>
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
  grid-template-columns: repeat(auto-fill, minmax(155px, 1fr));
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
.viewer {
  width: min(92vw, 800px);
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
