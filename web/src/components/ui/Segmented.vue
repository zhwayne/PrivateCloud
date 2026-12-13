<script setup lang="ts">
import { ToggleGroupItem, ToggleGroupRoot } from "reka-ui";
import type { Component } from "vue";

export type SegmentOption = {
  value: string;
  label?: string;
  icon?: Component;
  title?: string;
};

defineProps<{ options: SegmentOption[]; ariaLabel?: string }>();
const model = defineModel<string>({ required: true });
</script>

<template>
  <ToggleGroupRoot
    v-model="model"
    type="single"
    :aria-label="ariaLabel"
    class="inline-flex h-8 items-center gap-0.5 rounded-md border border-line bg-surface-2 p-0.5"
  >
    <ToggleGroupItem
      v-for="option in options"
      :key="option.value"
      :value="option.value"
      :title="option.title ?? option.label"
      :aria-label="option.label ?? option.title"
      class="flex h-7 items-center gap-1.5 rounded-sm px-2 text-[13px] text-fg-muted transition-colors outline-none hover:text-fg data-[state=on]:bg-surface data-[state=on]:text-fg data-[state=on]:shadow-sm [&>svg]:size-4"
    >
      <component :is="option.icon" v-if="option.icon" />
      <span v-if="option.label">{{ option.label }}</span>
    </ToggleGroupItem>
  </ToggleGroupRoot>
</template>
