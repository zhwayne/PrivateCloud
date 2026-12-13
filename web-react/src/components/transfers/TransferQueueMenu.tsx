import { useState } from "react";
import { Button, Dropdown, Modal } from "@douyinfe/semi-ui";
import { IconMore } from "@douyinfe/semi-icons";
import {
  hasActiveUploads,
  hasPausedUploads,
  useTransfers,
} from "@/stores/transfers";

/** 传输队列的批量控制；下载只支持取消，因此暂停仅作用于上传。 */
export function TransferQueueMenu() {
  const tasks = useTransfers((state) => state.tasks);
  const pauseAll = useTransfers((state) => state.pauseAll);
  const resumeAll = useTransfers((state) => state.resumeAll);
  const cancelAll = useTransfers((state) => state.cancelAll);
  const [open, setOpen] = useState(false);

  const unfinished = tasks.filter((task) => task.phase !== "done").length;
  const paused = hasPausedUploads(tasks);
  const running = hasActiveUploads(tasks);

  return (
    <Dropdown
      trigger="click"
      position="bottomRight"
      visible={open}
      onVisibleChange={setOpen}
      render={
        <Dropdown.Menu>
          <Dropdown.Item
            disabled={!running}
            onClick={() => {
              setOpen(false);
              pauseAll();
            }}
          >
            全部暂停
          </Dropdown.Item>
          <Dropdown.Item
            disabled={!paused}
            onClick={() => {
              setOpen(false);
              resumeAll();
            }}
          >
            全部继续
          </Dropdown.Item>
          <Dropdown.Divider />
          <Dropdown.Item
            type="danger"
            disabled={unfinished === 0}
            onClick={() => {
              setOpen(false);
              Modal.confirm({
                title: "取消全部传输？",
                content: `将取消 ${unfinished} 项未完成的上传或下载，已写入的本地文件会被删除。`,
                okText: "全部取消",
                cancelText: "保留",
                okButtonProps: { type: "danger" },
                onOk: () => cancelAll(),
              });
            }}
          >
            全部取消…
          </Dropdown.Item>
        </Dropdown.Menu>
      }
    >
      <Button
        theme="borderless"
        icon={<IconMore aria-hidden />}
        aria-label="传输队列操作"
        title="传输队列操作"
      />
    </Dropdown>
  );
}
