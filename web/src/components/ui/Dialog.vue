<script setup lang="ts">
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from "reka-ui";
import { X } from "@lucide/vue";
import { cn } from "@/lib/cn";

withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description?: string;
    size?: "sm" | "md" | "lg" | "xl";
    /** 为真时不显示右上角关闭按钮，用于必须明确选择的流程。 */
    locked?: boolean;
  }>(),
  { description: undefined, size: "md", locked: false },
);
const emit = defineEmits<{ "update:open": [value: boolean] }>();

const widthClass = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-xl",
  xl: "max-w-4xl",
};
</script>

<template>
  <DialogRoot :open="open" @update:open="emit('update:open', $event)">
    <DialogPortal>
      <DialogOverlay class="fixed inset-0 z-40 bg-overlay/45 animate-fade-in" />
      <DialogContent
        :class="
          cn(
            'fixed top-1/2 left-1/2 z-50 flex max-h-[88vh] w-[92vw] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-lg outline-none animate-pop-in',
            widthClass[size],
          )
        "
      >
        <header
          class="flex shrink-0 items-start gap-3 border-b border-line px-4 py-3"
        >
          <div class="min-w-0 flex-1">
            <DialogTitle class="text-[14px] font-semibold text-fg">{{
              title
            }}</DialogTitle>
            <DialogDescription
              v-if="description"
              class="mt-0.5 text-xs text-fg-muted"
            >
              {{ description }}
            </DialogDescription>
          </div>
          <DialogClose
            v-if="!locked"
            aria-label="关闭"
            class="rounded-sm p-1 text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg"
          >
            <X class="size-4" />
          </DialogClose>
        </header>
        <div class="min-h-0 flex-1 overflow-auto px-4 py-3">
          <slot />
        </div>
        <footer
          v-if="$slots.footer"
          class="flex shrink-0 items-center justify-end gap-2 border-t border-line bg-surface-2/50 px-4 py-2.5"
        >
          <slot name="footer" />
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
