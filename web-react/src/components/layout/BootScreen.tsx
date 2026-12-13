import { IconLoading } from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import styles from "./BootScreen.module.css";

/** 冷启动或服务不可达时的整页状态，不阻塞已登录用户看到具体原因。 */
export function BootScreen({ error }: { error?: unknown }) {
  return (
    <div className={styles.wrapper}>
      <div className={styles.brand}>
        <span className={styles.mark} aria-hidden />
        <span className={styles.name}>PrivateCloud</span>
      </div>
      {error ? (
        <div className={styles.error}>
          <p className={styles.errorTitle}>无法连接服务器</p>
          <p className={styles.errorText}>{describe(error)}</p>
          <button
            type="button"
            className={styles.retry}
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
        </div>
      ) : (
        <IconLoading spin className={styles.spinner} />
      )}
    </div>
  );
}
