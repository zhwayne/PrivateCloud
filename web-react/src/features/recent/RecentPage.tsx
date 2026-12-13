import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Empty, Toast } from "@douyinfe/semi-ui";
import { IconClock, IconClose } from "@douyinfe/semi-icons";
import { getNode } from "@/api/drive";
import type { Node } from "@/api/types";
import { describe } from "@/api/client";
import { PageHeader } from "@/components/layout/PageHeader";
import { FileIcon } from "@/features/files/FileIcon";
import { PreviewDialog } from "@/features/files/PreviewDialog";
import { usePrefs } from "@/stores/prefs";
import { formatSmartTime } from "@/lib/format";
import styles from "./RecentPage.module.css";

/**
 * 最近访问。
 * 记录只保存在这台浏览器，不上传服务器；换设备或退出登录后自然清空。
 */
export function RecentPage() {
  const navigate = useNavigate();
  const recent = usePrefs((state) => state.recent);
  const touchRecent = usePrefs((state) => state.touchRecent);
  const clearRecent = usePrefs((state) => state.clearRecent);
  const [preview, setPreview] = useState<Node | null>(null);

  const open = async (id: string, kind: "file" | "folder") => {
    if (kind === "folder") {
      navigate(`/files/${id}`);
      return;
    }
    try {
      const node = await getNode(id);
      touchRecent({
        id: node.id,
        name: node.name,
        kind: "file",
        parent: node.parent_id,
      });
      setPreview(node);
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  return (
    <div className={styles.page}>
      <PageHeader
        left={
          <div className={styles.titleBlock}>
            <h1 className={styles.title}>最近访问</h1>
            <span className={styles.subtitle}>只记录在这台设备上的访问历史</span>
          </div>
        }
        actions={
          <Button
            theme="borderless"
            disabled={recent.length === 0}
            onClick={clearRecent}
          >
            清空记录
          </Button>
        }
      />
      <div className={styles.body}>
        {recent.length === 0 ? (
          <div className={styles.state}>
            <Empty
              image={<IconClock style={{ fontSize: 28 }} />}
              title="还没有访问记录"
              description="打开过的文件和文件夹会出现在这里。"
            />
          </div>
        ) : (
          <ul className={styles.list}>
            {recent.map((item) => (
              <li key={item.id} className={styles.row}>
                <button
                  type="button"
                  className={styles.main}
                  onClick={() => void open(item.id, item.kind)}
                >
                  <FileIcon name={item.name} kind={item.kind} size="sm" />
                  <span className={styles.name} title={item.name}>
                    {item.name}
                  </span>
                  <span className={styles.time}>{formatSmartTime(item.at / 1000)}</span>
                </button>
                <button
                  type="button"
                  className={styles.remove}
                  aria-label="从最近访问中移除"
                  onClick={() =>
                    usePrefs.setState({
                      recent: recent.filter((row) => row.id !== item.id),
                    })
                  }
                >
                  <IconClose />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <PreviewDialog
        node={preview}
        siblings={preview ? [preview] : []}
        onClose={() => setPreview(null)}
        onNavigate={(node) => setPreview(node)}
      />
    </div>
  );
}
