<script setup lang="ts">
import { Loader2 } from "@lucide/vue";
import { cn } from "@/lib/cn";

withDefaults(defineProps<{ size?: "sm" | "md" | "lg"; label?: string }>(), {
  size: "md",
  label: "加载中",
});
</script>

<template>
  <Loader2
    role="status"
    :aria-label="label"
    :class="
      cn(
        'animate-spin text-fg-subtle',
        { sm: 'size-3.5', md: 'size-4', lg: 'size-6' }[size],
      )
    "
  />
</template>
