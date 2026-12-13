import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Banner, Button, Dropdown, Empty, Modal, Skeleton, Toast } from "@douyinfe/semi-ui";
import {
  IconDelete,
  IconMore,
  IconRefresh,
  IconUndo,
} from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import * as drive from "@/api/drive";
import type { Node } from "@/api/types";
import { queryKeys } from "@/app/queryKeys";
import { PageHeader } from "@/components/layout/PageHeader";
import { FileIcon } from "@/features/files/FileIcon";
import { MarqueeOverlay, useMarquee } from "@/components/ui/useMarquee";
import { formatBytes, formatCount, formatSmartTime } from "@/lib/format";
import styles from "./TrashPage.module.css";

const PAGE_SIZE = 100;
const BATCH = 100;
const PURGE_MAX = 500;

export function TrashPage() {
  const client = useQueryClient();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const anchor = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);

  const summary = useQuery({
    queryKey: queryKeys.trashSummary,
    queryFn: drive.trashSummary,
    staleTime: 15_000,
  });

  const list = useInfiniteQuery({
    queryKey: queryKeys.trash("newest"),
    queryFn: ({ pageParam, signal }) =>
      drive.listTrash({
        cursor: pageParam,
        sort: "newest",
        limit: PAGE_SIZE,
        signal,
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  const items = useMemo(
    () => list.data?.pages.flatMap((page) => page.items) ?? [],
    [list.data],
  );
  const handleMarquee = useCallback((ids: string[], additive: boolean) => {
    setSelected((previous) =>
      additive ? new Set([...previous, ...ids]) : new Set(ids),
    );
    setSelecting(true);
  }, []);
  const marqueeRect = useMarquee({
    containerRef: scrollRef,
    enabled: true,
    onSelect: handleMarquee,
  });
  const selectedNodes = useMemo(
    () => items.filter((node) => selected.has(node.id)),
    [items, selected],
  );

  useEffect(() => {
    setSelected((previous) => {
      if (previous.size === 0) return previous;
      const alive = new Set(items.map((node) => node.id));
      const next = new Set([...previous].filter((id) => alive.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [items]);

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["trash"] });
    void client.invalidateQueries({ queryKey: ["trash-summary"] });
    void client.invalidateQueries({ queryKey: ["nodes"] });
    void client.invalidateQueries({ queryKey: ["status"] });
  };

  const virtualizer = useVirtualizer({
    count: items.length + (list.hasNextPage ? 1 : 0),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 44,
    overscan: 12,
  });
  const tail = virtualizer.getVirtualItems().at(-1)?.index ?? 0;
  const fetchNextPage = list.fetchNextPage;
  useEffect(() => {
    if (
      tail >= items.length - 3 &&
      list.hasNextPage &&
      !list.isFetchingNextPage
    ) {
      void fetchNextPage();
    }
  }, [tail, items.length, list.hasNextPage, list.isFetchingNextPage, fetchNextPage]);

  // 与文件列表一致：方向键移动焦点并单选，空格切换当前项。
  useEffect(() => {
    if (focusIndex === null) return;
    virtualizer.scrollToIndex(focusIndex, { align: "auto" });
    const timer = setTimeout(() => {
      document
        .querySelector<HTMLElement>(`[data-trash-index="${focusIndex}"]`)
        ?.focus();
    }, 30);
    return () => clearTimeout(timer);
  }, [focusIndex, virtualizer]);

  const selectRow = (index: number, event: React.MouseEvent) => {
    const node = items[index];
    if (!node) return;
    if (event.shiftKey && anchor.current !== null) {
      const from = Math.min(anchor.current, index);
      const to = Math.max(anchor.current, index);
      setSelected(new Set(items.slice(from, to + 1).map((item) => item.id)));
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      setSelected((previous) => {
        const next = new Set(previous);
        if (next.has(node.id)) next.delete(node.id);
        else next.add(node.id);
        return next;
      });
      anchor.current = index;
      return;
    }
    setSelected(new Set([node.id]));
    setSelecting(true);
    anchor.current = index;
  };

  const restore = async (nodes: Node[]) => {
    setBusy(true);
    try {
      let restored = 0;
      let failed = 0;
      for (let index = 0; index < nodes.length; index += BATCH) {
        const chunk = nodes.slice(index, index + BATCH);
        const result = await drive.batchNodes(
          chunk.map((node) => ({
            node: node.id,
            revision: node.revision,
            action: "restore" as const,
          })),
        );
        restored += result.items.filter((item) => item.status === 200).length;
        failed += result.items.filter((item) => item.status !== 200).length;
      }
      if (failed > 0) {
        Toast.warning(`已恢复 ${restored} 项，${failed} 项失败（可能同名冲突）`);
      } else {
        Toast.success(`已恢复 ${restored} 项`);
      }
      setSelected(new Set());
      refresh();
    } catch (error) {
      Toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const purge = async (nodes: Node[]) => {
    if (nodes.length === 0) return;
    if (nodes.length > PURGE_MAX) {
      Toast.warning(`一次最多永久删除 ${PURGE_MAX} 项，请分批操作`);
      return;
    }
    setBusy(true);
    try {
      const scope = await drive.batchPurgeScope(
        nodes.map((node) => ({ node: node.id, revision: node.revision })),
      );
      Modal.confirm({
        title: `永久删除 ${scope.count} 项？`,
        content: `将释放约 ${formatBytes(scope.bytes ?? 0)}，此操作不可撤销。文件夹内的全部内容会一并删除。`,
        okText: "永久删除",
        cancelText: "取消",
        okButtonProps: { type: "danger" },
        onOk: async () => {
          try {
            await drive.batchPurge(
              nodes.map((node) => ({ node: node.id, revision: node.revision })),
              scope.confirmation,
            );
            Toast.success(`已永久删除 ${scope.count} 项`);
            setSelected(new Set());
            refresh();
          } catch (error) {
            Toast.error(describe(error));
          }
        },
      });
    } catch (error) {
      Toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const restoreAll = async () => {
    Modal.confirm({
      title: "恢复回收站中的全部文件？",
      content: "原位置已有同名文件的条目会保留在回收站，并单独提示。",
      okText: "全部恢复",
      cancelText: "取消",
      onOk: async () => {
        try {
          const result = await drive.restoreAllTrash();
          if (result.failed.length > 0) {
            Toast.warning(
              `已恢复 ${result.restored} 项，${result.failed.length} 项因同名冲突仍在回收站`,
            );
          } else {
            Toast.success(`已恢复 ${result.restored} 项`);
          }
          setSelected(new Set());
          refresh();
        } catch (error) {
          Toast.error(describe(error));
        }
      },
    });
  };

  const emptyTrash = async () => {
    try {
      const scope = await drive.purgeScope();
      if (scope.count === 0) {
        Toast.info("回收站是空的");
        return;
      }
      Modal.confirm({
        title: `永久删除回收站中的 ${scope.count} 项？`,
        content: `将释放约 ${formatBytes(scope.bytes ?? 0)}。此操作不可撤销，文件夹内的全部内容会一并删除。`,
        okText: "清空回收站",
        cancelText: "取消",
        okButtonProps: { type: "danger" },
        onOk: async () => {
          try {
            await drive.emptyTrash(scope.confirmation);
            Toast.success(`已永久删除 ${scope.count} 项`);
            setSelected(new Set());
            refresh();
          } catch (error) {
            Toast.error(describe(error));
          }
        },
      });
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const closeSelection = () => {
    setSelected(new Set());
    setSelecting(false);
    anchor.current = null;
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']"))
        return;
      if (document.querySelector(".semi-modal-content")) return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setSelected(new Set(items.map((node) => node.id)));
        setSelecting(true);
        return;
      }
      if (event.key === "Escape") {
        closeSelection();
        return;
      }
      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        selectedNodes.length > 0
      ) {
        event.preventDefault();
        void purge(selectedNodes);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });

  const menuFor = (node: Node) => {
    const targets = selected.has(node.id) ? selectedNodes : [node];
    return (
      <Dropdown.Menu>
        <Dropdown.Item icon={<IconUndo aria-hidden />} onClick={() => void restore(targets)}>
          恢复{targets.length > 1 ? ` ${targets.length} 项` : ""}
        </Dropdown.Item>
        <Dropdown.Item
          type="danger"
          icon={<IconDelete aria-hidden />}
          onClick={() => void purge(targets)}
        >
          永久删除
        </Dropdown.Item>
      </Dropdown.Menu>
    );
  };

  const totalLabel = summary.data
    ? `${formatCount(summary.data.items)} · ${formatBytes(summary.data.bytes)}`
    : "读取中…";

  return (
    <div className={styles.page}>
      <MarqueeOverlay rect={marqueeRect} />

      <PageHeader
        left={
          selecting || selected.size > 0 ? (
            <div className={styles.selectionInfo}>
              <span className={styles.selectionCount}>
                已选 {selected.size} 项
              </span>
              <button type="button" className={styles.clear} onClick={closeSelection}>
                取消选择
              </button>
            </div>
          ) : (
            <div className={styles.titleBlock}>
              <h1 className={styles.title}>回收站</h1>
              <span className={styles.subtitle}>{totalLabel}</span>
            </div>
          )
        }
        actions={
          selecting || selected.size > 0 ? (
            <div className={styles.actions}>
              <Button
                theme="borderless"
                icon={<IconUndo aria-hidden />}
                disabled={selectedNodes.length === 0 || busy}
                onClick={() => void restore(selectedNodes)}
              >
                恢复
              </Button>
              <Button
                theme="borderless"
                type="danger"
                icon={<IconDelete aria-hidden />}
                disabled={selectedNodes.length === 0 || busy}
                onClick={() => void purge(selectedNodes)}
              >
                永久删除
              </Button>
              <Dropdown
                trigger="click"
                position="bottomRight"
                render={
                  <Dropdown.Menu>
                    <Dropdown.Item
                      onClick={() =>
                        setSelected(new Set(items.map((node) => node.id)))
                      }
                    >
                      全选已加载项
                    </Dropdown.Item>
                    <Dropdown.Item onClick={closeSelection}>清除选择</Dropdown.Item>
                  </Dropdown.Menu>
                }
              >
                <Button
                  theme="borderless"
                  icon={<IconMore aria-hidden />}
                  aria-label="更多操作"
                />
              </Dropdown>
            </div>
          ) : (
            <div className={styles.actions}>
              <Button
                theme="borderless"
                icon={<IconUndo aria-hidden />}
                disabled={(summary.data?.items ?? 0) === 0}
                onClick={() => void restoreAll()}
              >
                恢复全部
              </Button>
              <Button
                theme="borderless"
                type="danger"
                icon={<IconDelete aria-hidden />}
                disabled={(summary.data?.items ?? 0) === 0}
                onClick={() => void emptyTrash()}
              >
                清空回收站
              </Button>
              <Button
                theme="borderless"
                disabled={items.length === 0}
                onClick={() => setSelecting(true)}
              >
                选择
              </Button>
            </div>
          )
        }
        toolbar={
          <div className={styles.tabs} role="tablist" aria-label="回收站类型">
            <Link to="/trash" className={styles.tab} data-active="true" role="tab">
              文件
            </Link>
            <Link to="/photos/trash" className={styles.tab} role="tab">
              照片
            </Link>
          </div>
        }
      />

      <div className={styles.body} ref={scrollRef}>
        {list.isError ? (
          <div className={styles.state}>
            <Banner
              type="danger"
              description={describe(list.error)}
              closeIcon={null}
            />
            <Button icon={<IconRefresh aria-hidden />} onClick={() => void list.refetch()}>
              重试
            </Button>
          </div>
        ) : list.isPending ? (
          <div className={styles.skeleton}>
            <Skeleton placeholder={<Skeleton.Paragraph rows={10} />} loading />
          </div>
        ) : items.length === 0 ? (
          <div className={styles.state}>
            <Empty
              title="回收站是空的"
              description="从网盘删除的文件会先进入这里，可以恢复或永久删除。"
            />
          </div>
        ) : (
          <>
          <div className={styles.listHead}>
            <span>名称</span>
            <span>删除时间</span>
            <span>大小</span>
          </div>
          <div style={{ height: virtualizer.getTotalSize(), position: "relative" }}>
            {virtualizer.getVirtualItems().map((virtualRow) => {
              const node = items[virtualRow.index];
              if (!node) {
                return (
                  <div
                    key="loader"
                    className={styles.loadingRow}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                  >
                    正在加载更多…
                  </div>
                );
              }
              return (
                <div
                  key={node.id}
                  className={styles.row}
                  data-selected={selected.has(node.id)}
                  data-selectable-id={node.id}
                  style={{ transform: `translateY(${virtualRow.start}px)` }}
                >
                  <Dropdown
                    trigger="contextMenu"
                    position="bottomLeft"
                    render={menuFor(node)}
                  >
                    <div
                      className={styles.rowInner}
                      tabIndex={
                        focusIndex === null
                          ? virtualRow.index === 0
                            ? 0
                            : -1
                          : focusIndex === virtualRow.index
                            ? 0
                            : -1
                      }
                      data-trash-index={virtualRow.index}
                      onFocus={() => setFocusIndex(virtualRow.index)}
                      onKeyDown={(event) => {
                        if (event.key === " ") {
                          event.preventDefault();
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (next.has(node.id)) next.delete(node.id);
                            else next.add(node.id);
                            return next;
                          });
                          setSelecting(true);
                          return;
                        }
                        const moves: Record<string, number | undefined> = {
                          ArrowDown: virtualRow.index + 1,
                          ArrowUp: virtualRow.index - 1,
                          Home: 0,
                          End: items.length - 1,
                        };
                        const target = moves[event.key];
                        if (target === undefined) return;
                        event.preventDefault();
                        const bounded = Math.max(
                          0,
                          Math.min(items.length - 1, target),
                        );
                        const row = items[bounded];
                        if (!row) return;
                        setFocusIndex(bounded);
                        setSelected(new Set([row.id]));
                        setSelecting(true);
                      }}
                      onClick={(event) => selectRow(virtualRow.index, event)}
                      onContextMenu={() => {
                        if (!selected.has(node.id)) setSelected(new Set([node.id]));
                      }}
                    >
                      <span
                        className={styles.checkbox}
                        data-checked={selected.has(node.id)}
                        onClick={(event) => {
                          event.stopPropagation();
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (next.has(node.id)) next.delete(node.id);
                            else next.add(node.id);
                            return next;
                          });
                          setSelecting(true);
                        }}
                        role="checkbox"
                        aria-checked={selected.has(node.id)}
                        aria-label={`选择 ${node.name}`}
                      />
                      <FileIcon name={node.name} kind={node.kind} size="sm" />
                      <span className={styles.name} title={node.name}>
                        {node.name}
                      </span>
                      <span className={styles.deleted}>
                        {formatSmartTime(node.trashed_at)}
                      </span>
                      <span className={styles.size}>
                        {node.kind === "folder" ? "文件夹" : formatBytes(node.size)}
                      </span>
                    </div>
                  </Dropdown>
                </div>
              );
            })}
          </div>
          </>
        )}
      </div>
    </div>
  );
}
