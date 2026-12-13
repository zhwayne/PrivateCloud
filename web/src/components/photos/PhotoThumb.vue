<script setup lang="ts">
/** 时间轴缩略图。服务端预览是异步生成的，这里统一处理 202 轮询与缓存。 */
import { onUnmounted, ref, watch } from "vue";
import { Heart, Play } from "@lucide/vue";
import { cachedPreview, loadPreview } from "@/composables/usePreview";

const props = defineProps<{
  src: string;
  cacheKey: string;
  alt: string;
  kind: string;
  favorite?: boolean;
  selected?: boolean;
}>();

const url = ref<string | null>(cachedPreview(props.cacheKey) ?? null);
const failed = ref(false);
let controller: AbortController | undefined;

watch(
  () => props.cacheKey,
  async (key) => {
    controller?.abort();
    url.value = cachedPreview(key) ?? null;
    failed.value = false;
    if (url.value) return;
    controller = new AbortController();
    const result = await loadPreview(key, props.src, controller.signal);
    if (result) url.value = result;
    else failed.value = true;
  },
  { immediate: true },
);

onUnmounted(() => controller?.abort());
</script>

<template>
  <div
    class="relative size-full overflow-hidden bg-surface-3"
    :class="selected && 'ring-2 ring-accent ring-inset'"
  >
    <img
      v-if="url"
      :src="url"
      :alt="alt"
      decoding="async"
      class="size-full object-cover"
    />
    <div v-else-if="failed" class="size-full bg-surface-3" aria-hidden="true" />
    <div
      v-else
      class="size-full animate-pulse bg-surface-3"
      aria-hidden="true"
    />
    <span
      v-if="kind === 'video' || kind === 'live'"
      class="absolute right-1 bottom-1 flex size-5 items-center justify-center rounded-full bg-overlay/60 text-white"
    >
      <Play class="size-3 fill-current" />
    </span>
    <span
      v-if="favorite"
      class="absolute bottom-1 left-1 text-white drop-shadow"
    >
      <Heart class="size-3.5 fill-current" />
    </span>
  </div>
</template>
