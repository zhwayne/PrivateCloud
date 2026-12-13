<script setup lang="ts">
/**
 * 文件预览。
 * 图片与视频走服务端预览（异步生成、按版本校验），音频、PDF 与文本直接读原件。
 * 不支持的格式给出明确说明和下载入口，而不是空白。
 */
import { computed, defineAsyncComponent, ref, watch } from "vue";
import { ChevronLeft, ChevronRight, Download, FileQuestion } from "@lucide/vue";
import type { Node } from "@/api/types";
import { contentUrl, previewUrl } from "@/api/drive";
import { formatDateTime, formatSize } from "@/api/client";
import { readyVideo, loadPreview } from "@/composables/usePreview";
import { useShortcuts } from "@/composables/useShortcuts";
import Dialog from "@/components/ui/Dialog.vue";
import Button from "@/components/ui/Button.vue";
import Spinner from "@/components/ui/Spinner.vue";
import EmptyState from "@/components/ui/EmptyState.vue";
// PDF 与视频播放器体积较大，按需加载，首屏只下载界面本身。
const PdfViewer = defineAsyncComponent(() => import("./PdfViewer.vue"));
const VideoPlayer = defineAsyncComponent(() => import("./VideoPlayer.vue"));

const props = defineProps<{
  open: boolean;
  node: Node | null;
  /** 同目录下的可切换文件，用于左右切换。 */
  siblings?: Node[];
}>();

const emit = defineEmits<{
  "update:open": [value: boolean];
  navigate: [node: Node];
}>();

const IMAGE = ["jpg", "jpeg", "png", "gif", "webp", "bmp", "avif", "svg"];
const VIDEO = ["mp4", "mov", "m4v", "webm", "mkv", "avi"];
const AUDIO = ["mp3", "wav", "flac", "aac", "m4a", "ogg", "opus"];
const TEXT = [
  "txt",
  "md",
  "csv",
  "json",
  "log",
  "yml",
  "yaml",
  "xml",
  "ini",
  "conf",
  "ts",
  "tsx",
  "js",
  "jsx",
  "go",
  "py",
  "rb",
  "java",
  "c",
  "h",
  "cpp",
  "rs",
  "sh",
  "css",
  "scss",
  "html",
  "sql",
];

const TEXT_LIMIT = 256 * 1024;

const kind = computed(() => {
  const name = props.node?.name ?? "";
  const dot = name.lastIndexOf(".");
  const ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
  if (IMAGE.includes(ext)) return "image";
  if (VIDEO.includes(ext)) return "video";
  if (AUDIO.includes(ext)) return "audio";
  if (ext === "pdf") return "pdf";
  if (TEXT.includes(ext)) return "text";
  return "none";
});

const loading = ref(false);
const failed = ref("");
const imageUrl = ref("");
const videoUrl = ref("");
const text = ref("");

let token = 0;

watch(
  () => [props.open, props.node?.id] as const,
  async ([open, id]) => {
    const current = ++token;
    imageUrl.value = "";
    videoUrl.value = "";
    text.value = "";
    failed.value = "";
    if (!open || !id || !props.node) return;
    loading.value = true;
    try {
      if (kind.value === "image") {
        const url = await loadPreview(`node:${id}:640`, previewUrl(id, 640));
        if (current === token)
          url ? (imageUrl.value = url) : (failed.value = "暂时无法生成预览");
      } else if (kind.value === "video") {
        const url = await readyVideo(previewUrl(id), () => current === token);
        if (current === token)
          url ? (videoUrl.value = url) : (failed.value = "暂时无法生成预览");
      } else if (kind.value === "text") {
        if (props.node.size === 0) return;
        const res = await fetch(contentUrl(id), {
          headers: { Range: `bytes=0-${TEXT_LIMIT - 1}` },
        });
        if (!res.ok) throw new Error("读取失败");
        const body = await res.text();
        if (current === token) text.value = body;
      }
    } catch {
      if (current === token) failed.value = "读取失败，可以下载原件查看";
    } finally {
      if (current === token) loading.value = false;
    }
  },
  { immediate: true },
);

const position = computed(() =>
  props.node
    ? (props.siblings ?? []).findIndex((item) => item.id === props.node?.id)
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

useShortcuts(() => [
  {
    key: "arrowleft",
    handler: () => previous.value && emit("navigate", previous.value),
  },
  {
    key: "arrowright",
    handler: () => next.value && emit("navigate", next.value),
  },
]);
</script>

<template>
  <Dialog
    :open="open"
    :title="node?.name ?? '预览'"
    :description="
      node
        ? `${formatSize(node.size)} · ${formatDateTime(node.created_at)}`
        : undefined
    "
    size="xl"
    @update:open="emit('update:open', $event)"
  >
    <div class="flex min-h-60 items-center justify-center">
      <Spinner v-if="loading" size="lg" />

      <p
        v-else-if="failed"
        class="py-10 text-center text-xs text-danger"
        role="alert"
      >
        {{ failed }}
      </p>

      <img
        v-else-if="kind === 'image' && imageUrl"
        :src="imageUrl"
        :alt="node?.name"
        class="max-h-[60vh] w-auto rounded-sm object-contain"
      />

      <VideoPlayer v-else-if="kind === 'video' && videoUrl" :src="videoUrl" />

      <audio
        v-else-if="kind === 'audio'"
        :src="contentUrl(node!.id)"
        controls
        class="w-full"
      />

      <PdfViewer v-else-if="kind === 'pdf'" :src="contentUrl(node!.id)" />

      <pre
        v-else-if="kind === 'text'"
        class="max-h-[60vh] w-full overflow-auto rounded-md border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap"
        >{{ text }}</pre>

      <EmptyState
        v-else
        :icon="FileQuestion"
        title="无法预览这种格式"
        description="可以下载原件，用本地应用打开。"
      />
    </div>

    <template #footer>
      <Button
        v-if="previous"
        size="sm"
        aria-label="上一个"
        @click="emit('navigate', previous)"
      >
        <ChevronLeft />上一个
      </Button>
      <Button
        v-if="next"
        size="sm"
        aria-label="下一个"
        @click="emit('navigate', next)"
      >
        下一个<ChevronRight />
      </Button>
      <span class="flex-1" />
      <a
        v-if="node"
        :href="contentUrl(node.id)"
        download
        class="inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 text-[13px] font-medium text-fg transition-colors hover:bg-surface-2"
      >
        <Download class="size-4" />下载原件
      </a>
    </template>
  </Dialog>
</template>
