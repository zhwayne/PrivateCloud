import { useEffect, useState } from "react";
import { Banner } from "@douyinfe/semi-ui";
import styles from "./OfflineBanner.module.css";

/**
 * 全局断网提示：页面已有的数据继续可读，写入失败仍由具体操作提示；
 * 网络恢复后 TanStack Query 默认会重连并刷新失活数据。
 */
export function OfflineBanner() {
  const [offline, setOffline] = useState(
    typeof navigator === "undefined" ? false : !navigator.onLine,
  );

  useEffect(() => {
    const online = () => setOffline(false);
    const down = () => setOffline(true);
    const sync = () => setOffline(!navigator.onLine);
    window.addEventListener("online", online);
    window.addEventListener("offline", down);
    window.addEventListener("focus", sync);
    // 某些环境（含无头浏览器）不保证派发 offline 事件，低频校准一次状态。
    const timer = window.setInterval(sync, 2000);
    return () => {
      window.removeEventListener("online", online);
      window.removeEventListener("offline", down);
      window.removeEventListener("focus", sync);
      window.clearInterval(timer);
    };
  }, []);

  if (!offline) return null;
  return (
    <div className={styles.wrap} role="status" aria-live="polite">
      <Banner
        type="warning"
        closeIcon={null}
        description="网络已断开。已加载内容仍可浏览，写入操作会在恢复后重试。"
      />
    </div>
  );
}
