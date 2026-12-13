import { useMemo, useRef, useState } from "react";
import { Button, Empty, RadioGroup } from "@douyinfe/semi-ui";
import { IconCloudUploadStroked } from "@douyinfe/semi-icons";
import { PageHeader } from "@/components/layout/PageHeader";
import { TransferQueueMenu } from "@/components/transfers/TransferQueueMenu";
import { TransferRow } from "@/components/transfers/TransferRow";
import { activeTransfers, useTransfers } from "@/stores/transfers";
import styles from "./TransfersPage.module.css";

type Tab = "active" | "done";

export function TransfersPage() {
  const tasks = useTransfers((state) => state.tasks);
  const clearFinished = useTransfers((state) => state.clearFinished);
  const [tab, setTab] = useState<Tab>("active");
  const attachKey = useRef<string | null>(null);
  const attachFile = useTransfers((state) => state.attachFile);

  const active = useMemo(() => activeTransfers(tasks), [tasks]);
  const done = useMemo(
    () => tasks.filter((task) => task.phase === "done"),
    [tasks],
  );
  const list = tab === "active" ? active : done;

  const pickFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = () => {
      const file = input.files?.[0];
      if (file && attachKey.current) attachFile(attachKey.current, file);
    };
    input.click();
  };

  return (
    <div className={styles.page}>
      <PageHeader
        left={
          <div className={styles.titleBlock}>
            <h1 className={styles.title}>传输任务</h1>
            <span className={styles.subtitle}>
              {active.length > 0 ? `${active.length} 项进行中` : "没有进行中的任务"}
            </span>
          </div>
        }
        actions={
          <div className={styles.headerActions}>
            <TransferQueueMenu />
            <Button
              theme="borderless"
              disabled={done.length === 0}
              onClick={clearFinished}
            >
              清除已完成
            </Button>
          </div>
        }
      />

      <div className={styles.body}>
        <div className={styles.tabs}>
          <RadioGroup
            type="button"
            value={tab}
            onChange={(event) => setTab(event.target.value as Tab)}
            options={[
              { label: `进行中 ${active.length}`, value: "active" },
              { label: `已完成 ${done.length}`, value: "done" },
            ]}
          />
        </div>

        <p className={styles.hint}>
          任务在切换页面后继续执行。上传会从服务端已确认的位置续传，刷新后需要重新选择同一文件；下载在支持的浏览器中先选择保存位置，写入过程可取消，刷新后需重新下载。
        </p>

        {list.length === 0 ? (
          <div className={styles.empty}>
            <Empty
              title={tab === "active" ? "没有进行中的任务" : "还没有已完成的任务"}
              description={
                tab === "active"
                  ? "把文件拖到网盘页面，或点击上传即可开始。"
                  : "完成的上传会保留在这里，直到清除记录。"
              }
              image={<IconCloudUploadStroked style={{ fontSize: 28 }} />}
            />
          </div>
        ) : (
          <div className={styles.list}>
            {list.map((task) => (
              <TransferRow
                key={task.key}
                task={task}
                compact
                onPickFile={() => {
                  attachKey.current = task.key;
                  pickFile();
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
