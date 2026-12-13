<script setup lang="ts">
/**
 * PDF 预览。
 * 使用 Mozilla PDF.js 渲染到画布：不依赖浏览器内置阅读器，各端表现一致，
 * 也避免把用户文件交给第三方插件。页数上限用于防止超大文档一次渲染耗尽内存。
 */
import { onBeforeUnmount, ref, watch } from "vue";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.mjs?url";
import Spinner from "@/components/ui/Spinner.vue";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

const MAX_PAGES = 40;

const props = defineProps<{ src: string }>();

const host = ref<HTMLDivElement>();
const loading = ref(true);
const error = ref("");
const truncated = ref(false);

let token = 0;
let task: pdfjs.PDFDocumentLoadingTask | undefined;

async function render() {
  const current = ++token;
  loading.value = true;
  error.value = "";
  truncated.value = false;
  try {
    await task?.destroy();
    task = pdfjs.getDocument({ url: props.src, withCredentials: true });
    const document_ = await task.promise;
    if (current !== token) return;
    host.value?.replaceChildren();
    const pages = Math.min(document_.numPages, MAX_PAGES);
    truncated.value = document_.numPages > MAX_PAGES;
    for (let index = 1; index <= pages; index++) {
      if (current !== token) return;
      const page = await document_.getPage(index);
      const viewport = page.getViewport({ scale: 1.4 });
      const canvas = window.document.createElement("canvas");
      canvas.width = viewport.width;
      canvas.height = viewport.height;
      canvas.className =
        "mx-auto mb-3 h-auto w-full max-w-3xl rounded-sm shadow-sm";
      host.value?.appendChild(canvas);
      await page.render({ canvas, viewport }).promise;
    }
  } catch {
    if (current === token) error.value = "无法显示这个 PDF，可以下载原件查看";
  } finally {
    if (current === token) loading.value = false;
  }
}

watch(() => props.src, render, { immediate: true });

onBeforeUnmount(() => {
  token++;
  void task?.destroy();
});
</script>

<template>
  <div class="relative">
    <div v-if="loading" class="flex h-40 items-center justify-center">
      <Spinner size="lg" />
    </div>
    <p v-if="error" class="py-8 text-center text-xs text-danger" role="alert">
      {{ error }}
    </p>
    <div ref="host" class="max-h-[60vh] overflow-auto" />
    <p v-if="truncated" class="pt-1 text-center text-xs text-fg-subtle">
      仅预览前 {{ MAX_PAGES }} 页，下载原件可查看完整内容
    </p>
  </div>
</template>
