<script setup lang="ts">
import {
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastPortal,
  ToastRoot,
  ToastTitle,
  ToastViewport,
  useToastManager,
} from "reka-ui";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "@lucide/vue";
import type { Component } from "vue";

const { toasts } = useToastManager();

const statusIcon: Record<string, Component> = {
  success: CheckCircle2,
  error: XCircle,
  warning: AlertTriangle,
  info: Info,
  loading: Info,
};
</script>

<template>
  <ToastPortal>
    <ToastViewport
      class="pointer-events-none fixed top-3 right-3 z-[60] flex w-[92vw] max-w-sm flex-col gap-2 outline-none"
    />
    <ToastRoot
      v-for="item in toasts"
      :key="item.id"
      :toast="item"
      class="flex items-start gap-2.5 rounded-md border border-line bg-surface px-3 py-2.5 shadow-md animate-pop-in data-[status=error]:border-danger/40 data-[status=success]:border-success/40"
    >
      <component
        :is="statusIcon[item.status ?? 'info'] ?? Info"
        class="mt-0.5 size-4 shrink-0"
        :class="{
          'text-success': item.status === 'success',
          'text-danger': item.status === 'error',
          'text-warning': item.status === 'warning',
          'text-accent':
            !item.status || item.status === 'info' || item.status === 'loading',
        }"
      />
      <div class="min-w-0 flex-1">
        <ToastTitle class="text-[13px] font-medium text-fg" />
        <ToastDescription
          class="mt-0.5 text-xs leading-relaxed text-fg-muted"
        />
      </div>
      <ToastAction
        class="pointer-events-auto shrink-0 rounded-sm px-2 py-1 text-xs font-medium text-accent transition-colors hover:bg-accent-soft"
      />
      <ToastClose
        aria-label="关闭提示"
        class="pointer-events-auto shrink-0 rounded-sm p-1 text-fg-subtle transition-colors hover:bg-surface-2 hover:text-fg"
      >
        <X class="size-3.5" />
      </ToastClose>
    </ToastRoot>
  </ToastPortal>
</template>
