<script setup lang="ts">
import { computed, ref } from "vue";
import { useQuery } from "@tanstack/vue-query";
import { ChevronRight, Folder } from "@lucide/vue";
import { listNodes } from "@/api/drive";
import type { Node } from "@/api/types";
import { cn } from "@/lib/cn";

const props = defineProps<{
  node: Node;
  level: number;
  selected: string;
  /** 需要排除的节点及其子树，例如正在被移动的目录。 */
  exclude?: string[];
}>();
const emit = defineEmits<{ select: [id: string] }>();

const expanded = ref(false);
const excluded = computed(() => (props.exclude ?? []).includes(props.node.id));

const children = useQuery({
  queryKey: computed(() => ["picker", props.node.id]),
  enabled: expanded,
  queryFn: async () =>
    (await listNodes({ parent: props.node.id, limit: 200 })).items.filter(
      (n) => n.kind === "folder",
    ),
});
</script>

<template>
  <div v-if="!excluded">
    <div
      class="flex h-7 items-center gap-1 rounded-sm pr-2 transition-colors hover:bg-surface-2"
      :class="selected === node.id && 'bg-accent-soft text-accent'"
      :style="{ paddingLeft: level * 14 + 4 + 'px' }"
    >
      <button
        type="button"
        class="flex size-5 shrink-0 items-center justify-center rounded-sm text-fg-subtle hover:text-fg"
        :aria-label="expanded ? '收起' : '展开'"
        @click="expanded = !expanded"
      >
        <ChevronRight
          class="size-3.5 transition-transform"
          :class="expanded && 'rotate-90'"
        />
      </button>
      <button
        type="button"
        class="flex min-w-0 flex-1 items-center gap-1.5 text-left text-[13px]"
        @click="emit('select', node.id)"
      >
        <Folder class="size-4 shrink-0 text-folder" />
        <span class="truncate">{{ node.name }}</span>
      </button>
    </div>
    <div v-if="expanded">
      <p
        v-if="children.isPending.value"
        class="py-1 text-xs text-fg-subtle"
        :style="{ paddingLeft: (level + 1) * 14 + 26 + 'px' }"
      >
        读取中…
      </p>
      <p
        v-else-if="!children.data.value?.length"
        class="py-1 text-xs text-fg-subtle"
        :style="{ paddingLeft: (level + 1) * 14 + 26 + 'px' }"
      >
        没有子文件夹
      </p>
      <FolderTreeNode
        v-for="child in children.data.value ?? []"
        :key="child.id"
        :node="child"
        :level="level + 1"
        :selected="selected"
        :exclude="exclude"
        @select="emit('select', $event)"
      />
    </div>
  </div>
</template>
