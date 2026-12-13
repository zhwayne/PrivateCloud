<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import { useRouter } from "vue-router";
import { useQuery } from "@tanstack/vue-query";
import { File, Film, Folder, Images, Search } from "@lucide/vue";
import { listNodes } from "@/api/drive";
import { listAssets } from "@/api/photos";
import { formatSize } from "@/api/client";
import Dialog from "@/components/ui/Dialog.vue";
import Input from "@/components/ui/Input.vue";
import Spinner from "@/components/ui/Spinner.vue";
import { cn } from "@/lib/cn";

const open = defineModel<boolean>("open", { required: true });
const router = useRouter();
const term = ref("");
const debounced = ref("");
const activeIndex = ref(0);
const input = ref<HTMLInputElement>();

let timer: ReturnType<typeof setTimeout> | undefined;
watch(term, (value) => {
  clearTimeout(timer);
  timer = setTimeout(() => (debounced.value = value.trim()), 220);
});
watch(open, async (value) => {
  if (value) {
    term.value = "";
    debounced.value = "";
    activeIndex.value = 0;
    await nextTick();
    input.value?.focus();
  }
});

const enabled = computed(() => open.value && debounced.value.length > 0);

const files = useQuery({
  queryKey: computed(() => ["search", "files", debounced.value]),
  enabled,
  queryFn: () => listNodes({ query: debounced.value, limit: 8 }),
});

const photos = useQuery({
  queryKey: computed(() => ["search", "photos", debounced.value]),
  enabled,
  queryFn: () => listAssets({ q: debounced.value }, { limit: 8 }),
});

type Hit = {
  key: string;
  title: string;
  meta: string;
  icon: unknown;
  go: () => void;
};

const hits = computed<Hit[]>(() => [
  ...(files.data.value?.items ?? []).map((node) => ({
    key: "f" + node.id,
    title: node.name,
    meta: node.kind === "folder" ? "文件夹" : formatSize(node.size),
    icon: node.kind === "folder" ? Folder : File,
    go: () =>
      router.push(
        node.kind === "folder"
          ? `/files/${node.id}`
          : `/files/${node.parent_id}?focus=${node.id}`,
      ),
  })),
  ...(photos.data.value?.items ?? []).map((asset) => ({
    key: "p" + asset.id,
    title: asset.caption || asset.id.slice(0, 8),
    meta: asset.kind === "video" ? "视频" : "照片",
    icon: asset.kind === "video" ? Film : Images,
    go: () => router.push(`/photos?open=${asset.id}`),
  })),
]);

const loading = computed(
  () => files.isFetching.value || photos.isFetching.value,
);
const empty = computed(
  () => enabled.value && !loading.value && hits.value.length === 0,
);

watch(hits, () => (activeIndex.value = 0));

function choose(hit: Hit) {
  open.value = false;
  hit.go();
}

function onKey(event: KeyboardEvent) {
  if (!hits.value.length) return;
  if (event.key === "ArrowDown") {
    activeIndex.value = (activeIndex.value + 1) % hits.value.length;
    event.preventDefault();
  } else if (event.key === "ArrowUp") {
    activeIndex.value =
      (activeIndex.value - 1 + hits.value.length) % hits.value.length;
    event.preventDefault();
  } else if (event.key === "Enter") {
    choose(hits.value[activeIndex.value]);
    event.preventDefault();
  }
}
</script>

<template>
  <Dialog
    v-model:open="open"
    title="搜索"
    description="在全部文件和照片中查找"
    size="lg"
  >
    <div @keydown="onKey">
      <Input
        ref="input"
        v-model="term"
        type="search"
        placeholder="输入文件名或说明"
        clearable
        aria-label="全局搜索"
      >
        <template #prefix><Search /></template>
        <template #suffix>
          <Spinner v-if="loading" size="sm" />
        </template>
      </Input>

      <p v-if="!debounced" class="py-8 text-center text-xs text-fg-subtle">
        支持按文件名搜索文件，按文件名或说明搜索照片。
      </p>
      <p v-else-if="empty" class="py-8 text-center text-xs text-fg-subtle">
        没有找到与「{{ debounced }}」匹配的内容
      </p>
      <ul v-else class="mt-2 max-h-80 overflow-auto">
        <li v-for="(hit, index) in hits" :key="hit.key">
          <button
            type="button"
            :class="
              cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left transition-colors',
                index === activeIndex ? 'bg-surface-2' : 'hover:bg-surface-2',
              )
            "
            @mouseenter="activeIndex = index"
            @click="choose(hit)"
          >
            <component :is="hit.icon" class="size-4 shrink-0 text-fg-subtle" />
            <span class="min-w-0 flex-1 truncate text-[13px] text-fg">{{
              hit.title
            }}</span>
            <span class="shrink-0 text-xs text-fg-subtle tabular">{{
              hit.meta
            }}</span>
          </button>
        </li>
      </ul>
    </div>
  </Dialog>
</template>
