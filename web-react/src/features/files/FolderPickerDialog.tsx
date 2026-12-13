import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Modal, Skeleton } from "@douyinfe/semi-ui";
import { IconChevronRight, IconFolder } from "@douyinfe/semi-icons";
import { listNodes } from "@/api/drive";
import styles from "./FolderPickerDialog.module.css";

type Crumb = { id: string | null; name: string };

type Props = {
  visible: boolean;
  title: string;
  confirmText: string;
  /** 不能作为目标的目录，例如正在移动的目录自身。 */
  excludeIds?: string[];
  busy?: boolean;
  onCancel: () => void;
  onPick: (parent: string) => void;
};

/** 移动与复制共用的目录选择器：只展示目录，不展示文件。 */
export function FolderPickerDialog({
  visible,
  title,
  confirmText,
  excludeIds = [],
  busy = false,
  onCancel,
  onPick,
}: Props) {
  const [stack, setStack] = useState<Crumb[]>([{ id: null, name: "全部文件" }]);
  const current = stack[stack.length - 1]!;
  const excluded = useMemo(() => new Set(excludeIds), [excludeIds]);

  useEffect(() => {
    if (visible) setStack([{ id: null, name: "全部文件" }]);
  }, [visible]);

  const list = useQuery({
    queryKey: ["folder-picker", current.id],
    queryFn: ({ signal }) =>
      listNodes({ parent: current.id ?? undefined, limit: 200, signal }),
    enabled: visible,
    staleTime: 15_000,
  });

  const folders = (list.data?.items ?? []).filter(
    (node) => node.kind === "folder",
  );
  const rootId = list.data?.root_id;

  return (
    <Modal
      visible={visible}
      title={title}
      onCancel={onCancel}
      width={520}
      footer={
        <div className={styles.footer}>
          <Button onClick={onCancel} disabled={busy}>
            取消
          </Button>
          <Button
            theme="solid"
            type="primary"
            loading={busy}
            disabled={!current.id && !rootId}
            onClick={() => {
              const target = current.id ?? rootId;
              if (target) onPick(target);
            }}
          >
            {confirmText}
          </Button>
        </div>
      }
    >
      <nav className={styles.crumbs} aria-label="选择目录">
        {stack.map((crumb, index) => (
          <span key={crumb.id ?? "root"} className={styles.crumb}>
            {index > 0 ? <IconChevronRight className={styles.sep} aria-hidden /> : null}
            <button
              type="button"
              className={styles.crumbButton}
              onClick={() => setStack(stack.slice(0, index + 1))}
            >
              {crumb.name}
            </button>
          </span>
        ))}
      </nav>

      <div className={styles.list}>
        {list.isPending ? (
          <Skeleton placeholder={<Skeleton.Paragraph rows={4} />} loading />
        ) : list.isError ? (
          <p className={styles.hint}>目录读取失败，请稍后重试。</p>
        ) : folders.length === 0 ? (
          <p className={styles.hint}>这里没有子文件夹。</p>
        ) : (
          folders.map((folder) => {
            const blocked = excluded.has(folder.id);
            return (
              <button
                key={folder.id}
                type="button"
                className={styles.row}
                disabled={blocked}
                title={blocked ? "不能移动到自身或其子目录" : folder.name}
                onClick={() =>
                  setStack([...stack, { id: folder.id, name: folder.name }])
                }
              >
                <IconFolder className={styles.folderIcon} aria-hidden />
                <span className={styles.name}>{folder.name}</span>
                <IconChevronRight className={styles.enter} aria-hidden />
              </button>
            );
          })
        )}
      </div>

      <p className={styles.current}>
        目标位置：<strong>{current.name}</strong>
      </p>
    </Modal>
  );
}
