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

const GAP = 4;
const PADDING = 16;
const HEADER = 46;
const GROUP_GAP = 18;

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
      role="option"
      aria-selected={selected}
      aria-label={asset.caption || asset.id}
      tabIndex={0}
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
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (selecting) onToggle(event);
          else onOpen();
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
 * 按日期分组的虚拟照片网格。
 * 以「组」为虚拟单位，组内渲染固定列数；组标题在组范围内吸附，
 * 滚动时当前日期由页面浮层继续展示。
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
  const groups = useMemo(
    () => groupAssets(assets, grouping),
    [assets, grouping],
  );
  const [width, setWidth] = useState(0);
  const measured = useRef<Element | null>(null);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    measured.current = element;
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
  const groupHeight = (group: Group) =>
    HEADER + Math.ceil(group.assets.length / columns) * rowHeight + GROUP_GAP;

  const virtualizer = useVirtualizer({
    count: groups.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => {
      const group = groups[index];
      return group ? groupHeight(group) : HEADER;
    },
    overscan: 2,
  });

  useEffect(() => {
    virtualizer.measure();
  }, [columns, tile, virtualizer]);

  const items = virtualizer.getVirtualItems();
  const first = items[0];
  const last = items[items.length - 1];

  useEffect(() => {
    if (!onActiveGroup) return;
    if (!first) {
      onActiveGroup(null);
      return;
    }
    const group = groups[first.index];
    if (!group) return;
    // 组标题吸附在顶部后，浮层显示当前正在浏览的日期。
    onActiveGroup(group.key);
  }, [first?.index, groups, onActiveGroup]);

  useEffect(() => {
    if (!hasMore) return;
    if (last && last.index >= groups.length - 2) onLoadMore();
  }, [hasMore, last?.index, groups.length, onLoadMore]);

  if (width === 0) return <div className={styles.measure} />;

  return (
    <div
      className={styles.canvas}
      style={{ height: virtualizer.getTotalSize() + PADDING }}
      role="listbox"
      aria-label="照片列表"
      aria-multiselectable="true"
    >
      {items.map((virtualGroup) => {
        const group = groups[virtualGroup.index];
        if (!group) return null;
        const allSelected =
          group.assets.length > 0 && group.assets.every((asset) => isSelected(asset));
        const from = group.time
          ? Math.floor(
              new Date(
                group.time.getFullYear(),
                group.time.getMonth(),
                group.time.getDate(),
              ).getTime() / 1000,
            )
          : 0;
        const to = from + 86_400;
        return (
          <section
            key={group.key}
            className={styles.group}
            style={{
              transform: `translateY(${virtualGroup.start}px)`,
            }}
            aria-label={formatDayHeading(group.key)}
          >
            {grouping !== "none" ? (
              <header className={styles.groupHeader} data-date-key={group.key}>
                <span className={styles.groupTitle}>
                  {formatDayHeading(group.key)}
                </span>
                <span className={styles.groupCount}>
                  {group.assets.length} 项
                </span>
                {group.key !== "unknown" ? (
                  <button
                    type="button"
                    className={styles.groupSelect}
                    onClick={() =>
                      onSelectDay(from, to, !allSelected)
                    }
                  >
                    {allSelected ? "取消这一天" : "选择这一天"}
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.groupSelect}
                    onClick={() =>
                      onSelectDayAssets(group.assets, !allSelected)
                    }
                  >
                    {allSelected ? "取消这一天" : "选择这一天"}
                  </button>
                )}
              </header>
            ) : null}
            <div
              className={styles.grid}
              style={{
                gridTemplateColumns: `repeat(${columns}, ${tile}px)`,
                gap: GAP,
                padding: `0 ${PADDING}px`,
              }}
            >
              {group.assets.map((asset) => (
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
          </section>
        );
      })}
    </div>
  );
}
