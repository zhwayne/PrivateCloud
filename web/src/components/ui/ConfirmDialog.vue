<script setup lang="ts">
import {
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogRoot,
  AlertDialogTitle,
} from "reka-ui";
import Button from "./Button.vue";

withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    danger?: boolean;
    busy?: boolean;
  }>(),
  {
    description: undefined,
    confirmLabel: "确定",
    cancelLabel: "取消",
    danger: false,
    busy: false,
  },
);
const emit = defineEmits<{
  "update:open": [value: boolean];
  confirm: [];
}>();
</script>

<template>
  <AlertDialogRoot :open="open" @update:open="emit('update:open', $event)">
    <AlertDialogPortal>
      <AlertDialogOverlay
        class="fixed inset-0 z-40 bg-overlay/45 animate-fade-in"
      />
      <AlertDialogContent
        class="fixed top-1/2 left-1/2 z-50 w-[92vw] max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-line bg-surface p-4 shadow-lg outline-none animate-pop-in"
      >
        <AlertDialogTitle class="text-[14px] font-semibold text-fg">{{
          title
        }}</AlertDialogTitle>
        <AlertDialogDescription
          v-if="description"
          class="mt-1.5 text-[13px] leading-relaxed text-fg-muted"
        >
          {{ description }}
        </AlertDialogDescription>
        <div
          v-if="$slots.default"
          class="mt-3 rounded-md border border-line bg-surface-2/60 p-3"
        >
          <slot />
        </div>
        <div class="mt-4 flex items-center justify-end gap-2">
          <AlertDialogCancel as-child>
            <Button :disabled="busy">{{ cancelLabel }}</Button>
          </AlertDialogCancel>
          <!-- 由调用方提交后关闭，避免自动关闭先清掉待处理对象。 -->
          <Button
            :variant="danger ? 'danger' : 'primary'"
            :loading="busy"
            @click="emit('confirm')"
          >
            {{ confirmLabel }}
          </Button>
        </div>
      </AlertDialogContent>
    </AlertDialogPortal>
  </AlertDialogRoot>
</template>
