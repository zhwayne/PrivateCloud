<script setup lang="ts">
import { ProgressIndicator, ProgressRoot } from "reka-ui";
import { cn } from "@/lib/cn";

withDefaults(
  defineProps<{
    value: number;
    max?: number;
    tone?: "accent" | "danger" | "warning" | "success";
    size?: "sm" | "md";
    label?: string;
  }>(),
  { max: 100, tone: "accent", size: "sm", label: undefined },
);

const toneClass = {
  accent: "bg-accent",
  danger: "bg-danger",
  warning: "bg-warning",
  success: "bg-success",
};
</script>

<template>
  <ProgressRoot
    :model-value="value"
    :max="max"
    :aria-label="label"
    :class="
      cn(
        'relative w-full overflow-hidden rounded-full bg-surface-3',
        size === 'sm' ? 'h-1' : 'h-1.5',
      )
    "
  >
    <ProgressIndicator
      class="h-full rounded-full transition-transform duration-200 ease-out"
      :class="toneClass[tone]"
      :style="{
        transform: `translateX(-${100 - Math.min(100, (value / max) * 100)}%)`,
      }"
    />
  </ProgressRoot>
</template>
