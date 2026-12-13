import { onMounted, onUnmounted } from "vue";

export type Shortcut = {
  /** KeyboardEvent.key 的小写形式，例如 "a"、"escape"、"delete"。 */
  key: string;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
  handler: (event: KeyboardEvent) => void;
  /** 为真时在输入框内也生效。 */
  allowInInput?: boolean;
};

function inEditable(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  );
}

/**
 * 全局快捷键。
 * 统一在窗口上监听，组件卸载时自动移除；输入框内默认不拦截，
 * 避免删除、退格等按键影响正常输入。
 */
export function useShortcuts(shortcuts: () => Shortcut[]) {
  function onKeyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.isComposing) return;
    if (
      document.querySelector('[role="alertdialog"],[data-reka-dialog-content]')
    )
      return;
    const key = event.key.toLowerCase();
    const meta = event.metaKey || event.ctrlKey;
    for (const shortcut of shortcuts()) {
      if (shortcut.key !== key) continue;
      if (!!shortcut.meta !== meta) continue;
      if (!!shortcut.shift !== event.shiftKey) continue;
      if (!!shortcut.alt !== event.altKey) continue;
      if (!shortcut.allowInInput && inEditable(event.target)) continue;
      event.preventDefault();
      shortcut.handler(event);
      return;
    }
  }
  onMounted(() => window.addEventListener("keydown", onKeyDown));
  onUnmounted(() => window.removeEventListener("keydown", onKeyDown));
}

/** 展示用的快捷键文案，macOS 用 ⌘，其他平台用 Ctrl。 */
export const modKey =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
    ? "⌘"
    : "Ctrl";
