<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { Folder } from "@lucide/vue";
import { getNode, listNodes } from "@/api/drive";
import Dialog from "@/components/ui/Dialog.vue";
import Button from "@/components/ui/Button.vue";
import Spinner from "@/components/ui/Spinner.vue";
import FolderTreeNode from "./FolderTreeNode.vue";

const props = defineProps<{
  open: boolean;
  title: string;
  confirmLabel: string;
  /** 目标目录不能是被移动的目录本身或它的子目录。 */
  exclude?: string[];
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [parentId: string];
}>();

const selected = ref("");

const root = useQuery({
  queryKey: computed(() => ["picker", "root"]),
  enabled: computed(() => props.open),
  queryFn: async () => {
    const page = await listNodes({ limit: 1 });
    return { id: page.root_id, name: "全部文件", kind: "folder" as const };
  },
});

const topLevel = useQuery({
  queryKey: computed(() => ["picker", root.data.value?.id ?? ""]),
  enabled: computed(() => props.open && !!root.data.value),
  queryFn: async () =>
    (await listNodes({ parent: root.data.value!.id, limit: 200 })).items.filter(
      (n) => n.kind === "folder",
    ),
});

watch(
  () => props.open,
  (open) => {
    if (open && root.data.value) selected.value = root.data.value.id;
  },
);

watch(root.data, (value) => {
  if (value && props.open) selected.value = value.id;
});

const selectedName = useQuery({
  queryKey: computed(() => ["node", selected.value]),
  enabled: computed(
    () =>
      props.open && !!selected.value && selected.value !== root.data.value?.id,
  ),
  queryFn: () => getNode(selected.value),
});

const label = computed(() =>
  selected.value === root.data.value?.id
    ? "全部文件"
    : (selectedName.data.value?.name ?? "所选文件夹"),
);
</script>

<template>
  <Dialog
    :open="open"
    :title="title"
    description="选择目标文件夹"
    @update:open="emit('update:open', $event)"
  >
    <div
      v-if="root.isPending.value"
      class="flex items-center justify-center py-8"
    >
      <Spinner />
    </div>
    <div v-else class="max-h-80 min-h-40 overflow-auto">
      <div
        class="flex h-7 items-center gap-1 rounded-sm pr-2 transition-colors hover:bg-surface-2"
        :class="
          selected === root.data.value?.id && 'bg-accent-soft text-accent'
        "
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-[13px]"
          @click="selected = root.data.value?.id ?? ''"
        >
          <Folder class="size-4 shrink-0 text-folder" />
          <span class="truncate">全部文件</span>
        </button>
      </div>
      <p
        v-if="topLevel.isPending.value"
        class="px-2 py-1.5 text-xs text-fg-subtle"
      >
        读取中…
      </p>
      <FolderTreeNode
        v-for="child in topLevel.data.value ?? []"
        :key="child.id"
        :node="child"
        :level="0"
        :selected="selected"
        :exclude="exclude"
        @select="selected = $event"
      />
      <p
        v-if="!topLevel.isPending.value && !topLevel.data.value?.length"
        class="px-2 py-1.5 text-xs text-fg-subtle"
      >
        还没有文件夹
      </p>
    </div>
    <template #footer>
      <Button @click="emit('update:open', false)">取消</Button>
      <Button
        variant="primary"
        :disabled="!selected"
        @click="emit('confirm', selected)"
      >
        {{ confirmLabel }}到「{{ label }}」
      </Button>
    </template>
  </Dialog>
</template>
