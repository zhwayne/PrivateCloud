import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import {
  IconChevronDown,
  IconCloudUploadStroked,
} from "@douyinfe/semi-icons";
import { Button } from "@douyinfe/semi-ui";
import {
  activeTransfers,
  transferProgress,
  useTransfers,
  type TransferTask,
} from "@/stores/transfers";
import { formatSpeed } from "@/lib/format";
import { TransferQueueMenu } from "./TransferQueueMenu";
import { TransferRow } from "./TransferRow";
import styles from "./TransferDock.module.css";

/** 传输面板固定在应用外框中，切换页面不终止任务，也不遮挡主要内容。 */
export function TransferDock() {
  const tasks = useTransfers((state) => state.tasks);
  const attachFile = useTransfers((state) => state.attachFile);
  const clearFinished = useTransfers((state) => state.clearFinished);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const previousCount = useRef(0);
  const input = useRef<HTMLInputElement | null>(null);
  const attachKey = useRef<string | null>(null);

  const active = activeTransfers(tasks);
  const running = tasks.filter((task) =>
    ["queued", "hashing", "uploading", "downloading"].includes(task.phase),
  );
  const speed = tasks.reduce((total, task) => total + task.speed, 0);
  const overall = tasks.length
    ? tasks.reduce((sum, task) => sum + transferProgress(task), 0) / tasks.length
    : 0;

  useEffect(() => {
    // 新任务出现时自动展开，完成后不强制收起用户手动打开的列表。
    if (tasks.length > previousCount.current && active.length > 0) {
      setOpen(true);
      setCollapsed(false);
    }
    previousCount.current = tasks.length;
  }, [tasks.length, active.length]);

  if (tasks.length === 0) return null;

  const pickFile = (task: TransferTask) => {
    attachKey.current = task.key;
    input.current?.click();
  };

  return (
    <div className={styles.dock} data-open={open && !collapsed}>
      {open && !collapsed ? (
        <section className={styles.panel} aria-label="传输任务">
          <header className={styles.header}>
            <div className={styles.title}>
              <IconCloudUploadStroked />
              <span>传输</span>
              {active.length > 0 ? (
                <span className={styles.count}>{active.length}</span>
              ) : null}
            </div>
            <div className={styles.headerActions}>
              {speed > 0 ? (
                <span className={styles.speed}>{formatSpeed(speed)}</span>
              ) : null}
              <TransferQueueMenu />
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => setCollapsed(true)}
                aria-label="收起传输面板"
                title="收起"
              >
                <IconChevronDown />
              </button>
            </div>
          </header>
          <div className={styles.list}>
            {tasks.map((task) => (
              <TransferRow key={task.key} task={task} onPickFile={pickFile} />
            ))}
          </div>
          <footer className={styles.footer}>
            <Button size="small" theme="borderless" onClick={clearFinished}>
              清除已完成
            </Button>
            <Link to="/transfers" className={styles.allLink}>
              全部任务
            </Link>
          </footer>
        </section>
      ) : (
        <button
          type="button"
          className={styles.pill}
          onClick={() => {
            setOpen(true);
            setCollapsed(false);
          }}
        >
          <span className={styles.pillIcon}>
            {running.length > 0 ? <IconCloudUploadStroked /> : null}
            {running.length === 0 ? <IconChevronDown /> : null}
          </span>
          <span>
            {running.length > 0
              ? `正在传输 ${running.length} 项 · ${Math.round(overall * 100)}%`
              : active.length > 0
                ? `传输任务 ${active.length} 项`
                : `${tasks.length} 项已完成`}
          </span>
          {speed > 0 ? <span className={styles.pillSpeed}>{formatSpeed(speed)}</span> : null}
        </button>
      )}

      <input
        ref={input}
        type="file"
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          if (file && attachKey.current) attachFile(attachKey.current, file);
          attachKey.current = null;
          event.target.value = "";
        }}
      />
    </div>
  );
}
