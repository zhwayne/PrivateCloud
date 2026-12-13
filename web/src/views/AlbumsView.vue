<script setup lang="ts">
/** 相册列表。点击进入相册视图，相册内的整理在时间轴里完成。 */
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { useQuery, useQueryClient } from "@tanstack/vue-query";
import {
  Folder,
  Images,
  MoreHorizontal,
  Pencil,
  Plus,
  Trash2,
} from "@lucide/vue";
import type { Collection } from "@/api/types";
import {
  assetPreviewUrl,
  createAlbum,
  createAlbumFolder,
  listAlbumFolders,
  copyAlbum,
  clearAlbumCover,
  deleteCollection,
  listAlbums,
  patchCollection,
} from "@/api/photos";
import { describe, formatSize } from "@/api/client";
import { toast } from "@/lib/toast";
import Dialog from "@/components/ui/Dialog.vue";
import PageHeader from "@/components/layout/PageHeader.vue";
import Button from "@/components/ui/Button.vue";
import ContextMenu from "@/components/ui/ContextMenu.vue";
import Menu from "@/components/ui/Menu.vue";
import PromptDialog from "@/components/ui/PromptDialog.vue";
import ConfirmDialog from "@/components/ui/ConfirmDialog.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
import PhotoThumb from "@/components/photos/PhotoThumb.vue";
import type { MenuItem } from "@/lib/menu";

const router = useRouter();
const cache = useQueryClient();

const albums = useQuery({ queryKey: ["albums"], queryFn: () => listAlbums() });
const folders = useQuery({
  queryKey: ["album-folders"],
  queryFn: listAlbumFolders,
});
const current = ref<string | null>(null);
const folderList = computed(
  () => folders.data.value?.items.filter((f) => !f.removed) ?? [],
);
const currentFolder = computed(() =>
  folderList.value.find((f) => f.id === current.value),
);
const query = ref("");
const entries = computed(() => [
  ...folderList.value,
  ...(albums.data.value?.items ?? []),
]);
const items = computed(() =>
  entries.value.filter(
    (item) =>
      !item.removed &&
      (query.value
        ? item.title.toLowerCase().includes(query.value.toLowerCase())
        : item.parent === current.value),
  ),
);
const folderMode = ref(false);
const moving = ref<Collection | null>(null);
const destination = ref("");
const editable = (item: Collection) => item.source.startsWith("cloud:");
const endpoint = (item: Collection) =>
  item.kind === "album" ? "albums" : "album-folders";
function folderPath(folder: Collection) {
  const path = [folder.title];
  let parent = folder.parent;
  while (parent && path.length <= folderList.value.length) {
    const next = folderList.value.find((f) => f.id === parent);
    if (!next) break;
    path.unshift(next.title);
    parent = next.parent;
  }
  return path.join(" / ");
}
const refresh = () =>
  Promise.all(
    ["albums", "album-folders", "album"].map((key) =>
      cache.invalidateQueries({ queryKey: [key] }),
    ),
  );
