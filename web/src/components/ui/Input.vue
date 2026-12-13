<script setup lang="ts">
import { computed } from "vue";
import { X } from "@lucide/vue";
import { cn } from "@/lib/cn";

const props = withDefaults(
  defineProps<{
    modelValue?: string;
    placeholder?: string;
    type?: "text" | "search" | "password";
    clearable?: boolean;
    disabled?: boolean;
    autofocus?: boolean;
    invalid?: boolean;
    size?: "sm" | "md";
    ariaLabel?: string;
  }>(),
  {
    modelValue: "",
    placeholder: "",
    type: "text",
    clearable: false,
    disabled: false,
    autofocus: false,
    invalid: false,
    size: "md",
    ariaLabel: undefined,
  },
);
const emit = defineEmits<{
  "update:modelValue": [value: string];
  enter: [value: string];
  escape: [];
}>();

const hasValue = computed(() => props.modelValue.length > 0);
</script>

<template>
  <div
    :class="
      cn(
        'group relative flex w-full items-center gap-1.5 rounded-md border bg-surface transition-colors',
        size === 'sm' ? 'h-7 px-2' : 'h-8 px-2.5',
        invalid ? 'border-danger' : 'border-line focus-within:border-accent',
        disabled && 'opacity-50',
        '[&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-fg-subtle',
      )
    "
  >
    <slot name="prefix" />
    <input
      :type="type"
      :value="modelValue"
      :placeholder="placeholder"
      :disabled="disabled"
      :autofocus="autofocus"
      :aria-label="ariaLabel"
      :aria-invalid="invalid || undefined"
      class="min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
      @input="
        emit('update:modelValue', ($event.target as HTMLInputElement).value)
      "
      @keydown.enter="emit('enter', modelValue)"
      @keydown.esc.stop="emit('escape')"
    />
    <button
      v-if="clearable && hasValue"
      type="button"
      aria-label="清除"
      class="rounded-xs p-0.5 text-fg-subtle hover:bg-surface-3 hover:text-fg"
      @click="emit('update:modelValue', '')"
    >
      <X class="size-3.5" />
    </button>
    <slot name="suffix" />
  </div>
</template>
