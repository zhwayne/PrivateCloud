import { useState } from "react";
import { Button, Progress, Toast } from "@douyinfe/semi-ui";
import {
  IconClose,
  IconPause,
  IconPlay,
  IconRefresh,
} from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import { useTransfers, transferProgress, type TransferTask } from "@/stores/transfers";
import { formatBytes, formatEta, formatSpeed } from "@/lib/format";
import { InputDialog } from "@/components/ui/InputDialog";
import styles from "./TransferRow.module.css";

type Props = {
  task: TransferTask;
  compact?: boolean;
  onPickFile?: (task: TransferTask) => void;
};

const PHASE_TEXT: Record<TransferTask["phase"], string> = {
  queued: "等待中",
  hashing: "校验中",
  uploading: "上传中",
  downloading: "下载中",
  paused: "已暂停",
  done: "已完成",
  failed: "失败",
  conflict: "名称冲突",
  missing: "需要重新选择文件",
};

export function TransferRow({ task, compact = false, onPickFile }: Props) {
  const pause = useTransfers((state) => state.pause);
  const resume = useTransfers((state) => state.resume);
  const retry = useTransfers((state) => state.retry);
  const cancel = useTransfers((state) => state.cancel);
  const remove = useTransfers((state) => state.remove);
  const rename = useTransfers((state) => state.rename);
  const [renaming, setRenaming] = useState(false);
  const [busy, setBusy] = useState(false);

  const progress = transferProgress(task);
  const finished = task.phase === "done";
  const uploading = ["queued", "hashing", "uploading"].includes(task.phase);
  const downloading = task.phase === "downloading";
  const remaining = Math.max(0, task.size - task.offset);

  const submitRename = async (name: string) => {
    setBusy(true);
    try {
      await rename(task.key, name);
      setRenaming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={styles.row} data-compact={compact} data-phase={task.phase}>
      <div className={styles.head}>
        <span className={styles.name} title={task.name}>
          {task.name}
        </span>
        <div className={styles.actions}>
          {uploading ? (
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => pause(task.key)}
              aria-label="暂停"
              title="暂停"
            >
              <IconPause />
            </button>
          ) : null}
          {task.phase === "paused" ? (
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => resume(task.key)}
              aria-label="继续"
              title="继续"
            >
              <IconPlay />
            </button>
          ) : null}
          {task.phase === "failed" ? (
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => retry(task.key)}
              aria-label="重试"
              title="重试"
            >
              <IconRefresh />
            </button>
          ) : null}
          {task.phase === "conflict" && task.direction === "up" ? (
            <Button size="small" theme="light" type="primary" onClick={() => setRenaming(true)}>
              重命名
            </Button>
          ) : null}
          {task.phase === "missing" && onPickFile ? (
            <Button size="small" onClick={() => onPickFile(task)}>
              选择文件
            </Button>
          ) : null}
          {finished ? (
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => remove(task.key)}
              aria-label="移除记录"
              title="移除记录"
            >
              <IconClose />
            </button>
          ) : (
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => void cancel(task.key).catch((error) => Toast.error(describe(error)))}
              aria-label="取消"
              title="取消"
            >
              <IconClose />
            </button>
          )}
        </div>
      </div>

      <Progress
        percent={task.size > 0 ? Math.round(progress * 100) : 0}
        showInfo={false}
        size="small"
        stroke={
          task.phase === "failed" || task.phase === "conflict"
            ? "var(--pc-danger)"
            : task.phase === "done"
              ? "var(--pc-success)"
              : "var(--pc-accent)"
        }
        aria-label={`${task.name} 传输进度`}
      />

      <div className={styles.meta}>
        <span>{task.direction === "down" ? "下载" : "上传"}</span>
        <span className={styles.dot}>·</span>
        <span>{PHASE_TEXT[task.phase]}</span>
        <span className={styles.dot}>·</span>
        <span className="pc-num">
          {formatBytes(task.offset)}
          {task.size > 0 ? ` / ${formatBytes(task.size)}` : ""}
        </span>
        {uploading || downloading ? (
          <>
            <span className={styles.dot}>·</span>
            <span className="pc-num">{formatSpeed(task.speed)}</span>
            <span className={styles.eta}>
              {formatEta(remaining, task.speed)}
            </span>
          </>
        ) : null}
      </div>

      {task.error ? <p className={styles.error}>{task.error}</p> : null}

      <InputDialog
        visible={renaming}
        title="文件已存在"
        label="保存为新名称"
        initialValue={task.name}
        confirmText="重命名并完成"
        busy={busy}
        onSubmit={(value) => void submitRename(value)}
        onCancel={() => setRenaming(false)}
      />
    </div>
  );
}
