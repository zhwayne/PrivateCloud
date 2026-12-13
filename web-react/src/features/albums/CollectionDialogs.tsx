import { useEffect, useMemo, useState } from "react";
import { Button, Input, Modal } from "@douyinfe/semi-ui";
import type { Collection } from "@/api/types";
import styles from "./CollectionDialogs.module.css";

type FolderOption = { id: string; title: string; path: string; source: string };

/** 把扁平集合列表展开成带完整路径的选项，避免多层文件夹难以辨认。 */
export function folderOptions(folders: Collection[]): FolderOption[] {
  const byId = new Map(folders.map((folder) => [folder.id, folder]));
  const pathOf = (folder: Collection): string => {
    const parts: string[] = [folder.title];
    let parent = folder.parent;
    const seen = new Set<string>([folder.id]);
    while (parent && byId.has(parent) && !seen.has(parent)) {
      seen.add(parent);
      const next = byId.get(parent)!;
      parts.unshift(next.title);
      parent = next.parent;
    }
    return parts.join(" / ");
  };
  return folders
    .map((folder) => ({
      id: folder.id,
      title: folder.title,
      path: pathOf(folder),
      source: folder.source,
    }))
    .sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
}

type CreateProps = {
  visible: boolean;
  kind: "album" | "folder";
  busy: boolean;
  error?: string;
  onCancel: () => void;
  onSubmit: (title: string) => void;
};

export function CreateCollectionDialog({
  visible,
  kind,
  busy,
  error,
  onCancel,
  onSubmit,
}: CreateProps) {
  const [title, setTitle] = useState("");
  useEffect(() => {
    if (visible) setTitle("");
  }, [visible]);

  return (
    <Modal
      visible={visible}
      title={kind === "album" ? "新建相册" : "新建文件夹"}
      onCancel={onCancel}
      width={400}
      footer={
        <div className={styles.footer}>
          <Button onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={busy}
            disabled={!title.trim()}
            onClick={() => onSubmit(title.trim())}
          >
            创建
          </Button>
        </div>
      }
    >
      <label className={styles.field}>
        <span className={styles.label}>
          {kind === "album" ? "相册名称" : "文件夹名称"}
        </span>
        <Input
          value={title}
          autoFocus
          maxLength={512}
          placeholder={kind === "album" ? "例如：京都旅行" : "例如：旅行"}
          onChange={setTitle}
          onEnterPress={() => {
            if (title.trim()) onSubmit(title.trim());
          }}
        />
      </label>
      {error ? <p className={styles.error}>{error}</p> : null}
    </Modal>
  );
}

type MoveProps = {
  visible: boolean;
  title: string;
  folders: Collection[];
  excludeId?: string;
  currentParent: string | null;
  busy: boolean;
  onCancel: () => void;
  onMove: (parent: string | null) => void;
};

/** 相册与相册文件夹的父级选择器；根目录作为显式选项。 */
export function MoveCollectionDialog({
  visible,
  title,
  folders,
  excludeId,
  currentParent,
  busy,
  onCancel,
  onMove,
}: MoveProps) {
  const [selected, setSelected] = useState<string | null>(currentParent);
  const options = useMemo(
    () => folderOptions(folders.filter((folder) => folder.id !== excludeId)),
    [folders, excludeId],
  );

  useEffect(() => {
    if (visible) setSelected(currentParent);
  }, [visible, currentParent]);

  const descendants = useMemo(() => {
    if (!excludeId) return new Set<string>();
    const blocked = new Set<string>([excludeId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const folder of folders) {
        if (folder.parent && blocked.has(folder.parent) && !blocked.has(folder.id)) {
          blocked.add(folder.id);
          changed = true;
        }
      }
    }
    return blocked;
  }, [folders, excludeId]);

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={440}
      footer={
        <div className={styles.footer}>
          <Button onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={busy}
            onClick={() => onMove(selected)}
          >
            移动到这里
          </Button>
        </div>
      }
    >
      <div className={styles.list}>
        <button
          type="button"
          className={styles.option}
          data-active={selected === null}
          onClick={() => setSelected(null)}
        >
          根目录
        </button>
        {options.map((option) => (
          <button
            key={option.id}
            type="button"
            className={styles.option}
            data-active={selected === option.id}
            disabled={descendants.has(option.id)}
            onClick={() => setSelected(option.id)}
          >
            {option.path}
          </button>
        ))}
        {options.length === 0 ? (
          <p className={styles.empty}>还没有其它文件夹，可以直接移动到根目录。</p>
        ) : null}
      </div>
    </Modal>
  );
}
