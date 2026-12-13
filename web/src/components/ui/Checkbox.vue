<script setup lang="ts">
import { CheckboxIndicator, CheckboxRoot } from "reka-ui";
import { Check, Minus } from "@lucide/vue";
import { cn } from "@/lib/cn";

withDefaults(
  defineProps<{
    modelValue?: boolean | "indeterminate";
    disabled?: boolean;
    ariaLabel?: string;
    size?: "sm" | "md";
  }>(),
  { modelValue: false, disabled: false, ariaLabel: undefined, size: "md" },
);
const emit = defineEmits<{ "update:modelValue": [value: boolean] }>();
</script>

<template>
  <CheckboxRoot
    :model-value="modelValue"
    :disabled="disabled"
    :aria-label="ariaLabel"
    :class="
      cn(
        'flex shrink-0 items-center justify-center rounded-xs border transition-colors',
        size === 'sm' ? 'size-3.5' : 'size-4',
        modelValue
          ? 'border-accent bg-accent text-fg-on-accent'
          : 'border-line-strong bg-surface hover:border-accent',
        disabled && 'pointer-events-none opacity-45',
      )
    "
    @update:model-value="emit('update:modelValue', $event === true)"
  >
    <CheckboxIndicator class="flex items-center justify-center">
      <Minus v-if="modelValue === 'indeterminate'" class="size-3 stroke-[3]" />
      <Check v-else class="size-3 stroke-[3]" />
    </CheckboxIndicator>
  </CheckboxRoot>
</template>
