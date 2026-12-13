import { useEffect, useState } from "react";
import { Outlet } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { ShellContext } from "./ShellContext";
import { useTransfers } from "@/stores/transfers";
import styles from "./AppShell.module.css";

/** 桌面式应用外框：稳定侧栏 + 独立滚动的页面区域。 */
export function AppShell() {
  const [navOpen, setNavOpen] = useState(false);
  const restoreTransfers = useTransfers((state) => state.restore);

  // 刷新页面后从服务端会话恢复未完成的上传，任务不依赖具体页面生命周期。
  useEffect(() => {
    void restoreTransfers();
  }, [restoreTransfers]);

  return (
    <ShellContext.Provider
      value={{ openNav: () => setNavOpen(true), closeNav: () => setNavOpen(false) }}
    >
      <div className={styles.shell}>
        <Sidebar open={navOpen} onClose={() => setNavOpen(false)} />
        <main className={styles.main}>
          <Outlet />
        </main>
      </div>
    </ShellContext.Provider>
  );
}
