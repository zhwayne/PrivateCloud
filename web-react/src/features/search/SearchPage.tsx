import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Banner, Button, Empty, Skeleton, Toast } from "@douyinfe/semi-ui";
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
                  role="button"
                  tabIndex={0}
                  onClick={() => openNode(node)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") openNode(node);
                  }}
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
                  {node.kind === "file" && isTimelineImportable(node.name) ? (
                    <button
                      type="button"
                      className={styles.rowAction}
                      onClick={(event) => {
                        event.stopPropagation();
                        void importToTimeline(node);
                      }}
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
