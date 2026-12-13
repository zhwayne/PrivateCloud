import { createToastManager } from "reka-ui";

/**
 * 全局 Toast 管理器。
 * 放在模块级是为了让 store、API 层和普通函数都能给出操作反馈，
 * 不必把组件实例一路透传下去。
 */
export const toastManager = createToastManager();

type Options = { description?: string; duration?: number };

export const toast = {
  info(title: string, options: Options = {}) {
    return toastManager.add({ title, status: "info", ...options });
  },
  success(title: string, options: Options = {}) {
    return toastManager.add({ title, status: "success", ...options });
  },
  warning(title: string, options: Options = {}) {
    return toastManager.add({ title, status: "warning", ...options });
  },
  error(title: string, options: Options = {}) {
    // 失败信息需要用户读完，给足停留时间。
    return toastManager.add({
      title,
      status: "error",
      duration: 8000,
      ...options,
    });
  },
  /** 可撤销操作：轻量反馈加一个撤销入口，避免为低风险动作弹确认框。 */
  undo(title: string, onUndo: () => void, options: Options = {}) {
    return toastManager.add({
      title,
      status: "info",
      duration: 8000,
      ...options,
      actionProps: { label: "撤销", altText: "撤销" + title, onClick: onUndo },
    });
  },
  /** 等待异步结果，完成后自动换成成功或失败提示。 */
  promise<T>(
    promise: Promise<T>,
    messages: {
      loading: string;
      success: string;
      error: (e: unknown) => string;
    },
  ) {
    return toastManager.promise(promise, {
      loading: messages.loading,
      success: messages.success,
      error: (e) => ({ title: messages.error(e), status: "error" as const }),
    });
  },
};