async function manage(task: () => Promise<unknown>) {
  busy.value = true;
  try {
    await task();
    moving.value = null;
    await refresh();
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}
function move() {
  const item = moving.value;
  if (item)
    void manage(() =>
      patchCollection(
        endpoint(item),
        item.id,
        { title: item.title, parent: destination.value || null },
        item.revision,
      ),
    );
}
const creating = ref(false);
const renaming = ref<Collection | null>(null);
const removing = ref<Collection | null>(null);
const busy = ref(false);

function menuFor(album: Collection): MenuItem[] {
  const more: MenuItem[] =
    album.kind === "album" ? [{ key: "copy", label: "复制到云端相册" }] : [];
  if (!editable(album)) return more;
  return [
    ...more,
    ...(album.kind === "album"
      ? [{ key: "cover", label: "恢复自动封面" }]
      : []),
    { key: "move", label: "移动到…" },
    { key: "rename", label: "重命名", icon: Pencil },
    { key: "sep", separator: true },
    {
      key: "delete",
      label: album.kind === "album" ? "删除相册" : "删除文件夹",
      icon: Trash2,
      danger: true,
    },
  ];
}

function onMenu(album: Collection, item: MenuItem) {
  if (item.key === "move") {
    moving.value = album;
    destination.value = album.parent ?? "";
  }
  if (item.key === "copy")
    void manage(() =>
      copyAlbum(album.id, album.title + " 副本", album.revision),
    );
  if (item.key === "cover")
    void manage(() => clearAlbumCover(album.id, album.revision));
  if (item.key === "rename") renaming.value = album;
  else if (item.key === "delete") removing.value = album;
}

async function create(title: string) {
  busy.value = true;
  try {
    await (folderMode.value ? createAlbumFolder : createAlbum)(
      title,
      current.value,
    );
    query.value = "";
    creating.value = false;
    await refresh();
    toast.success(folderMode.value ? "已创建文件夹" : "已创建相册");
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

async function rename(title: string) {
  const album = renaming.value;
  renaming.value = null;
  if (!album) return;
  busy.value = true;
  try {
    await patchCollection(
      endpoint(album),
      album.id,
      { title, parent: album.parent },
      album.revision,
    );
    await refresh();
    toast.success("已重命名");
  } catch (error) {
    toast.error(describe(error));
  } finally {
    busy.value = false;
  }
}

async function remove() {
  const album = removing.value;
  removing.value = null;
  if (!album) return;
  busy.value = true;
  try {
    if (
      album.kind === "folder" &&
      entries.value.some((entry) => entry.parent === album.id)
    ) {
      toast.error("请先移走或删除文件夹中的相册和子文件夹");
      return;
    }
    await deleteCollection(endpoint(album), album.id, album.revision);
    await refresh();
    toast.success("已删除，照片仍保留在图库中");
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
        <h1 class="text-[14px] font-semibold">相册</h1>
        <p class="text-xs text-fg-muted">
          把照片整理成相册，照片本身仍保留在时间轴里。
        </p>
      </div>
      <input
        v-model.trim="query"
        type="search"
        class="rounded-md border border-line px-2 py-1 text-xs"
        aria-label="搜索相册"
        placeholder="搜索相册和文件夹"
      />
      <template v-if="!currentFolder || editable(currentFolder)">
        <Button
          size="sm"
          @click="
            folderMode = true;
            creating = true;
          "
          >新建文件夹</Button
        >
        <Button
          size="sm"
          variant="primary"
          @click="
            folderMode = false;
            creating = true;
          "
          ><Plus />新建相册</Button
        >
      </template>
    </PageHeader>

    <div class="min-h-0 flex-1 overflow-auto p-4">
      <div v-if="currentFolder" class="mb-3 flex items-center gap-2 text-xs">
        <Button
          size="sm"
          @click="
            current = currentFolder.parent;
            query = '';
          "
          >返回上级</Button
        >
        <button
          @click="
            current = null;
            query = '';
          "
        >
          全部相册
        </button>
        / {{ folderPath(currentFolder) }}
      </div>
      <p v-if="folders.isError.value || albums.isError.value" role="alert">
        未能读取相册 <Button @click="refresh">重试</Button>
      </p>
      <EmptyState
        v-else-if="
          !items.length && !albums.isPending.value && !folders.isPending.value
        "
        :icon="Images"
        :title="query ? '没有匹配的相册' : '还没有相册'"
        description="创建相册后，可以把照片整理进去。"
      />
      <ul
        v-else
        class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-4"
      >
        <ContextMenu
          v-for="album in items"
          :key="album.id"
          :items="menuFor(album)"
          @select="onMenu(album, $event)"
        >
          <li
            class="group overflow-hidden rounded-lg border border-line bg-surface transition-colors hover:border-line-strong"
          >
            <button
              type="button"
              class="block w-full text-left"
              @click="
                album.kind === 'folder'
                  ? ((current = album.id), (query = ''))
                  : router.push({ path: '/photos', query: { album: album.id } })
              "
            >
              <div class="aspect-4/3 w-full overflow-hidden bg-surface-2">
                <div
                  v-if="album.kind === 'folder'"
                  class="flex size-full items-center justify-center text-accent"
                >
                  <Folder class="size-12" />
                </div>
                <PhotoThumb
                  v-else-if="album.cover"
                  :src="assetPreviewUrl(album.cover, 320)"
                  :cache-key="`asset:${album.cover}:320`"
                  :alt="album.title"
                  kind="photo"
                />
                <div
                  v-else
                  class="flex size-full items-center justify-center text-fg-subtle"
                >
                  <Images class="size-8 stroke-[1.4]" />
                </div>
              </div>
              <div class="px-3 pt-2">
                <p class="truncate text-[13px] font-medium">
                  {{ album.title }}
                </p>
                <p class="text-xs text-fg-muted tabular">
                  {{
                    album.kind === "album"
                      ? album.asset_count
                      : entries.filter((e) => e.parent === album.id).length
                  }}
                  项 {{ editable(album) ? "" : "· 设备只读" }}
                  <span v-if="album.video_count"
                    >· {{ album.video_count }} 个视频</span
                  >
                  <span v-if="album.byte_count"
                    >· {{ formatSize(album.byte_count) }}</span
                  >
                </p>
              </div>
            </button>
            <div class="flex justify-end px-2 pb-2">
              <Menu
                v-if="menuFor(album).length"
                :items="menuFor(album)"
                @select="onMenu(album, $event)"
              >
                <template #trigger>
                  <Button size="sm" variant="ghost" icon aria-label="相册操作">
                    <MoreHorizontal />
                  </Button>
                </template>
              </Menu>
            </div></li
        ></ContextMenu>
      </ul>
    </div>

    <Dialog
      :open="!!moving"
      title="移动到"
      @update:open="!$event && (moving = null)"
    >
      <select
        class="my-3 w-full rounded-md border border-line bg-surface p-2"
        v-model="destination"
        aria-label="目标文件夹"
      >
        <option value="">全部相册</option>
        <option
          v-for="folder in folderList.filter(
            (f) => editable(f) && f.id !== moving?.id,
          )"
          :key="folder.id"
          :value="folder.id"
        >
          {{ folderPath(folder) }}
        </option>
      </select>
      <Button variant="primary" :loading="busy" @click="move">移动</Button>
    </Dialog>
    <PromptDialog
      :open="creating"
      :title="folderMode ? '新建文件夹' : '新建相册'"
      label="名称"
      placeholder="例如：旅行"
      confirm-label="创建"
      :busy="busy"
      @update:open="creating = $event"
      @submit="create"
    />

    <PromptDialog
      :open="!!renaming"
      title="重命名"
      label="名称"
      :initial="renaming?.title ?? ''"
      confirm-label="保存"
      :busy="busy"
      @update:open="!$event && (renaming = null)"
      @submit="rename"
    />

    <ConfirmDialog
      :open="!!removing"
      :title="removing?.kind === 'folder' ? '删除文件夹' : '删除相册'"
      :description="`删除「${removing?.title ?? ''}」后，照片仍保留在时间轴中。`"
      confirm-label="删除"
      danger
      :busy="busy"
      @update:open="!$event && (removing = null)"
      @confirm="remove"
    />
  </div>
</template>
