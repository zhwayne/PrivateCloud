import { lazy, Suspense, useEffect, useState } from "react";
import { Banner, Button, Modal, Skeleton, Toast } from "@douyinfe/semi-ui";
import {
  IconChevronLeft,
  IconChevronRight,
  IconDownload,
} from "@douyinfe/semi-icons";
import * as drive from "@/api/drive";
import { browserDownload, startDownload } from "@/stores/transfers";
import type { Node } from "@/api/types";
import { formatBytes, formatDateTime } from "@/lib/format";
import {
  extensionOf,
  isPreviewableImage,
  isPreviewablePdf,
  isPreviewableText,
  isPreviewableVideo,
} from "./FileIcon";
const PdfPreview = lazy(() =>
  import("./PdfPreview").then((module) => ({ default: module.PdfPreview })),
);
import styles from "./PreviewDialog.module.css";

type Props = {
  node: Node | null;
  siblings: Node[];
  onClose: () => void;
  onNavigate: (node: Node) => void;
};

function TextPreview({ node }: { node: Node }) {
  const [text, setText] = useState<string | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    setText(null);
    setError("");
    if ((node.size ?? 0) > 2 * 1024 * 1024) {
      setError("文本超过 2 MB，请下载后查看");
      return;
    }
    let active = true;
    fetch(drive.contentUrl(node.id), { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("读取失败");
        return response.text();
      })
      .then((value) => {
        if (active) setText(value);
      })
      .catch(() => {
        if (active) setError("无法读取文本内容");
      });
    return () => {
      active = false;
    };
  }, [node.id, node.size]);

  if (error) return <Banner type="warning" description={error} closeIcon={null} />;
  if (text === null) return <Skeleton placeholder={<Skeleton.Paragraph rows={10} />} loading />;
  return <pre className={styles.text}>{text}</pre>;
}

/** 单文件预览：优先使用服务端派生的展示副本，原件只在下载时读取。 */
export function PreviewDialog({ node, siblings, onClose, onNavigate }: Props) {
  const index = node ? siblings.findIndex((item) => item.id === node.id) : -1;
  const previous = index > 0 ? siblings[index - 1] : undefined;
  const next = index >= 0 && index < siblings.length - 1 ? siblings[index + 1] : undefined;

  useEffect(() => {
    if (!node) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === "ArrowLeft" && previous) onNavigate(previous);
      if (event.key === "ArrowRight" && next) onNavigate(next);
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [node, previous, next, onNavigate]);

  if (!node) return null;
  const download = async () => {
    const url = drive.contentUrl(node.id);
    const result = await startDownload(url, node.name, node.size ?? 0);
    if (result === "unsupported") {
      browserDownload(url, node.name);
      Toast.info("浏览器将直接下载，无法在传输面板显示进度");
    }
  };

  return (
    <Modal
      visible={Boolean(node)}
      onCancel={onClose}
      footer={null}
      closable
      width="min(1080px, 92vw)"
      className={styles.modal}
      title={null}
    >
      <div className={styles.header}>
        <div className={styles.meta}>
          <h2 className={styles.name} title={node.name}>
            {node.name}
          </h2>
          <p className={styles.sub}>
            {formatBytes(node.size)} · {formatDateTime(node.created_at)}
            {node.parent_id ? "" : ""}
          </p>
        </div>
        <div className={styles.actions}>
          <Button icon={<IconDownload aria-hidden />} onClick={() => void download()}>
            下载
          </Button>
        </div>
      </div>

      <div
        className={styles.body}
        data-pdf={isPreviewablePdf(node.name) ? "true" : undefined}
      >
        {previous ? (
          <button
            type="button"
            className={styles.navButton}
            data-side="left"
            onClick={() => onNavigate(previous)}
            aria-label="上一个文件"
          >
            <IconChevronLeft />
          </button>
        ) : null}

        {isPreviewableImage(node.name) ? (
          <img
            className={styles.image}
            src={drive.previewUrl(node.id)}
            alt={node.name}
          />
        ) : isPreviewableVideo(node.name) ? (
          <video
            className={styles.video}
            src={drive.contentUrl(node.id)}
            controls
            autoPlay
            playsInline
          />
        ) : isPreviewablePdf(node.name) ? (
          <Suspense
            fallback={
              <Skeleton placeholder={<Skeleton.Paragraph rows={8} />} loading />
            }
          >
            <PdfPreview node={node} />
          </Suspense>
        ) : isPreviewableText(node.name) ? (
          <TextPreview node={node} />
        ) : (
          <div className={styles.unsupported}>
            <p className={styles.unsupportedTitle}>
              暂不支持在浏览器中预览 {extensionOf(node.name) || "该格式"}
            </p>
            <p className={styles.unsupportedText}>
              可以下载原件后用本机应用打开。
            </p>
            <Button theme="solid" type="primary" icon={<IconDownload aria-hidden />} onClick={() => void download()}>
              下载原件
            </Button>
          </div>
        )}

        {next ? (
          <button
            type="button"
            className={styles.navButton}
            data-side="right"
            onClick={() => onNavigate(next)}
            aria-label="下一个文件"
          >
            <IconChevronRight />
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
