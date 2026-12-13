<script setup lang="ts">
import { cn } from "@/lib/cn";

withDefaults(
  defineProps<{
    tone?: "neutral" | "accent" | "danger" | "warning" | "success";
  }>(),
  { tone: "neutral" },
);

const toneClass = {
  neutral: "bg-surface-3 text-fg-muted",
  accent: "bg-accent-soft text-accent",
  danger: "bg-danger-soft text-danger",
  warning: "bg-warning-soft text-warning",
  success: "bg-success-soft text-success",
};
</script>

<template>
  <span
    :class="
      cn(
        'inline-flex h-4.5 items-center rounded-full px-1.5 text-[11px] font-medium tabular',
        toneClass[tone],
      )
    "
  >
    <slot />
  </span>
</template>
