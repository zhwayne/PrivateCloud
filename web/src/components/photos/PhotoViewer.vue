<script setup lang="ts">
/**
 * 照片查看器。
 * 时间轴是虚拟化加声明式选择的，查看器需要在同一套数据上提供左右切换、
 * 收藏、下载和详情，因此这里用统一的对话框实现，而不是引入独立的灯箱库：
 * 独立灯箱的画廊模型与「选中集合不依赖已加载资源」的前提冲突。
 * 视频播放仍复用 Video.js。
 */
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import {
  ChevronLeft,
  ChevronRight,
  Download,
  Heart,
  Info,
  X,
} from "@lucide/vue";
import type { Asset } from "@/api/types";
import {
  assetPreviewUrl,
  getAsset,
  patchAsset,
  photoActions,
  resourceContentUrl,
} from "@/api/photos";
import { describe, formatDateTime, formatSize } from "@/api/client";
import { readyVideo, loadPreview } from "@/composables/usePreview";
import { useShortcuts } from "@/composables/useShortcuts";
import { toast } from "@/lib/toast";
import Button from "@/components/ui/Button.vue";
import Spinner from "@/components/ui/Spinner.vue";
const VideoPlayer = defineAsyncComponent(
  () => import("@/components/drive/VideoPlayer.vue"),
);

const props = defineProps<{
  open: boolean;
  asset: Asset | null;
  /** 当前已加载的时间轴窗口，用于左右切换。 */
  siblings?: Asset[];
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  navigate: [asset: Asset];
  changed: [];
  organize: [action: "trash" | "archive" | "hide" | "add"];
}>();

const showInfo = ref(false);
const playingLive = ref(false);
async function playLive() {
  if (playingLive.value) {
    playingLive.value = false;
    return;
  }
  if (!motion.value) return;
  const current = token;
  loading.value = true;
  try {
    const url = await readyVideo(
      "/api/v1/asset-resources/" + motion.value.id + "/preview",
      () => current === token,
    );
    if (current !== token) return;
    if (!url) throw new Error();
    failed.value = "";
    playingLive.value = true;
  } catch {
    if (current === token) {
      failed.value = "暂无预览，可在详情中下载原件";
      showInfo.value = true;
    }
  } finally {
    if (current === token) loading.value = false;
  }
}
const caption = ref("");
const taken = ref("");
async function updateMetadata(action: "caption" | "reset_taken" | "set_taken") {
  const asset = detail.data.value;
  if (!asset) return;
  try {
    if (action === "caption")
      await patchAsset(asset.id, { caption: caption.value }, asset.revision);
    else
      await photoActions({
        action,
        items: [{ id: asset.id, revision: asset.revision }],
        taken:
          action === "set_taken"
            ? new Date(taken.value + "Z").toISOString()
            : undefined,
      });
    await detail.refetch();
    emit("changed");
    toast.success("已更新照片信息");
  } catch (error) {
    toast.error(describe(error));
  }
}
const imageUrl = ref("");
const zoomed = ref(false);
const loading = ref(false);
const failed = ref("");
let token = 0;

const detail = useQuery({
  queryKey: computed(() => [
    "photo",
    props.asset?.id ?? "",
    props.asset?.trashed,
    props.asset?.version,
  ]),
  enabled: computed(() => props.open && !!props.asset && !props.asset.trashed),
  queryFn: () => getAsset(props.asset!.id),
});

watch(
  () => detail.data.value,
  (row) => {
    caption.value = row?.caption ?? "";
    taken.value = row?.taken
      ? new Date(row.taken).toISOString().slice(0, 19)
      : "";
  },
  { flush: "post" },
);
const isVideo = computed(() => props.asset?.kind === "video");
const original = computed(
  () =>
    detail.data.value?.resources.find(
      (resource) => resource.role === "original",
    ) ?? detail.data.value?.resources[0],
);
const motion = computed(() =>
  detail.data.value?.resources.find((resource) =>
    resource.media_type.startsWith("video/"),
  ),
);

watch(
  () => [props.open, props.asset?.id] as const,
  async ([open, id]) => {
    const current = ++token;
    imageUrl.value = "";
    failed.value = "";
    zoomed.value = false;
    playingLive.value = false;
    if (!open || !id) return;
    loading.value = true;
    try {
      const url = await loadPreview(
        `asset:${id}:${props.asset?.version}:640`,
        assetPreviewUrl(id, 640),
      );
      if (current !== token) return;
      if (url) imageUrl.value = url;
      else failed.value = "暂时无法生成预览";
    } finally {
      if (current === token) loading.value = false;
    }
  },
  { immediate: true },
);

