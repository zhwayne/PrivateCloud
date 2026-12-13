<script setup lang="ts">
import type { Component } from "vue";

withDefaults(
  defineProps<{
    icon?: Component;
    title: string;
    description?: string;
    /** 紧凑模式用于列表内嵌的空态，不占满可视区。 */
    compact?: boolean;
  }>(),
  { icon: undefined, description: undefined, compact: false },
);
</script>

<template>
  <div
    class="flex flex-col items-center justify-center gap-2 text-center"
    :class="compact ? 'py-8' : 'min-h-[42vh] py-12'"
  >
    <component
      :is="icon"
      v-if="icon"
      class="size-9 stroke-[1.4] text-fg-subtle"
    />
    <p class="text-[14px] font-medium text-fg">{{ title }}</p>
    <p
      v-if="description"
      class="max-w-sm text-xs leading-relaxed text-fg-muted"
    >
      {{ description }}
    </p>
    <div v-if="$slots.default" class="mt-2 flex items-center gap-2">
      <slot />
    </div>
  </div>
</template>
