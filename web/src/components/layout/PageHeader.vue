<script setup lang="ts">
import { cn } from "@/lib/cn";

defineProps<{ class?: string }>();
</script>

<template>
  <header
    :class="
      cn(
        'flex h-13 shrink-0 items-center gap-2 border-b border-line bg-surface px-4 max-md:pl-12 max-md:pr-2 max-md:h-auto max-md:min-h-13 max-md:flex-wrap max-md:py-2 max-md:[&>:first-child]:min-w-28',
        $props.class,
      )
    "
  >
    <slot />
  </header>
</template>
