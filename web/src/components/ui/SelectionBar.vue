<script setup lang="ts">
/**
 * 批量操作条。
 * 只在有选中项时出现，浮在内容上方，不挤压列表布局。
 */
import { X } from "@lucide/vue";
import Button from "./Button.vue";

defineProps<{ count: number; busy?: boolean }>();
const emit = defineEmits<{ clear: [] }>();
</script>

<template>
  <div
    v-if="count"
    class="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center px-4"
  >
    <div
      class="pointer-events-auto flex max-w-full items-center gap-1.5 overflow-x-auto rounded-lg border border-line bg-surface px-2.5 py-1.5 shadow-lg animate-pop-in"
      role="toolbar"
      aria-label="批量操作"
    >
      <span class="shrink-0 px-1 text-[13px] font-medium tabular"
        >已选 {{ count }} 项</span
      >
      <span class="h-4 w-px shrink-0 bg-line" />
      <slot />
      <span class="h-4 w-px shrink-0 bg-line" />
      <Button
        variant="ghost"
        size="sm"
        icon
        aria-label="取消选择"
        :disabled="busy"
        @click="emit('clear')"
      >
        <X />
      </Button>
    </div>
  </div>
</template>
