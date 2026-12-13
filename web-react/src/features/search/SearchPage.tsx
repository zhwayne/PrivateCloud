import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useInfiniteQuery } from "@tanstack/react-query";
import {
  Banner,
  Button,
  Empty,
  Modal,
  Skeleton,
  Toast,
} from "@douyinfe/semi-ui";
import { IconSearch } from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import * as drive from "@/api/drive";
import { listAssets } from "@/api/photos";
import type { Asset, Node } from "@/api/types";
import { PageHeader } from "@/components/layout/PageHeader";
import { usePrefs } from "@/stores/prefs";
import { useDebounced } from "@/lib/useDebounced";
import { formatBytes, formatSmartTime } from "@/lib/format";
import { FileIcon, isTimelineImportable } from "@/features/files/FileIcon";
import { PreviewDialog } from "@/features/files/PreviewDialog";
import { PhotoViewer } from "@/features/photos/PhotoViewer";
import { AssetThumb } from "@/features/photos/AssetThumb";
import { browserDownload, startDownload } from "@/stores/transfers";
import styles from "./SearchPage.module.css";

type Tab = "files" | "photos";

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const touchRecent = usePrefs((state) => state.touchRecent);
  const [input, setInput] = useState(params.get("q") ?? "");
  const [tab, setTab] = useState<Tab>("files");
  const [preview, setPreview] = useState<Node | null>(null);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [fileSelected, setFileSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const query = useDebounced(input.trim(), 260);

  useEffect(() => {
    const next = new URLSearchParams(params);
    if (query) next.set("q", query);
    else next.delete("q");
    setParams(next, { replace: true });
    // 只跟随输入值同步地址栏，避免 searchParams 对象变化造成循环。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  const files = useInfiniteQuery({
    queryKey: ["search-nodes", query],
    queryFn: ({ pageParam, signal }) =>
      drive.listNodes({ query, limit: 60, cursor: pageParam, signal }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: query.length > 0,
    staleTime: 20_000,
  });
  const photos = useInfiniteQuery({
    queryKey: ["search-assets", query],
    queryFn: ({ pageParam }) =>
      listAssets({ q: query }, { limit: 60, cursor: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: query.length > 0,
    staleTime: 20_000,
  });

  const fileItems = useMemo(
    () => files.data?.pages.flatMap((page) => page.items) ?? [],
    [files.data],
  );
  const photoItems = useMemo(
    () => photos.data?.pages.flatMap((page) => page.items) ?? [],
    [photos.data],
  );
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const selectedNodes = useMemo(
    () => fileItems.filter((node) => fileSelected.has(node.id)),
    [fileItems, fileSelected],
  );

  useEffect(() => {
    setFileSelected(new Set());
  }, [query]);

  const toggleFile = (id: string) => {
    setFileSelected((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const downloadSelected = async () => {
    if (selectedNodes.length === 0) return;
    if (selectedNodes.length > 10_000) {
      Toast.warning("一次最多下载 10000 项，请缩小搜索范围");
      return;
    }
    const single = selectedNodes.length === 1 && selectedNodes[0]!.kind === "file";
    const url = single
      ? drive.contentUrl(selectedNodes[0]!.id)
      : drive.exportUrl(selectedNodes.map((node) => node.id));
    const name = single
      ? selectedNodes[0]!.name
      : `PrivateCloud-搜索-${new Date().toISOString().slice(0, 10)}.zip`;
    const result = await startDownload(url, name, single ? selectedNodes[0]!.size ?? 0 : 0);
    if (result === "unsupported") {
      browserDownload(url, name);
      Toast.info("浏览器将直接下载，无法在传输面板显示进度");
    }
  };

  const trashSelected = () => {
    if (selectedNodes.length === 0) return;
    Modal.confirm({
      title: `将 ${selectedNodes.length} 项移到回收站？`,
      content: "结果可能来自不同目录；文件夹会连同内容一起移入回收站，仍可恢复。",
      okText: "移到回收站",
      cancelText: "取消",
      okButtonProps: { type: "danger" },
      onOk: async () => {
        setBusy(true);
        try {
          const result = await drive.batchNodes(
            selectedNodes.map((node) => ({
              node: node.id,
              revision: node.revision,
              action: "trash" as const,
            })),
          );
          const ok = result.items.filter((item) => item.status === 200).length;
          const failed = result.items.length - ok;
          if (failed > 0) Toast.warning(`已移入回收站 ${ok} 项，${failed} 项失败`);
          else Toast.success(`已将 ${ok} 项移到回收站`);
          setFileSelected(new Set());
          void files.refetch();
        } catch (error) {
          Toast.error(describe(error));
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const loadMore = () => {
    if (tab === "files" && files.hasNextPage && !files.isFetchingNextPage) {
      void files.fetchNextPage();
    }
    if (tab === "photos" && photos.hasNextPage && !photos.isFetchingNextPage) {
      void photos.fetchNextPage();
    }
  };

  const openNode = (node: Node) => {
    if (node.kind === "folder") {
      navigate(`/files/${node.id}`);
      return;
    }
    touchRecent({
      id: node.id,
      name: node.name,
      kind: "file",
      parent: node.parent_id,
    });
    setPreview(node);
  };

  const importToTimeline = async (node: Node) => {
    try {
      await drive.importToTimeline(node.id, node.revision, crypto.randomUUID());
      Toast.success("已加入照片时间轴");
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  return (
    <div className={styles.page}>
      <PageHeader
        actions={
          tab === "files" && fileItems.length > 0 ? (
            <div className={styles.selectionActions}>
              <span className={styles.selectedCount}>
                {fileSelected.size > 0
                  ? `已选 ${fileSelected.size} 项`
                  : "选择已加载结果"}
              </span>
              <Button
                theme="borderless"
                size="small"
                disabled={fileItems.length === 0}
                onClick={() =>
                  setFileSelected(
                    new Set(
                      fileSelected.size === fileItems.length
                        ? []
                        : fileItems.map((node) => node.id),
                    ),
                  )
                }
              >
                {fileSelected.size === fileItems.length ? "取消全选" : "全选已加载"}
              </Button>
              <Button
                theme="borderless"
                size="small"
                disabled={selectedNodes.length === 0}
                onClick={() => void downloadSelected()}
              >
                下载
              </Button>
              <Button
                theme="borderless"
                type="danger"
                size="small"
                disabled={selectedNodes.length === 0 || busy}
                onClick={trashSelected}
              >
                移到回收站
              </Button>
            </div>
          ) : undefined
        }
        left={
          <div className={styles.searchBox}>
            <IconSearch className={styles.searchIcon} />
            <input
              autoFocus
              value={input}
              onChange={(event) => setInput(event.target.value)}
              placeholder="搜索文件和照片"
              aria-label="搜索文件和照片"
            />
            {input ? (
              <button
                type="button"
                className={styles.clear}
                onClick={() => setInput("")}
                aria-label="清空搜索"
              >
                ×
              </button>
            ) : null}
          </div>
        }
      />

      <div
        className={styles.body}
        ref={scrollRef}
        onScroll={(event) => {
          const element = event.currentTarget;
          if (
            element.scrollHeight - element.scrollTop - element.clientHeight <
            400
          ) {
            loadMore();
          }
        }}
      >
        <div className={styles.tabs} role="tablist" aria-label="搜索范围">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "files"}
            data-active={tab === "files"}
            onClick={() => setTab("files")}
          >
            文件
            {query && files.data ? (
              <span className={styles.count}>{fileItems.length}</span>
            ) : null}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "photos"}
            data-active={tab === "photos"}
            onClick={() => setTab("photos")}
          >
            照片
            {query && photos.data ? (
              <span className={styles.count}>{photoItems.length}</span>
            ) : null}
          </button>
        </div>

        {!query ? (
          <div className={styles.state}>
            <Empty
              image={<IconSearch style={{ fontSize: 30 }} />}
              title="搜索全部文件和照片"
              description="文件名、相册说明与照片说明都可以搜索。输入关键词开始。"
            />
          </div>
        ) : tab === "files" ? (
          files.isError ? (
            <div className={styles.state}>
              <Banner
                type="danger"
                description={describe(files.error)}
                closeIcon={null}
              />
              <Button onClick={() => void files.refetch()}>重试</Button>
            </div>
          ) : files.isPending ? (
            <div className={styles.skeleton}>
              <Skeleton placeholder={<Skeleton.Paragraph rows={8} />} loading />
            </div>
          ) : fileItems.length === 0 ? (
            <div className={styles.state}>
              <Empty
                title="没有找到匹配的文件"
                description={`没有文件名包含「${query}」的文件。可以试试更短的关键词。`}
              />
            </div>
          ) : (
            <div className={styles.fileList}>
              {fileItems.map((node) => (
                <div
                  key={node.id}
                  className={styles.fileRow}
                  data-selected={fileSelected.has(node.id)}
                >
                  <input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={fileSelected.has(node.id)}
                    onChange={() => toggleFile(node.id)}
                    aria-label={`选择 ${node.name}`}
                  />
                  <button
                    type="button"
                    className={styles.fileOpen}
                    onClick={() => openNode(node)}
                  >
                    <FileIcon name={node.name} kind={node.kind} size="sm" />
                    <span className={styles.fileName} title={node.name}>
                      {node.name}
                    </span>
                    <span className={styles.fileMeta}>
                      {node.kind === "folder" ? "文件夹" : formatBytes(node.size)}
                    </span>
                    <span className={styles.fileTime}>
                      {formatSmartTime(node.created_at)}
                    </span>
                  </button>
                  {node.kind === "file" && isTimelineImportable(node.name) ? (
                    <button
                      type="button"
                      className={styles.rowAction}
                      onClick={() => void importToTimeline(node)}
                    >
                      加入时间轴
                    </button>
                  ) : null}
                </div>
              ))}
              {files.isFetchingNextPage ? (
                <p className={styles.more}>正在加载更多结果…</p>
              ) : null}
            </div>
          )
        ) : photos.isError ? (
          <div className={styles.state}>
            <Banner
              type="danger"
              description={describe(photos.error)}
              closeIcon={null}
            />
            <Button onClick={() => void photos.refetch()}>重试</Button>
          </div>
        ) : photos.isPending ? (
          <div className={styles.photoSkeleton}>
            {Array.from({ length: 18 }).map((_, index) => (
              <Skeleton.Image
                key={index}
                style={{ width: 128, height: 128, borderRadius: 4 }}
              />
            ))}
          </div>
        ) : photoItems.length === 0 ? (
          <div className={styles.state}>
            <Empty
              title="没有找到匹配的照片"
              description={`没有文件名或说明包含「${query}」的照片。`}
            />
          </div>
        ) : (
          <>
          <div className={styles.photoGrid}>
            {photoItems.map((asset, index) => (
              <button
                key={asset.id}
                type="button"
                className={styles.photo}
                onClick={() => setViewerIndex(index)}
                aria-label={asset.caption || "照片"}
              >
                <AssetThumb assetId={asset.id} size={320} />
              </button>
            ))}
          </div>
          {photos.isFetchingNextPage ? (
            <p className={styles.more}>正在加载更多结果…</p>
          ) : null}
          </>
        )}
      </div>

      <PreviewDialog
        node={preview}
        siblings={preview ? [preview] : []}
        onClose={() => setPreview(null)}
        onNavigate={(node) => setPreview(node)}
      />

      {viewerIndex !== null && photoItems[viewerIndex] ? (
        <PhotoViewer
          assets={photoItems as Asset[]}
          index={viewerIndex}
          trashMode={false}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      ) : null}
    </div>
  );
}
