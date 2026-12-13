<script setup lang="ts">
/**
 * 视频播放器。
 * 使用 Video.js 8：成熟、Apache-2.0、维护活跃，提供统一的键盘控制、倍速与全屏体验。
 * 10.x 的 video.js 包只是指向 @videojs/html 的占位包，这里固定使用 8.x 的稳定接口。
 */
import { onMounted, onBeforeUnmount, ref, watch } from "vue";
import videojs from "video.js";
import type Player from "video.js/dist/types/player";
import "video.js/dist/video-js.css";

const props = withDefaults(defineProps<{ src: string; mime?: string }>(), {
  mime: "video/mp4",
});

const emit = defineEmits<{ failed: [] }>();
const host = ref<HTMLDivElement>();
let player: Player | undefined;

function destroy() {
  player?.dispose();
  player = undefined;
}

function mount() {
  const element = host.value;
  if (!element) return;
  destroy();
  const video = document.createElement("video");
  video.className = "video-js vjs-big-play-centered";
  video.addEventListener("error", () => emit("failed"), { once: true });
  video.setAttribute("playsinline", "");
  element.replaceChildren(video);
  player = videojs(video, {
    controls: true,
    preload: "auto",
    fluid: true,
    playbackRates: [0.5, 1, 1.25, 1.5, 2],
    sources: [{ src: props.src, type: props.mime }],
  });
}

onMounted(mount);
watch(() => [props.src, props.mime], mount);
onBeforeUnmount(destroy);
</script>

<template>
  <div ref="host" class="w-full overflow-hidden rounded-md bg-black" />
</template>
