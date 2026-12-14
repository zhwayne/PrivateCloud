import { useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  IconHeartStroked,
  IconImage,
  IconPlayCircle,
  IconVideo,
} from "@douyinfe/semi-icons";
import type { Asset } from "@/api/types";
import { assetPreviewUrl } from "@/api/photos";
import { formatDayHeading } from "@/lib/date";
import styles from "./PhotoGrid.module.css";

const GAP = 6;
const PADDING = 16;
const HEADER = 54;

type GroupKey = string;

type Group = {
  key: GroupKey;
  time: Date | null;
  assets: Asset[];
};

type Props = {
  assets: Asset[];
  density: number;
  grouping: "taken" | "trashed" | "none";
  selecting: boolean;
  isSelected: (asset: Asset) => boolean;
  onOpen: (asset: Asset) => void;
  onToggle: (asset: Asset, event: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => void;
  onSelectDay: (from: number, to: number, on: boolean) => void;
  onSelectDayAssets: (assets: Asset[], on: boolean) => void;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  hasMore: boolean;
  onLoadMore: () => void;
  onActiveGroup?: (key: GroupKey | null) => void;
  /** 相册内拖拽改序；未提供时照片不可拖动。 */
  onReorder?: (fromId: string, toId: string) => void;
};

function assetTime(asset: Asset, grouping: Props["grouping"]): Date | null {
  if (grouping === "trashed") {
    return asset.trashed > 0 ? new Date(asset.trashed * 1000) : null;
  }
  const value = asset.taken ?? asset.adjusted_taken ?? null;
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dayKeyOf(date: Date) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(
    date.getDate(),
  ).padStart(2, "0")}`;
}

function groupAssets(assets: Asset[], grouping: Props["grouping"]): Group[] {
  if (grouping === "none") {
    return assets.length > 0
      ? [{ key: "all", time: null, assets }]
      : [];
  }
  const groups: Group[] = [];
  let current: Group | null = null;
  for (const asset of assets) {
    const time = assetTime(asset, grouping);
    const key = time ? dayKeyOf(time) : "unknown";
    if (!current || current.key !== key) {
      current = { key, time, assets: [] };
      groups.push(current);
    }
    current.assets.push(asset);
  }
  return groups;
}

function durationOf(asset: Asset): number | null {
  const value = asset.metadata?.duration;
  return typeof value === "number" && value > 0 ? value : null;
}

function PhotoTile({
  asset,
  size,
  selected,
  selecting,
  onOpen,
  onToggle,
  reorderable,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
  dropping,
  tabIndex = 0,
}: {
  asset: Asset;
  size: number;
  selected: boolean;
  selecting: boolean;
  onOpen: () => void;
  onToggle: (event: { shiftKey?: boolean; metaKey?: boolean; ctrlKey?: boolean }) => void;
  reorderable?: boolean;
  onDragStart?: (event: React.DragEvent) => void;
  onDragOver?: (event: React.DragEvent) => void;
  onDrop?: (event: React.DragEvent) => void;
  onDragEnd?: () => void;
  dropping?: boolean;
  tabIndex?: number;
}) {
  const [broken, setBroken] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const isVideo = asset.kind === "video";
  const isLive = asset.kind === "live";
  const duration = durationOf(asset);

  useEffect(() => {
    setBroken(false);
    setAttempt(0);
  }, [asset.id]);

  useEffect(() => {
    if (!broken) return;
    if (attempt >= 3) return;
    // 预览首次请求可能返回 202（仍在生成），短暂等待后用新参数重试。
    const timer = setTimeout(() => {
      setBroken(false);
      setAttempt((current) => current + 1);
    }, 1200 * (attempt + 1));
    return () => clearTimeout(timer);
  }, [broken, attempt]);

  return (
    <div
      className={styles.tile}
      style={{ width: size, height: size }}
      role="button"
      aria-pressed={selected}
      data-photo-tile
      aria-label={asset.caption || asset.id}
      tabIndex={tabIndex}
      data-selected={selected}
      data-selecting={selecting}
      data-selectable-id={asset.id}
      data-drop={dropping}
      draggable={reorderable}
      onDragStart={onDragStart}
      onDragEnd={onDragEnd}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onClick={(event) => {
        if (selecting) onToggle(event);
        else onOpen();
      }}
      onKeyDown={(event) => {
        // Enter 打开，空格切换选择；选择模式下 Enter 不打断当前批量操作。
        if (event.key === "Enter" && !selecting) {
          event.preventDefault();
          onOpen();
        } else if (event.key === " ") {
          event.preventDefault();
          onToggle(event);
        }
      }}
    >
      {broken ? (
        attempt >= 3 ? (
          <span className={styles.broken}>
            {isVideo ? <IconVideo /> : <IconImage />}
            <em>预览不可用</em>
          </span>
        ) : (
          <span className={styles.loading} aria-label="正在生成预览" />
        )
      ) : (
        <img
          className={styles.image}
          src={
            assetPreviewUrl(asset.id, 640) +
            (attempt > 0 ? `&retry=${attempt}` : "")
          }
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setBroken(true)}
        />
      )}

      <span
        className={styles.check}
        data-checked={selected}
        role="checkbox"
        aria-checked={selected}
        aria-label={selected ? "取消选择" : "选择照片"}
        onClick={(event) => {
          event.stopPropagation();
          onToggle(event);
        }}
      />

      {isLive ? <span className={styles.live}>实况</span> : null}
      {isVideo || isLive ? (
        <span className={styles.videoBadge}>
          <IconPlayCircle />
          {duration ? formatDurationShort(duration) : ""}
        </span>
      ) : null}
      {asset.favorite ? (
        <span className={styles.favorite} aria-label="已收藏">
          <IconHeartStroked />
        </span>
      ) : null}
    </div>
  );
}

function formatDurationShort(seconds: number) {
  const total = Math.round(seconds);
  const minutes = Math.floor(total / 60);
  return `${minutes}:${String(total % 60).padStart(2, "0")}`;
}

/**
 * 按日期分组、按行虚拟化的照片网格。
 * 虚拟单位是「日期标题 / 一行照片」，而不是整组：
 * 单日照片很多时也只挂载可视附近的 DOM，日期标题随滚动经过而非吸附，
 * 当前浏览日期由页面头部展示。
 */
export function PhotoGrid({
  assets,
  density,
  grouping,
  selecting,
  isSelected,
  onOpen,
  onToggle,
  onSelectDay,
  onSelectDayAssets,
  onReorder,
  scrollRef,
  hasMore,
  onLoadMore,
  onActiveGroup,
}: Props) {
  const draggingRef = useRef<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [keyboardTarget, setKeyboardTarget] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const groups = useMemo(
    () => groupAssets(assets, grouping),
    [assets, grouping],
  );
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(element);
    setWidth(element.clientWidth);
    return () => observer.disconnect();
  }, [scrollRef]);

  const columns = Math.max(
    1,
    Math.floor((width - PADDING * 2 + GAP) / (density + GAP)),
  );
  const tile =
    width > 0
      ? Math.max(
          density * 0.8,
          Math.floor((width - PADDING * 2 - GAP * (columns - 1)) / columns),
        )
      : density;
  const rowHeight = tile + GAP;

  type Row =
    | {
        type: "header";
        key: string;
        label: string;
        count: number;
        from: number;
        to: number;
        undated: boolean;
        assets: Asset[];
      }
    | { type: "tiles"; key: string; assets: Asset[] };

  const rows = useMemo(() => {
    const output: Row[] = [];
    for (const group of groups) {
      const from = group.time
        ? Math.floor(
            new Date(
              group.time.getFullYear(),
              group.time.getMonth(),
              group.time.getDate(),
            ).getTime() / 1000,
          )
        : 0;
      if (grouping !== "none") {
        output.push({
          type: "header",
          key: "h:" + group.key,
          label: formatDayHeading(group.key),
          count: group.assets.length,
          from,
          to: from + 86_400,
          undated: group.key === "unknown",
          assets: group.assets,
        });
      }
      for (let start = 0; start < group.assets.length; start += columns) {
        output.push({
          type: "tiles",
          key: group.key + ":" + start,
          assets: group.assets.slice(start, start + columns),
        });
      }
    }
    return output;
  }, [groups, columns, grouping]);

  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) =>
      rows[index]?.type === "header" ? HEADER : rowHeight,
    overscan: 4,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [columns, tile, virtualizer]);

  const items = virtualizer.getVirtualItems();
  // 虚拟列表包含视口上方的预加载行，日期跟随真正可见的首行。
  const first = items.find((row) => row.end > (virtualizer.scrollOffset ?? 0));
  const last = items[items.length - 1];

  const activeKey = useMemo(() => {
    if (!first || rows[first.index]?.type === "header") return null;
    for (let index = first.index; index >= 0; index--) {
      const row = rows[index];
      if (row?.type === "header") return row.key.slice(2);
    }
    return null;
  }, [first?.index, rows]);

  useEffect(() => {
    onActiveGroup?.(activeKey);
  }, [activeKey, onActiveGroup]);

  useEffect(() => {
    if (!hasMore) return;
    if (last && last.index >= rows.length - 3) onLoadMore();
  }, [hasMore, last?.index, rows.length, onLoadMore]);

  // 仅方向键请求允许滚动。分页追加会重建 rows，不能把视口拉回上一次点击的位置。
  useEffect(() => {
    if (!keyboardTarget) return;
    const tile = scrollRef.current?.querySelector<HTMLElement>(
      `[data-selectable-id="${CSS.escape(keyboardTarget)}"]`,
    );
    if (tile) {
      tile.focus({ preventScroll: true });
      setKeyboardTarget(null);
    } else if (!assets.some((asset) => asset.id === keyboardTarget)) {
      setKeyboardTarget(null);
    }
  }, [keyboardTarget, items, assets, scrollRef]);

  const moveFocus = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>(
      "[data-selectable-id]",
    );
    const id = target?.dataset.selectableId;
    if (!id) return;
    const index = assets.findIndex((asset) => asset.id === id);
    if (index < 0) return;
    const moves: Record<string, number> = {
      ArrowRight: index + 1,
      ArrowLeft: index - 1,
      ArrowDown: index + columns,
      ArrowUp: index - columns,
      Home: 0,
      End: assets.length - 1,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const bounded = Math.max(0, Math.min(assets.length - 1, next));
    const asset = assets[bounded];
    if (!asset) return;
    const rowIndex = rows.findIndex(
      (row) => row.type === "tiles" && row.assets.includes(asset),
    );
    if (rowIndex < 0) return;
    virtualizer.scrollToIndex(rowIndex, { align: "auto" });
    setKeyboardTarget(asset.id);
  };

  if (width === 0) return <div className={styles.measure} />;

  return (
    <div
      className={styles.canvas}
      style={{ height: virtualizer.getTotalSize() + PADDING }}
      role="group"
      aria-label="照片列表"
      onKeyDown={moveFocus}
      onFocusCapture={(event) => {
        const id = (event.target as HTMLElement).closest<HTMLElement>(
          "[data-selectable-id]",
        )?.dataset.selectableId;
        if (id) setFocusId(id);
      }}
    >
      {items.map((virtualRow) => {
        const row = rows[virtualRow.index];
        if (!row) return null;
        if (row.type === "header") {
          const allSelected = row.assets.every((asset) => isSelected(asset));
          return (
            <div
              key={row.key}
              className={styles.groupHeader}
              style={{ transform: `translateY(${virtualRow.start}px)` }}
            >
              <span className={styles.groupTitle}>{row.label}</span>
              <span className={styles.groupCount}>{row.count} 项</span>
              <button
                type="button"
                className={styles.groupSelect}
                onClick={() =>
                  row.undated
                    ? onSelectDayAssets(row.assets, !allSelected)
                    : onSelectDay(row.from, row.to, !allSelected)
                }
              >
                {allSelected ? "取消这一天" : "选择这一天"}
              </button>
            </div>
          );
        }
        return (
          <div
            key={row.key}
            className={styles.gridRow}
            style={{
              transform: `translateY(${virtualRow.start}px)`,
              gridTemplateColumns: `repeat(${columns}, ${tile}px)`,
              gap: GAP,
            }}
          >
            {row.assets.map((asset) => (
              <PhotoTile
                key={asset.id}
                asset={asset}
                size={tile}
                selected={isSelected(asset)}
                selecting={selecting}
                onOpen={() => onOpen(asset)}
                onToggle={(event) => onToggle(asset, event)}
                reorderable={Boolean(onReorder)}
                dropping={overId === asset.id && draggingId !== asset.id}
                tabIndex={
                  focusId === asset.id ||
                  (focusId === null && assets[0]?.id === asset.id)
                    ? 0
                    : -1
                }
                onDragStart={(event) => {
                  if (!onReorder) return;
                  draggingRef.current = asset.id;
                  setDraggingId(asset.id);
                  event.dataTransfer.effectAllowed = "move";
                  event.dataTransfer.setData("text/plain", asset.id);
                }}
                onDragOver={(event) => {
                  const from = draggingRef.current;
                  if (!onReorder || !from || from === asset.id) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (overId !== asset.id) setOverId(asset.id);
                }}
                onDrop={(event) => {
                  const from = draggingRef.current;
                  if (!onReorder || !from || from === asset.id) return;
                  event.preventDefault();
                  onReorder(from, asset.id);
                  draggingRef.current = null;
                  setDraggingId(null);
                  setOverId(null);
                }}
                onDragEnd={() => {
                  draggingRef.current = null;
                  setDraggingId(null);
                  setOverId(null);
                }}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}
