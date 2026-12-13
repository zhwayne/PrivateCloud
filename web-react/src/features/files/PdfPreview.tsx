import { useEffect, useRef, useState } from "react";
import { Button, Skeleton } from "@douyinfe/semi-ui";
import { IconChevronLeft, IconChevronRight } from "@douyinfe/semi-icons";
import * as pdfjs from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { PDFDocumentProxy } from "pdfjs-dist";
import * as drive from "@/api/drive";
import type { Node } from "@/api/types";
import styles from "./PdfPreview.module.css";

pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

/** 单文件 PDF 预览：按容器宽度渲染当前页，不一次性渲染全部页面。 */
export function PdfPreview({ node }: { node: Node }) {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const shell = useRef<HTMLDivElement | null>(null);
  const documentRef = useRef<PDFDocumentProxy | null>(null);
  const loadingRef = useRef<ReturnType<typeof pdfjs.getDocument> | null>(null);
  const [pages, setPages] = useState(0);
  const [page, setPage] = useState(1);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setError("");
    setPage(1);

    (async () => {
      try {
        const response = await fetch(drive.contentUrl(node.id), {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error("读取失败");
        const data = new Uint8Array(await response.arrayBuffer());
        const task = pdfjs.getDocument({ data, useSystemFonts: true });
        loadingRef.current = task;
        const pdf = await task.promise;
        if (cancelled) {
          void task.destroy();
          return;
        }
        documentRef.current = pdf;
        setPages(pdf.numPages);
      } catch {
        if (!cancelled) setError("无法读取这个 PDF 文件");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      controller.abort();
      documentRef.current = null;
      void loadingRef.current?.destroy();
      loadingRef.current = null;
    };
  }, [node.id]);

  useEffect(() => {
    const pdf = documentRef.current;
    const target = canvas.current;
    if (!pdf || !target) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;

    (async () => {
      const pdfPage = await pdf.getPage(page);
      if (cancelled) return;
      const base = pdfPage.getViewport({ scale: 1 });
      const width = Math.min(960, shell.current?.clientWidth ?? 900);
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const viewport = pdfPage.getViewport({ scale: (width / base.width) * ratio });
      const context = target.getContext("2d");
      if (!context) return;
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      target.style.width = `${Math.floor(viewport.width / ratio)}px`;
      target.style.height = `${Math.floor(viewport.height / ratio)}px`;
      const renderTask = pdfPage.render({ canvas: target, canvasContext: context, viewport });
      task = renderTask;
      try {
        await renderTask.promise;
      } catch {
        // 翻页或卸载时主动取消渲染，不视为错误。
      }
    })();

    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [page, pages, loading]);

  if (loading) {
    return <Skeleton placeholder={<Skeleton.Paragraph rows={12} />} loading />;
  }
  if (error) {
    return <p className={styles.error}>{error}</p>;
  }

  return (
    <div className={styles.wrapper} ref={shell}>
      <div className={styles.toolbar}>
        <Button
          size="small"
          icon={<IconChevronLeft aria-hidden />}
          disabled={page <= 1}
          onClick={() => setPage((current) => Math.max(1, current - 1))}
          aria-label="上一页"
        />
        <span className={styles.counter}>
          {page} / {pages}
        </span>
        <Button
          size="small"
          icon={<IconChevronRight aria-hidden />}
          disabled={page >= pages}
          onClick={() => setPage((current) => Math.min(pages, current + 1))}
          aria-label="下一页"
        />
      </div>
      <div className={styles.sheet}>
        <canvas ref={canvas} aria-label={`${node.name} 第 ${page} 页`} />
      </div>
    </div>
  );
}
