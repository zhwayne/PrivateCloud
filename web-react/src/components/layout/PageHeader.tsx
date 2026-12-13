import type { ReactNode } from "react";
import { IconMenu } from "@douyinfe/semi-icons";
import { useShell } from "./ShellContext";
import styles from "./PageHeader.module.css";

type Props = {
  left: ReactNode;
  actions?: ReactNode;
  /** 第二行工具区，例如选择状态栏；保持固定高度避免内容跳动。 */
  toolbar?: ReactNode;
  className?: string;
};

export function PageHeader({ left, actions, toolbar, className }: Props) {
  const { openNav } = useShell();
  return (
    <header className={[styles.header, className].filter(Boolean).join(" ")}>
      <div className={styles.row}>
        <button
          type="button"
          className={styles.menuButton}
          onClick={openNav}
          aria-label="打开导航"
        >
          <IconMenu />
        </button>
        <div className={styles.left}>{left}</div>
        {actions ? <div className={styles.actions}>{actions}</div> : null}
      </div>
      {toolbar ? <div className={styles.toolbar}>{toolbar}</div> : null}
    </header>
  );
}
