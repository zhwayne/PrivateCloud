import { useState } from "react";
import { Button, DatePicker, Modal } from "@douyinfe/semi-ui";
import styles from "./DateJumpDialog.module.css";

type Props = {
  visible: boolean;
  hasSeek: boolean;
  onClose: () => void;
  onJump: (date: Date) => void;
  onLatest: () => void;
};

export function DateJumpDialog({
  visible,
  hasSeek,
  onClose,
  onJump,
  onLatest,
}: Props) {
  const [date, setDate] = useState<Date | null>(null);
  return (
    <Modal
      visible={visible}
      title="跳转到日期"
      onCancel={onClose}
      width={360}
      footer={
        <div className={styles.footer}>
          {hasSeek ? (
            <Button
              className={styles.latest}
              onClick={() => {
                onLatest();
                onClose();
              }}
            >
              回到最新
            </Button>
          ) : null}
          <Button onClick={onClose}>取消</Button>
          <Button
            theme="solid"
            type="primary"
            disabled={!date}
            onClick={() => {
              if (!date) return;
              onJump(date);
              onClose();
            }}
          >
            跳转
          </Button>
        </div>
      }
    >
      <p className={styles.hint}>
        从这一天的照片开始浏览，之后可以继续向下查看更早的内容。
      </p>
      <DatePicker
        type="date"
        value={date ?? undefined}
        onChange={(next) => setDate((next as Date) ?? null)}
        style={{ width: "100%" }}
        placeholder="选择日期"
      />
    </Modal>
  );
}
