<script setup lang="ts">
import { computed, type Component } from "vue";
import { Loader2 } from "@lucide/vue";
import { cn } from "@/lib/cn";

const props = withDefaults(
  defineProps<{
    variant?: "primary" | "secondary" | "ghost" | "danger" | "danger-ghost";
    size?: "sm" | "md" | "lg";
    /** 只显示图标时使用，按正方形计算宽度。 */
    icon?: boolean;
    loading?: boolean;
    disabled?: boolean;
    type?: "button" | "submit" | "reset";
    title?: string;
    active?: boolean;
  }>(),
  {
    variant: "secondary",
    size: "md",
    icon: false,
    loading: false,
    disabled: false,
    type: "button",
    title: undefined,
    active: false,
  },
);

const variantClass = computed(
  () =>
    ({
      primary:
        "bg-accent text-fg-on-accent hover:bg-accent-hover shadow-sm border border-transparent",
      secondary:
        "bg-surface text-fg border border-line hover:bg-surface-2 hover:border-line-strong",
      ghost:
        "bg-transparent text-fg-muted border border-transparent hover:bg-surface-2 hover:text-fg",
      danger:
        "bg-danger text-white border border-transparent hover:brightness-95 shadow-sm",
      "danger-ghost":
        "bg-transparent text-danger border border-transparent hover:bg-danger-soft",
    })[props.variant],
);

const sizeClass = computed(() => {
  const box = { sm: "h-7", md: "h-8", lg: "h-9" }[props.size];
  if (props.icon)
    return cn(box, { sm: "w-7", md: "w-8", lg: "w-9" }[props.size]);
  const pad = {
    sm: "px-2 text-xs",
    md: "px-2.5 text-[13px]",
    lg: "px-3.5 text-sm",
  }[props.size];
  return cn(box, pad);
});
</script>

<template>
  <button
    :type="type"
    :title="title"
    :disabled="disabled || loading"
    :aria-busy="loading || undefined"
    :class="
      cn(
        'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border font-medium whitespace-nowrap transition-colors select-none',
        'disabled:pointer-events-none disabled:opacity-45',
        '[&>svg]:size-4 [&>svg]:shrink-0',
        variantClass,
        sizeClass,
        active && 'bg-accent-soft text-accent border-accent-border',
      )
    "
  >
    <Loader2 v-if="loading" class="animate-spin" />
    <slot />
  </button>
</template>
