import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  Banner,
  Button,
  Dropdown,
  Empty,
  Modal,
  Skeleton,
  Toast,
} from "@douyinfe/semi-ui";
import {
  IconArchive,
  IconCalendar,
  IconDelete,
  IconDownload,
  IconFilter,
  IconFolder,
  IconGridView,
  IconHeartStroked,
  IconMore,
  IconRefresh,
  IconUndo,
  IconUpload,
} from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import {
  listAssets,
  photoActions,
  photoUsage,
  selectionStats,
  type AssetScope,
  type PhotoAction,
} from "@/api/photos";
import type { Asset, Collection } from "@/api/types";
import { queryKeys } from "@/app/queryKeys";
import { PageHeader } from "@/components/layout/PageHeader";
import { usePrefs } from "@/stores/prefs";
import { useTransfers } from "@/stores/transfers";
import { wholeSelection } from "@/lib/selection";
import { formatDayHeading, seekKeyForDay } from "@/lib/date";
import { formatBytes } from "@/lib/format";
import { PhotoGrid } from "./PhotoGrid";
import { MarqueeOverlay, useMarquee } from "@/components/ui/useMarquee";
import { PhotoViewer } from "./PhotoViewer";
import { FilterSheet, type PhotoFilters } from "./FilterSheet";
import { DateJumpDialog } from "./DateJumpDialog";
import { AlbumPickerDialog } from "./AlbumPickerDialog";
import { resetSelectionAnchor, usePhotoSelection } from "./usePhotoSelection";
import styles from "./PhotosPage.module.css";

export type PhotoMode = "library" | "favorites" | "archive" | "hidden" | "trash";

const DENSITIES = [
  { value: 120, label: "小" },
  { value: 160, label: "中" },
  { value: 200, label: "大" },
  { value: 248, label: "超大" },
];

const TITLES: Record<PhotoMode, string> = {
  library: "照片",
  favorites: "收藏",
  archive: "归档",
  hidden: "已隐藏",
  trash: "照片回收站",
};

function buildScope(mode: PhotoMode, filters: PhotoFilters): AssetScope {
  const scope: AssetScope = { ...filters };
  if (mode === "favorites") scope.favorite = true;
  if (mode === "archive") scope.archived = true;
  if (mode === "hidden") scope.hidden = true;
  if (mode === "trash") {
    scope.trash = true;
    scope.favorite = undefined;
    scope.archived = undefined;
  }
  return scope;
}

function sortAsc(scope: AssetScope): AssetScope {
  return { ...scope, sort: "asc" };
}

type AlbumTarget = { kind: "bulk" } | { kind: "single"; asset: Asset } | null;

