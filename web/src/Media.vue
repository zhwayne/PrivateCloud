<script setup lang="ts">
import { nextTick, ref, onUnmounted, onMounted } from "vue";
import { ImageOff } from "@lucide/vue";
import { base } from "./api";
const props = defineProps<{ path: string; large?: boolean }>();
const box = ref<HTMLElement>();
const zoomed = ref(false);
let drag: { x: number; y: number } | undefined;
function startDrag(event: PointerEvent) {
  if (!zoomed.value) return;
  const image = event.currentTarget as HTMLElement;
  image.setPointerCapture(event.pointerId);
  drag = {
    x: event.clientX + box.value!.scrollLeft,
    y: event.clientY + box.value!.scrollTop,
  };
}
function pan(event: PointerEvent) {
  if (!drag || !zoomed.value) return;
  box.value!.scrollTo(drag.x - event.clientX, drag.y - event.clientY);
}
async function zoom(event: MouseEvent) {
  if (!props.large) return;
  const el = box.value!;
  const rect = el.getBoundingClientRect();
  zoomed.value = !zoomed.value;
  await nextTick();
  el.scrollTo(
    zoomed.value ? (event.clientX - rect.left) * 2 - el.clientWidth / 2 : 0,
    zoomed.value ? (event.clientY - rect.top) * 2 - el.clientHeight / 2 : 0,
  );
}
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
  <div ref="box" class="media" :class="{ large, zoomed }">
    <img
      v-if="state === 'image'"
      :src="url"
      alt="照片"
      :draggable="false"
      @dblclick="zoom"
      @pointerdown="startDrag"
      @pointermove="pan"
      @lostpointercapture="drag = undefined"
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
.large img {
  cursor: zoom-in;
}
.large.zoomed {
  height: 55vh;
  display: block;
  overflow: auto;
}
.large.zoomed img {
  cursor: grab;
  touch-action: none;
  max-height: none;
  max-width: none;
  height: 200%;
  width: 200%;
}
.large.zoomed img:active {
  cursor: grabbing;
}
</style>
