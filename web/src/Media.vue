<script setup lang="ts">
import { ref, onUnmounted, onMounted } from "vue";
import { ImageOff } from "@lucide/vue";
import { base } from "./api";
const props = defineProps<{ path: string; large?: boolean }>();
const box = ref<HTMLElement>();
const state = ref("waiting");
const controller = new AbortController();
const url = base + props.path + "/preview";
let observer: IntersectionObserver;
async function load() {
  try {
    // 只在可见时申请派生资源。探测只读响应头，视频交给浏览器按范围加载。
    for (let i = 0; i < 90; i++) {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: { Range: "bytes=0-0" },
      });
      await response.body?.cancel();
      if (response.status === 401) {
        window.dispatchEvent(new Event("session-expired"));
        return;
      }
      if (response.status === 202) {
        await new Promise((r) => setTimeout(r, 1000));
        continue;
      }
      state.value = response.ok
        ? response.headers.get("content-type") === "video/mp4"
          ? "video"
          : "image"
        : "failed";
      return;
    }
    state.value = "failed";
  } catch {
    state.value = "failed";
  }
}
onMounted(() => {
  observer = new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting) {
      observer.disconnect();
      void load();
    }
  });
  observer.observe(box.value!);
});
onUnmounted(() => {
  observer.disconnect();
  controller.abort();
});
</script>
<template>
  <div ref="box" class="media" :class="{ large }">
    <img
      v-if="state === 'image'"
      :src="url"
      alt="照片"
      @error="state = 'failed'"
    />
    <video
      v-else-if="state === 'video'"
      :src="url"
      playsinline
      :controls="large"
      :muted="!large"
      preload="metadata"
      @error="state = 'failed'"
    />
    <span v-else-if="state === 'failed'"><ImageOff />暂无预览</span
    ><span v-else>处理中…</span>
  </div>
</template>
<style scoped>
.media {
  display: grid;
  place-items: center;
  background: #ecf1f0;
  aspect-ratio: 1;
  overflow: hidden;
  border-radius: 12px;
  color: #667b79;
  font-size: 12px;
  width: 100%;
}
.media span {
  display: flex;
  align-items: center;
  gap: 6px;
}
.media img,
.media video {
  height: 100%;
  width: 100%;
  object-fit: cover;
  min-height: 0;
}
.large {
  aspect-ratio: auto;
  min-height: 150px;
  background: #f5f7f7;
}
.large img,
.large video {
  object-fit: contain;
  max-height: 55vh;
}
</style>
