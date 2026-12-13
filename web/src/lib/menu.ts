import type { Component } from "vue";

/**
 * 菜单项的声明式描述。
 * 网盘和图库的右键菜单、更多菜单都用同一份结构，
 * 由 MenuItems 统一渲染，避免每处重复拼装无障碍属性。
 */
export type MenuItem = {
  key: string;
  label?: string;
  icon?: Component;
  /** 显示在右侧的快捷键提示，只做展示，实际按键由全局快捷键处理。 */
  shortcut?: string;
  danger?: boolean;
  disabled?: boolean;
  /** 仅作为分隔线渲染，key 需唯一。 */
  separator?: boolean;
  /** 勾选态，用于视图切换、排序方式一类的可切换项。 */
  checked?: boolean;
  children?: MenuItem[];
};

export type MenuKit = {
  Item: Component;
  CheckboxItem: Component;
  Separator: Component;
  Label: Component;
  Sub: Component;
  SubTrigger: Component;
  SubContent: Component;
  Portal: Component;
  Content: Component;
};
