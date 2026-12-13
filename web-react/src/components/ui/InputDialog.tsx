import { useEffect, useState } from "react";
import { Button, Modal } from "@douyinfe/semi-ui";

type Props = {
  visible: boolean;
  title: string;
  label: string;
  placeholder?: string;
  initialValue?: string;
  confirmText?: string;
  busy?: boolean;
  error?: string;
  onSubmit: (value: string) => void;
  onCancel: () => void;
};

/** 重命名、新建等单字段输入统一使用同一个对话框，避免各页交互不一致。 */
export function InputDialog({
  visible,
  title,
  label,
  placeholder,
  initialValue = "",
  confirmText = "确定",
  busy = false,
  error,
  onSubmit,
  onCancel,
}: Props) {
  const [value, setValue] = useState(initialValue);

  useEffect(() => {
    if (visible) setValue(initialValue);
  }, [visible, initialValue]);

  const submit = () => {
    const next = value.trim();
    if (!next) return;
    onSubmit(next);
  };

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      footer={
        <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
          <Button onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            onClick={submit}
            loading={busy}
            disabled={!value.trim()}
          >
            {confirmText}
          </Button>
        </div>
      }
      closeOnEsc
      maskClosable={!busy}
      width={400}
    >
      <label style={{ display: "block" }}>
        <span
          style={{
            display: "block",
            marginBottom: 6,
            color: "var(--pc-text-2)",
            fontSize: 12,
          }}
        >
          {label}
        </span>
        <input
          value={value}
          autoFocus
          placeholder={placeholder}
          onChange={(event) => setValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") submit();
          }}
          style={{
            width: "100%",
            height: 32,
            padding: "0 10px",
            border: "1px solid var(--pc-line-strong)",
            borderRadius: 6,
            background: "var(--pc-surface)",
            color: "var(--pc-text)",
            outline: "none",
            fontSize: 13,
          }}
        />
      </label>
      {error ? (
        <p style={{ marginTop: 8, color: "var(--pc-danger)", fontSize: 12 }}>
          {error}
        </p>
      ) : null}
    </Modal>
  );
}