export function PhotosPage({ mode }: { mode: PhotoMode }) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const uploadInput = useRef<HTMLInputElement | null>(null);
  const densityIndex = usePrefs((state) => state.photoDensity);
  const setDensityIndex = usePrefs((state) => state.setPhotoDensity);
  const density = DENSITIES[densityIndex]?.value ?? 160;
  const addFiles = useTransfers((state) => state.addFiles);

  const [filters, setFilters] = useState<PhotoFilters>({});
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [jumpOpen, setJumpOpen] = useState(false);
  const [seek, setSeek] = useState("");
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [albumTarget, setAlbumTarget] = useState<AlbumTarget>(null);
  const [albumBusy, setAlbumBusy] = useState(false);
  const [activeGroup, setActiveGroup] = useState<string | null>(null);

  const scope = useMemo(() => buildScope(mode, filters), [mode, filters]);
  const scopeKey = JSON.stringify(scope);
  const selection = usePhotoSelection(scope, scopeKey);
  // 命令面板通过事件请求当前图库进入现有的服务端范围选择流程。
  useEffect(() => {
    const startSelection = () => selection.setSelecting(true);
    window.addEventListener("privatecloud:select-photos", startSelection);
    return () => window.removeEventListener("privatecloud:select-photos", startSelection);
  }, [selection.setSelecting]);
  const filtered = Object.values(filters).some(Boolean);
  const timeGrouped = mode !== "trash";

  const main = useInfiniteQuery({
    queryKey: [...queryKeys.assets(scope), "seek", seek],
    queryFn: ({ pageParam }) =>
      listAssets(scope, {
        cursor: pageParam,
        limit: 200,
        seek: pageParam ? undefined : seek || undefined,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  const mainAssets = useMemo(
    () => main.data?.pages.flatMap((page) => page.items) ?? [],
    [main.data],
  );
  const firstKey = mainAssets[0]?.order_key ?? "";

  // 从历史日期跳转后，向上滚动仍能回到较新的照片。
  const newer = useInfiniteQuery({
    queryKey: [...queryKeys.assets(sortAsc(scope)), "newer", seek, firstKey],
    queryFn: ({ pageParam }) =>
      listAssets(sortAsc(scope), {
        cursor: pageParam,
        limit: 150,
        seek: pageParam ? undefined : firstKey,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
    enabled: Boolean(seek && firstKey),
  });

  const assets = useMemo(() => {
    const newerAssets =
      newer.data?.pages.flatMap((page) => page.items).slice().reverse() ?? [];
    const seen = new Set<string>();
    const merged: Asset[] = [];
    for (const asset of [...newerAssets, ...mainAssets]) {
      if (seen.has(asset.id)) continue;
      seen.add(asset.id);
      merged.push(asset);
    }
    return merged;
  }, [mainAssets, newer.data]);

  const selectAssets = selection.selectAssets;
  const handleMarquee = useCallback(
    (ids: string[], additive: boolean) => {
      selectAssets(ids, additive);
    },
    [selectAssets],
  );
  const marqueeRect = useMarquee({
    containerRef: scrollRef,
    enabled:
      viewerIndex === null &&
      albumTarget === null &&
      !filtersOpen &&
      !jumpOpen,
    onSelect: handleMarquee,
  });

  const usage = useQuery({
    queryKey: queryKeys.photoUsage,
    queryFn: photoUsage,
    staleTime: 60_000,
  });

  useEffect(() => {
    setFilters({});
    setSeek("");
    setViewerIndex(null);
    resetSelectionAnchor();
  }, [mode]);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 });
  }, [seek]);

  const loadMore = useCallback(() => {
    if (main.hasNextPage && !main.isFetchingNextPage) void main.fetchNextPage();
  }, [main]);

  const loadNewer = useCallback(() => {
    if (seek && newer.hasNextPage && !newer.isFetchingNextPage) {
      void newer.fetchNextPage();
    }
  }, [newer, seek]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (element && element.scrollTop < 320) loadNewer();
  };

  const upload = (files: FileList | File[]) => {
    const chosen = Array.from(files);
    if (chosen.length === 0) return;
    addFiles(chosen, "", true);
    Toast.success(`已加入 ${chosen.length} 个上传任务`);
  };

  const act = async (
    action: PhotoAction,
    extra: Parameters<typeof selection.execute>[1],
    verb: string,
  ) => {
    try {
      const result = await selection.execute(action, extra);
      Toast.success(`${verb} ${result.count} 项`);
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const confirmTrashSelection = () => {
    const count = selection.count;
    Modal.confirm({
      title: `将${count ? ` ${count} ` : "所选"}项照片移到回收站？`,
      content: "照片会从时间轴和相册视图中隐藏，可以随时恢复。",
      okText: "移到回收站",
      cancelText: "取消",
      okButtonProps: { type: "danger" },
      onOk: () => act("trash", undefined, "已移到回收站"),
    });
  };

  const confirmPurgeSelection = () => {
    const count = selection.count;
    Modal.confirm({
      title: `永久删除${count ? ` ${count} ` : "所选"}项照片？`,
      content: "全部版本和原件引用都会被清除，无法恢复。",
      okText: "永久删除",
      cancelText: "取消",
      okButtonProps: { type: "danger" },
      onOk: () => act("purge", undefined, "已永久删除"),
    });
  };

  const restoreAll = async () => {
    try {
      const total = await selectionStats(scope, wholeSelection());
      if (total.count === 0) {
        Toast.info("回收站是空的");
        return;
      }
      Modal.confirm({
        title: `恢复回收站中的 ${total.count} 项照片？`,
        content: `共 ${formatBytes(total.bytes ?? 0)}。恢复后重新出现在时间轴和仍然存在的相册中。`,
        okText: "全部恢复",
        cancelText: "取消",
        onOk: async () => {
          try {
            const result = await selection.executeAll("restore");
            Toast.success(`已恢复 ${result.count} 项`);
          } catch (error) {
            Toast.error(describe(error));
          }
        },
      });
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const emptyTrash = async () => {
    try {
      const total = await selectionStats(scope, wholeSelection());
      if (total.count === 0) {
        Toast.info("回收站是空的");
        return;
      }
      Modal.confirm({
        title: `永久删除回收站中的 ${total.count} 项照片？`,
        content: `共 ${formatBytes(total.bytes ?? 0)}。此操作不可撤销，也无法从手机备份恢复本站已永久删除的变更。`,
        okText: "永久删除",
        cancelText: "取消",
        okButtonProps: { type: "danger" },
        onOk: async () => {
          try {
            const result = await selection.executeAll("purge");
            Toast.success(`已永久删除 ${result.count} 项`);
          } catch (error) {
            Toast.error(describe(error));
          }
        },
      });
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const createAlbum = async (title: string) => {
    setAlbumBusy(true);
    try {
      if (albumTarget?.kind === "single") {
        await photoActions({
          action: "create_album",
          title,
          items: [
            {
              id: albumTarget.asset.id,
              revision: albumTarget.asset.revision,
            },
          ],
        });
        Toast.success("已创建相册并加入照片");
      } else {
        const result = await selection.execute("create_album", { title });
        Toast.success(`已创建相册并加入 ${result.count} 项`);
      }
      setAlbumTarget(null);
    } catch (error) {
      Toast.error(describe(error));
    } finally {
      setAlbumBusy(false);
    }
  };

  const pickAlbum = async (album: Collection) => {
    setAlbumBusy(true);
    try {
      if (albumTarget?.kind === "single") {
        await photoActions({
          action: "add",
          album: album.id,
          revision: album.revision,
          items: [
            { id: albumTarget.asset.id, revision: albumTarget.asset.revision },
          ],
        });
        Toast.success(`已加入「${album.title}」`);
      } else {
        const result = await selection.execute("add", {
          target: album.id,
          target_revision: album.revision,
        });
        Toast.success(`已加入「${album.title}」${result.count} 项`);
      }
      setAlbumTarget(null);
    } catch (error) {
      Toast.error(describe(error));
    } finally {
      setAlbumBusy(false);
    }
  };

  const dialogOpen = () =>
    Boolean(
      document.querySelector(".semi-modal-content, .semi-sidesheet-inner"),
    );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']"))
        return;
      if (dialogOpen()) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        selection.selectAll();
        return;
      }
      if (event.key === "Escape") {
        if (selection.selecting) selection.reset();
        return;
      }
      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        selection.selecting &&
        (selection.count ?? 0) > 0
      ) {
        event.preventDefault();
        if (mode === "trash") confirmPurgeSelection();
        else confirmTrashSelection();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const title = TITLES[mode];
  const countLabel =
    selection.count === null ? "已选 …" : `已选 ${selection.count} 项`;

  const densityMenu = (
    <Dropdown.Menu>
      {DENSITIES.map((option, index) => (
        <Dropdown.Item
          key={option.value}
          active={densityIndex === index}
          onClick={() => setDensityIndex(index)}
        >
          缩略图 {option.label}
        </Dropdown.Item>
      ))}
    </Dropdown.Menu>
  );

  const moreMenu = (
    <Dropdown.Menu>
      <Dropdown.Item onClick={() => selection.selectAll()}>全选</Dropdown.Item>
      <Dropdown.Item onClick={() => selection.invert()}>反向选择</Dropdown.Item>
      <Dropdown.Divider />
      <Dropdown.Item onClick={() => void act("unfavorite", undefined, "已取消收藏")}>
        取消收藏
      </Dropdown.Item>
      {mode === "archive" ? (
        <Dropdown.Item onClick={() => void act("unarchive", undefined, "已取消归档")}>
          取消归档
        </Dropdown.Item>
      ) : (
        <Dropdown.Item onClick={() => void act("archive", undefined, "已归档")}>
          归档
        </Dropdown.Item>
      )}
      <Dropdown.Item onClick={() => void act("hide", undefined, "已隐藏")}>
        隐藏
      </Dropdown.Item>
      <Dropdown.Item onClick={() => void act("unhide", undefined, "已取消隐藏")}>
        取消隐藏
      </Dropdown.Item>
      <Dropdown.Divider />
      <Dropdown.Item onClick={() => selection.reset()}>清除选择</Dropdown.Item>
    </Dropdown.Menu>
  );

  const selectionActions = (
    <div className={styles.actionGroup}>
      {mode !== "trash" ? (
        <Button
          theme="borderless"
          icon={<IconDownload aria-hidden />}
          disabled={(selection.count ?? 0) === 0}
          onClick={() => void selection.exportSelection()}
        >
          <span className={styles.actionText}>下载</span>
        </Button>
      ) : null}
      {mode === "trash" ? (
        <>
          <Button
            theme="borderless"
            icon={<IconUndo aria-hidden />}
            disabled={(selection.count ?? 0) === 0}
            onClick={() => void act("restore", undefined, "已恢复")}
          >
            <span className={styles.actionText}>恢复</span>
          </Button>
          <Button
            theme="borderless"
            type="danger"
            icon={<IconDelete aria-hidden />}
            disabled={(selection.count ?? 0) === 0}
            onClick={confirmPurgeSelection}
          >
            <span className={styles.actionText}>永久删除</span>
          </Button>
        </>
      ) : (
        <>
          <Button
            theme="borderless"
            icon={<IconFolder aria-hidden />}
            disabled={(selection.count ?? 0) === 0}
            onClick={() => setAlbumTarget({ kind: "bulk" })}
          >
            <span className={styles.actionText}>添加到相册</span>
          </Button>
          <Button
            theme="borderless"
            icon={<IconHeartStroked aria-hidden />}
            aria-label={mode === "favorites" ? "取消收藏" : "收藏"}
            title={mode === "favorites" ? "取消收藏" : "收藏"}
            disabled={(selection.count ?? 0) === 0}
            onClick={() =>
              void act(
                mode === "favorites" ? "unfavorite" : "favorite",
                undefined,
                mode === "favorites" ? "已取消收藏" : "已收藏",
              )
            }
          />
          <Button
            theme="borderless"
            icon={<IconArchive aria-hidden />}
            aria-label={mode === "archive" ? "取消归档" : "归档"}
            title={mode === "archive" ? "取消归档" : "归档"}
            disabled={(selection.count ?? 0) === 0}
            onClick={() =>
              void act(
                mode === "archive" ? "unarchive" : "archive",
                undefined,
                mode === "archive" ? "已取消归档" : "已归档",
              )
            }
          />
          <Button
            theme="borderless"
            type="danger"
            icon={<IconDelete aria-hidden />}
            disabled={(selection.count ?? 0) === 0}
            onClick={confirmTrashSelection}
          >
            <span className={styles.actionText}>删除</span>
          </Button>
        </>
      )}
      <Dropdown trigger="click" position="bottomRight" render={moreMenu}>
        <Button theme="borderless" icon={<IconMore aria-hidden />} aria-label="更多操作" />
      </Dropdown>
    </div>
  );

  const browseActions = (
    <div className={styles.actionGroup}>
      {mode === "library" ? (
        <Button
          theme="solid"
          type="primary"
          icon={<IconUpload aria-hidden />}
          onClick={() => uploadInput.current?.click()}
        >
          <span className={styles.actionText}>上传</span>
        </Button>
      ) : null}
      {mode === "trash" ? (
        <>
          <Button theme="borderless" onClick={() => void restoreAll()}>
            恢复全部
          </Button>
          <Button
            theme="borderless"
            type="danger"
            onClick={() => void emptyTrash()}
          >
            清空回收站
          </Button>
        </>
      ) : null}
      <Dropdown trigger="click" position="bottomRight" render={densityMenu}>
        <Button
          theme="borderless"
          icon={<IconGridView aria-hidden />}
          aria-label="缩略图大小"
          title="缩略图大小"
        />
      </Dropdown>
      <Button
        theme="borderless"
        icon={<IconFilter aria-hidden />}
        aria-label="筛选"
        title="筛选"
        className={filtered ? styles.filterActive : undefined}
        onClick={() => setFiltersOpen(true)}
      />
      {timeGrouped ? (
        <Button
          theme="borderless"
          icon={<IconCalendar aria-hidden />}
          aria-label="跳转到日期"
          title="跳转到日期"
          onClick={() => setJumpOpen(true)}
        />
      ) : null}
      <Button theme="borderless" onClick={() => selection.setSelecting(true)}>
        选择
      </Button>
    </div>
  );

  const emptyText =
    mode === "trash"
      ? ["回收站是空的", "删除的照片会先出现在这里，可以恢复。"]
      : mode === "hidden"
        ? ["没有隐藏的照片", "在照片详情或批量操作中隐藏的内容会出现在这里。"]
        : mode === "archive"
          ? ["没有归档的照片", "归档后的照片不会出现在时间轴，但仍保留在相册中。"]
          : mode === "favorites"
            ? ["还没有收藏", "在照片上点击心形即可收藏。"]
            : ["还没有照片", "上传照片，或让 iPhone 客户端完成一次备份。"];

  return (
    <div className={styles.page}>
      <PageHeader
        left={
          selection.selecting ? (
            <div className={styles.selectionInfo}>
              <span className={styles.selectionCount}>{countLabel}</span>
              <button
                type="button"
                className={styles.clearSelection}
                onClick={() => selection.reset()}
              >
                取消选择
              </button>
            </div>
          ) : (
            <div className={styles.titleBlock}>
              <h1 className={styles.title}>{title}</h1>
              {activeGroup ? (
                <span className={styles.subtitle}>
                  {formatDayHeading(activeGroup)}
                </span>
              ) : null}
            </div>
          )
        }
        actions={selection.selecting ? selectionActions : browseActions}
        toolbar={
          mode === "trash" ? (
            <div className={styles.trashTabs} role="tablist" aria-label="回收站类型">
              <Link to="/trash" className={styles.trashTab} role="tab">
                文件
              </Link>
              <Link
                to="/photos/trash"
                className={styles.trashTab}
                data-active="true"
                role="tab"
              >
                照片
              </Link>
            </div>
          ) : undefined
        }
      />

      <div
        className={styles.body}
        ref={scrollRef}
        onScroll={onScroll}
        data-testid="photo-scroll"
      >
        {selection.error ? (
          <div className={styles.inlineError}>
            <Banner type="danger" description={selection.error} closeIcon={null} />
          </div>
        ) : null}
        {main.isError ? (
          <div className={styles.state}>
            <Banner
              type="danger"
              description={describe(main.error)}
              closeIcon={null}
            />
            <Button
              icon={<IconRefresh aria-hidden />}
              onClick={() => void main.refetch()}
            >
              重试
            </Button>
          </div>
        ) : main.isPending ? (
          <div className={styles.skeletonGrid}>
            {Array.from({ length: 18 }).map((_, index) => (
              <Skeleton.Image
                key={index}
                style={{
                  width: density,
                  height: density,
                  borderRadius: 4,
                }}
              />
            ))}
          </div>
        ) : assets.length === 0 ? (
          <div className={styles.state}>
            <Empty title={emptyText[0]} description={emptyText[1]}>
              {mode === "library" ? (
                <Button
                  theme="solid"
                  type="primary"
                  icon={<IconUpload aria-hidden />}
                  onClick={() => uploadInput.current?.click()}
                >
                  上传照片
                </Button>
              ) : null}
            </Empty>
          </div>
        ) : (
          <>
            {seek && newer.isFetchingNextPage ? (
              <div className={styles.newerLoading}>正在加载较新的照片…</div>
            ) : null}
            <PhotoGrid
              assets={assets}
              density={density}
              grouping={timeGrouped ? "taken" : "trashed"}
              selecting={selection.selecting}
              isSelected={(asset) => selection.has(asset)}
              onOpen={(asset) => {
                const index = assets.findIndex((item) => item.id === asset.id);
                if (index >= 0) setViewerIndex(index);
              }}
              onToggle={(asset, event) => selection.toggle(asset, event)}
              onSelectDay={selection.selectDay}
              onSelectDayAssets={selection.selectDayAssets}
              scrollRef={scrollRef}
              hasMore={main.hasNextPage}
              onLoadMore={loadMore}
              onActiveGroup={setActiveGroup}
            />
          </>
        )}
      </div>

      <MarqueeOverlay rect={marqueeRect} />

      <input
        ref={uploadInput}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        onChange={(event) => {
          if (event.target.files) upload(event.target.files);
          event.target.value = "";
        }}
      />

      {viewerIndex !== null && assets[viewerIndex] ? (
        <PhotoViewer
          assets={assets}
          index={viewerIndex}
          trashMode={mode === "trash"}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
          onAddToAlbum={(asset) =>
            setAlbumTarget({ kind: "single", asset })
          }
        />
      ) : null}

      <FilterSheet
        visible={filtersOpen}
        value={filters}
        usage={usage.data?.items ?? []}
        allowArchived={mode === "library"}
        onClose={() => setFiltersOpen(false)}
        onApply={(next) => {
          setFilters(next);
          setFiltersOpen(false);
        }}
      />

      <DateJumpDialog
        visible={jumpOpen}
        hasSeek={Boolean(seek)}
        onClose={() => setJumpOpen(false)}
        onJump={(date) => setSeek(seekKeyForDay(date))}
        onLatest={() => setSeek("")}
      />

      <AlbumPickerDialog
        visible={albumTarget !== null}
        busy={albumBusy}
        onClose={() => setAlbumTarget(null)}
        onPick={(album) => void pickAlbum(album)}
        onCreate={(title) => void createAlbum(title)}
      />
    </div>
  );
}
