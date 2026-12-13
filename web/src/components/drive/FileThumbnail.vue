<script setup lang="ts">
import { onUnmounted, ref, watch } from "vue";
import { cachedPreview, loadPreview } from "@/composables/usePreview";
import FileIcon from "./FileIcon.vue";

const props = defineProps<{
  /** 预览地址；为空表示不支持预览，直接回退到图标。 */
  src?: string | null;
  cacheKey: string;
  name: string;
  kind: "file" | "folder";
  alt?: string;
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
    if (url.value || !props.src) return;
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
  <img
    v-if="url"
    :src="url"
    :alt="alt ?? name"
    decoding="async"
    class="size-full object-cover"
  />
  <div
    v-else-if="failed || !src"
    class="flex size-full items-center justify-center"
  >
    <FileIcon :name="name" :kind="kind" :size="22" />
  </div>
  <div v-else class="size-full animate-pulse bg-surface-3" aria-hidden="true" />
</template>