const position = computed(() =>
  props.asset
    ? (props.siblings ?? []).findIndex((item) => item.id === props.asset?.id)
    : -1,
);
const previous = computed(() =>
  position.value > 0 ? props.siblings?.[position.value - 1] : null,
);
const next = computed(() =>
  position.value >= 0 &&
  props.siblings &&
  position.value < props.siblings.length - 1
    ? props.siblings[position.value + 1]
    : null,
);

useShortcuts(() =>
  !props.open
    ? []
    : [
        {
          key: "arrowleft",
          handler: () => previous.value && emit("navigate", previous.value),
        },
        {
          key: "arrowright",
          handler: () => next.value && emit("navigate", next.value),
        },
        {
          key: "escape",
          handler: () => emit("update:open", false),
          allowInInput: true,
        },
      ],
);

async function toggleFavorite() {
  const asset = detail.data.value ?? props.asset;
  if (!asset) return;
  try {
    await patchAsset(asset.id, { favorite: !asset.favorite }, asset.revision);
    await detail.refetch();
    emit("changed");
    toast.success(asset.favorite ? "已取消收藏" : "已收藏");
  } catch (error) {
    toast.error(describe(error));
  }
}
</script>

<template>
  <Teleport to="body">
    <div
      v-if="open && asset"
      class="fixed inset-0 z-50 flex flex-col bg-overlay/95 text-white animate-fade-in"
      role="dialog"
      aria-modal="true"
      :aria-label="asset.caption || '照片预览'"
    >
      <header class="flex h-12 shrink-0 items-center gap-2 px-3">
        <p class="min-w-0 flex-1 truncate text-[13px]">
          {{
            detail.data.value?.caption ||
            formatDateTime(detail.data.value?.taken ?? asset.taken)
          }}
        </p>
        <Button
          v-if="!asset.trashed"
          variant="ghost"
          size="sm"
          icon
          class="text-white/80 hover:bg-white/10 hover:text-white"
          :aria-label="
            (detail.data.value?.favorite ?? asset.favorite)
              ? '取消收藏'
              : '收藏'
          "
          @click="toggleFavorite"
        >
          <Heart
            :class="
              (detail.data.value?.favorite ?? asset.favorite) &&
              'fill-current text-danger'
            "
          />
        </Button>
        <Button
          v-if="!asset.trashed"
          variant="ghost"
          size="sm"
          icon
          class="text-white/80 hover:bg-white/10 hover:text-white"
          aria-label="显示详情"
          :active="showInfo"
          @click="showInfo = !showInfo"
        >
          <Info />
        </Button>
        <a
          v-if="original"
          :href="resourceContentUrl(original.id)"
          download
          class="flex size-8 items-center justify-center rounded-md text-white/80 hover:bg-white/10 hover:text-white"
          aria-label="下载原件"
        >
          <Download class="size-4" />
        </a>
        <Button
          variant="ghost"
          size="sm"
          icon
          class="text-white/80 hover:bg-white/10 hover:text-white"
          aria-label="关闭"
          @click="emit('update:open', false)"
        >
          <X />
        </Button>
      </header>

      <div
        class="relative flex min-h-0 flex-1 items-center justify-center overflow-auto px-2"
      >
        <Button
          v-if="previous"
          variant="ghost"
          size="lg"
          icon
          class="absolute left-2 z-10 text-white/80 hover:bg-white/10 hover:text-white"
          aria-label="上一张"
          @click="emit('navigate', previous)"
        >
          <ChevronLeft />
        </Button>

        <Spinner v-if="loading" size="lg" class="text-white/70" />
        <p v-else-if="failed" class="text-xs text-white/70">{{ failed }}</p>
        <VideoPlayer
          @failed="
            failed = '暂无预览，可在详情中下载原件';
            showInfo = true;
          "
          v-else-if="playingLive && motion"
          :src="'/api/v1/asset-resources/' + motion.id + '/preview'"
          class="max-w-4xl"
        />
        <VideoPlayer
          @failed="
            failed = '暂无预览，可在详情中下载原件';
            showInfo = true;
          "
          v-else-if="isVideo"
          :src="assetPreviewUrl(asset.id)"
          class="max-w-4xl"
        />
        <img
          v-else-if="imageUrl"
          :src="imageUrl"
          :alt="asset.caption || '照片'"
          class="max-h-full max-w-full object-contain transition-transform"
          :class="zoomed ? 'scale-150 cursor-zoom-out' : 'cursor-zoom-in'"
          @click="zoomed = !zoomed"
        />

        <Button
          v-if="next"
          variant="ghost"
          size="lg"
          icon
          class="absolute right-2 z-10 text-white/80 hover:bg-white/10 hover:text-white"
          aria-label="下一张"
          @click="emit('navigate', next)"
        >
          <ChevronRight />
        </Button>

        <aside
          v-if="showInfo && detail.data.value"
          class="absolute top-0 right-0 bottom-0 w-72 overflow-auto border-l border-white/10 bg-overlay/80 p-4 text-xs"
        >
          <h2 class="text-[13px] font-medium">详情</h2>
          <dl class="mt-3 space-y-2">
            <div>
              <dt class="text-white/50">拍摄时间</dt>
              <dd class="tabular">
                {{ formatDateTime(detail.data.value.taken) }}
              </dd>
            </div>
            <div>
              <dt class="text-white/50">类型</dt>
              <dd>{{ detail.data.value.kind }}</dd>
            </div>
            <div v-if="original">
              <dt class="text-white/50">原件</dt>
              <dd class="truncate">
                {{ original.name }} · {{ formatSize(original.size) }}
              </dd>
            </div>
            <div v-if="motion">
              <dt class="text-white/50">动态视频</dt>
              <dd>{{ motion.name }} · {{ formatSize(motion.size) }}</dd>
            </div>
            <div v-if="detail.data.value.albums.length">
              <dt class="text-white/50">相册</dt>
              <dd>{{ detail.data.value.albums.length }} 个</dd>
            </div>
          </dl>
          <div class="mt-4 space-y-2">
            <label
              >说明<textarea
                v-model="caption"
                maxlength="2048"
                class="mt-1 w-full rounded border border-white/40 p-2"
              />
            </label>
            <button
              class="rounded bg-white/15 px-2 py-1"
              @click="updateMetadata('caption')"
            >
              保存说明
            </button>
            <label class="block"
              >拍摄时间（UTC）<input
                type="datetime-local"
                step="1"
                v-model="taken"
                class="mt-1 w-full rounded border border-white/40 p-2"
            /></label>
            <button
              :disabled="!taken"
              class="rounded bg-white/15 px-2 py-1"
              @click="updateMetadata('set_taken')"
            >
              调整时间
            </button>
            <button
              v-if="detail.data.value.adjusted_taken"
              class="ml-2 p-1"
              @click="updateMetadata('reset_taken')"
            >
              恢复原时间
            </button>
            <a
              class="block py-1 underline"
              v-for="r in detail.data.value.resources"
              :key="r.id"
              :href="resourceContentUrl(r.id)"
              download
              >下载版本 {{ r.version }} · {{ r.role }} · {{ r.name }}</a
            >
          </div>
        </aside>
      </div>

      <footer
        class="flex min-h-10 flex-wrap shrink-0 items-center justify-center gap-3 text-xs text-white/60"
      >
        <button
          v-if="asset.kind === 'live' && motion"
          class="p-2 text-white"
          @click="playLive"
        >
          {{ playingLive ? "返回照片" : "播放实况" }}
        </button>
        <template v-if="!asset.trashed">
          <button class="p-2 text-white" @click="emit('organize', 'add')">
            加入相册
          </button>
          <button class="p-2 text-white" @click="emit('organize', 'archive')">
            {{ asset.archived ? "取消归档" : "归档" }}
          </button>
          <button class="p-2 text-white" @click="emit('organize', 'hide')">
            {{ asset.hidden ? "取消隐藏" : "隐藏（不加密）" }}
          </button>
          <button class="p-2 text-white" @click="emit('organize', 'trash')">
            移入回收站
          </button>
        </template>
        <span v-if="position >= 0" class="tabular"
          >{{ position + 1 }} / {{ siblings?.length ?? 0 }}</span
        >
      </footer>
    </div>
  </Teleport>
</template>
