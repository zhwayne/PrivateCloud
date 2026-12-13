import { useEffect, useState } from "react";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { ShellContext } from "./ShellContext";
import { TransferDock } from "@/components/transfers/TransferDock";
import { useTransfers } from "@/stores/transfers";
import styles from "./AppShell.module.css";

/** 桌面式应用外框：稳定侧栏 + 独立滚动的页面区域。 */
export function AppShell() {
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();
  const navigate = useNavigate();
  const restoreTransfers = useTransfers((state) => state.restore);

  // 全局搜索快捷键；输入框内同样可用，避免用户先退出编辑。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        navigate("/search");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate]);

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
        {location.pathname === "/transfers" ? null : <TransferDock />}
      </div>
    </ShellContext.Provider>
  );
}
