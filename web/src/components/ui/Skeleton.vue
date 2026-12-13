<script setup lang="ts">
import { cn } from "@/lib/cn";

withDefaults(defineProps<{ class?: string; rounded?: string }>(), {
  class: "",
  rounded: "rounded-sm",
});
</script>

<template>
  <div
    :class="cn('animate-pulse bg-surface-3', rounded, $props.class)"
    aria-hidden="true"
  />
</template>
