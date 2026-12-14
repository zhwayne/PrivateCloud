import { useEffect, useState } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { Sidebar } from "./Sidebar";
import { ShellContext } from "./ShellContext";
import { TransferDock } from "@/components/transfers/TransferDock";
import { OfflineBanner } from "./OfflineBanner";
import { CommandPalette } from "./CommandPalette";
import { useTransfers } from "@/stores/transfers";
import { useDocumentTitle } from "@/lib/useDocumentTitle";
import styles from "./AppShell.module.css";

/** 桌面式应用外框：稳定侧栏 + 独立滚动的页面区域。 */
export function AppShell() {
  const [navOpen, setNavOpen] = useState(false);
  const location = useLocation();
  const restoreTransfers = useTransfers((state) => state.restore);
  const segment = location.pathname.split("/")[1] || "files";
  const pageTitles: Record<string, string> = {
    files: "文件",
    photos: "照片",
    albums: "相册",
    trash: "回收站",
    transfers: "传输",
    search: "搜索",
    recent: "最近",
    settings: "设置",
  };
  useDocumentTitle(pageTitles[segment] ?? "页面不存在");

  // 刷新页面后从服务端会话恢复未完成的上传，任务不依赖具体页面生命周期。
  useEffect(() => {
    void restoreTransfers();
  }, [restoreTransfers]);

  return (
    <ShellContext.Provider
      value={{ openNav: () => setNavOpen(true), closeNav: () => setNavOpen(false) }}
    >
      <div className={styles.shell}>
        <OfflineBanner />
        <a className={styles.skip} href="#main-content">
          跳到主要内容
        </a>
        <Sidebar open={navOpen} onClose={() => setNavOpen(false)} />
        <main id="main-content" className={styles.main} tabIndex={-1}>
          <Outlet />
        </main>
        {location.pathname === "/transfers" ? null : <TransferDock />}
        <CommandPalette />
      </div>
    </ShellContext.Provider>
  );
}
