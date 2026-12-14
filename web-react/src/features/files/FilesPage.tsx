import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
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
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconDelete,
  IconDownload,
  IconFolderOpen,
  IconGridView,
  IconListView,
  IconMore,
  IconPlus,
  IconSort,
  IconUpload,
} from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import * as drive from "@/api/drive";
import type { Node } from "@/api/types";
import type { NodeSort } from "@/api/drive";
import { queryKeys } from "@/app/queryKeys";
import { PageHeader } from "@/components/layout/PageHeader";
import { InputDialog } from "@/components/ui/InputDialog";
import { usePrefs } from "@/stores/prefs";
import { MarqueeOverlay, useMarquee } from "@/components/ui/useMarquee";
import {
  browserDownload,
  startDownload,
  useTransfers,
  type UploadEntry,
} from "@/stores/transfers";
import { formatBytes, formatSmartTime } from "@/lib/format";
import { FileIcon, isPreviewableImage, isPreviewableVideo, isTimelineImportable } from "./FileIcon";
import { FolderPickerDialog } from "./FolderPickerDialog";
import { PreviewDialog } from "./PreviewDialog";
import { loadTrail } from "./trail";
import styles from "./FilesPage.module.css";

const PAGE_SIZE = 100;
const BATCH_LIMIT = 100;
const EXPORT_LIMIT = 10_000;

// HTML 标准尚未把目录选择属性放进 React 类型，但 Chrome/Safari 需要这些原始属性。
const FOLDER_INPUT_PROPS = {
  webkitdirectory: "",
  directory: "",
} as unknown as React.InputHTMLAttributes<HTMLInputElement>;

function readDirectory(
  reader: FileSystemDirectoryReader,
): Promise<FileSystemEntry[]> {
  return new Promise((resolve, reject) => reader.readEntries(resolve, reject));
}

/**
 * 递归读取拖入的文件或目录。
 * DataTransfer 的目录项只在拖放事件期间可用，必须先同步取出 entry，再异步读取。
 */
async function collectEntry(
  entry: FileSystemEntry,
  dirs: string[],
  output: UploadEntry[],
) {
  if (entry.isFile) {
    const file = await new Promise<File>((resolve, reject) => {
      (entry as FileSystemFileEntry).file(resolve, reject);
    });
    output.push({ file, dirs });
    return;
  }
  if (!entry.isDirectory) return;
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const next = [...dirs, entry.name];
  for (;;) {
    const batch = await readDirectory(reader);
    if (batch.length === 0) break;
    for (const child of batch) await collectEntry(child, next, output);
  }
}

const SORTS: { value: NodeSort; label: string }[] = [
  { value: "name", label: "名称" },
  { value: "newest", label: "创建时间（新→旧）" },
  { value: "created", label: "创建时间（旧→新）" },
  { value: "size", label: "大小" },
];

type DialogState =
  | { type: "new-folder" }
  | { type: "rename"; node: Node }
  | { type: "move" | "copy"; nodes: Node[] }
  | null;

/** 目录切换后恢复滚动位置，返回上一层时不会回到顶部。 */
const scrollPositions = new Map<string, number>();

async function downloadNodes(nodes: Node[]) {
  if (nodes.length === 0) return;
  if (nodes.length > EXPORT_LIMIT) {
    Toast.warning(`一次最多下载 ${EXPORT_LIMIT} 项，请分批操作`);
    return;
  }
  const single = nodes.length === 1 && nodes[0]!.kind === "file";
  const url = single
    ? drive.contentUrl(nodes[0]!.id)
    : drive.exportUrl(nodes.map((node) => node.id));
  const name = single
    ? nodes[0]!.name
    : `PrivateCloud-${new Date().toISOString().slice(0, 10)}.zip`;
  const size = single ? (nodes[0]!.size ?? 0) : 0;
  const result = await startDownload(url, name, size);
  if (result === "unsupported") {
    browserDownload(url, name);
    Toast.info("浏览器将直接下载，无法在传输面板显示进度");
  }
}

function duplicateName(name: string) {
  const dot = name.lastIndexOf(".");
  if (dot > 0) return `${name.slice(0, dot)} 副本${name.slice(dot)}`;
  return `${name} 副本`;
}

export function FilesPage() {
  const { folderId } = useParams<{ folderId?: string }>();
  const parent = folderId ?? null;
  const navigate = useNavigate();
  const client = useQueryClient();
  const view = usePrefs((state) => state.driveView);
  const sort = usePrefs((state) => state.driveSort);
  const setView = usePrefs((state) => state.setDriveView);
  const setSort = usePrefs((state) => state.setDriveSort);
  const touchRecent = usePrefs((state) => state.touchRecent);
  const addFiles = useTransfers((state) => state.addFiles);
  const addEntries = useTransfers((state) => state.addEntries);

  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [dialogError, setDialogError] = useState("");
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [focusIndex, setFocusIndex] = useState<number | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const dragIds = useRef<string[]>([]);
  const dragDepth = useRef(0);
  const anchorIndex = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const uploadInput = useRef<HTMLInputElement | null>(null);
  const folderInput = useRef<HTMLInputElement | null>(null);
  const restoredFor = useRef<string | null>(null);

  const trail = useQuery({
    queryKey: ["trail", parent],
    queryFn: ({ signal }) => loadTrail(parent!, signal),
    enabled: parent !== null,
    staleTime: 5 * 60_000,
  });

  const list = useInfiniteQuery({
    queryKey: queryKeys.nodes(parent, { sort }),
    queryFn: ({ pageParam, signal }) =>
      drive.listNodes({
        parent: parent ?? undefined,
        sort,
        cursor: pageParam,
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
  const rootId = list.data?.pages[0]?.root_id;
  const files = useMemo(
    () => items.filter((node) => node.kind === "file"),
    [items],
  );
  const selectedNodes = useMemo(
    () => items.filter((node) => selected.has(node.id)),
    [items, selected],
  );
  const previewNode = previewId
    ? (items.find((node) => node.id === previewId) ?? null)
    : null;
  const handleMarquee = useCallback(
    (ids: string[], additive: boolean) => {
      setSelected((previous) =>
        additive ? new Set([...previous, ...ids]) : new Set(ids),
      );
    },
    [],
  );
  const marqueeRect = useMarquee({
    containerRef: scrollRef,
    enabled: !dialog && !previewNode,
    onSelect: handleMarquee,
  });
  const currentName =
    parent === null ? "全部文件" : (trail.data?.at(-1)?.name ?? "…");

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["nodes"] });
    void client.invalidateQueries({ queryKey: ["trash-summary"] });
    void client.invalidateQueries({ queryKey: ["status"] });
  };

  useEffect(() => {
    document.body.dataset.pcFilesSelectionCount = String(selected.size);
    window.dispatchEvent(new CustomEvent<number>("privatecloud:files-selection-count", { detail: selected.size }));
  }, [selected.size]);
  useEffect(() => () => {
    delete document.body.dataset.pcFilesSelectionCount;
    window.dispatchEvent(new CustomEvent<number>("privatecloud:files-selection-count", { detail: 0 }));
  }, []);

  // 命令面板不持有文件选择状态，由当前目录页处理上下文动作。
  useEffect(() => {
    const selectAll = () => setSelected(new Set(items.map((item) => item.id)));
    const clearSelection = () => setSelected(new Set());
    window.addEventListener("privatecloud:select-files", selectAll);
    window.addEventListener("privatecloud:clear-file-selection", clearSelection);
    return () => {
      window.removeEventListener("privatecloud:select-files", selectAll);
      window.removeEventListener("privatecloud:clear-file-selection", clearSelection);
    };
  }, [items]);

  // 切换目录或排序时清空选择，避免把上一层的选择带入新范围。
  useEffect(() => {
    setSelected(new Set());
    anchorIndex.current = null;
    setPreviewId(null);
    setFocusIndex(null);
  }, [parent, sort]);

  // 数据刷新后剔除已不存在的选择项。
  useEffect(() => {
    setSelected((previous) => {
      if (previous.size === 0) return previous;
      const alive = new Set(items.map((node) => node.id));
      const next = new Set([...previous].filter((id) => alive.has(id)));
      return next.size === previous.size ? previous : next;
    });
  }, [items]);

  const scrollKey = parent ?? "root";
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const save = () => scrollPositions.set(scrollKey, element.scrollTop);
    element.addEventListener("scroll", save, { passive: true });
    return () => element.removeEventListener("scroll", save);
  }, [scrollKey]);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element || items.length === 0 || restoredFor.current === scrollKey) return;
    restoredFor.current = scrollKey;
    const saved = scrollPositions.get(scrollKey);
    if (!saved) return;
    // 等虚拟列表完成首帧测量后再恢复，否则滚动位置会被零高度截断。
    requestAnimationFrame(() => {
      element.scrollTop = saved;
    });
  }, [items.length, scrollKey]);

  const openNode = (node: Node) => {
    if (node.kind === "folder") {
      touchRecent({
        id: node.id,
        name: node.name,
        kind: "folder",
        parent: node.parent_id,
      });
      navigate(`/files/${node.id}`);
      return;
    }
    touchRecent({
      id: node.id,
      name: node.name,
      kind: "file",
      parent: node.parent_id,
    });
    setPreviewId(node.id);
  };

  const selectRow = (index: number, event: React.MouseEvent) => {
    const node = items[index];
    if (!node) return;
    if (event.shiftKey && anchorIndex.current !== null) {
      const from = Math.min(anchorIndex.current, index);
      const to = Math.max(anchorIndex.current, index);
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
      anchorIndex.current = index;
      return;
    }
    setSelected(new Set([node.id]));
    anchorIndex.current = index;
  };

  const toggleCheck = (node: Node) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(node.id)) next.delete(node.id);
      else next.add(node.id);
      return next;
    });
  };

  const ensureSelectionForMenu = (node: Node) => {
    if (!selected.has(node.id)) setSelected(new Set([node.id]));
  };

  const currentParentId = parent ?? rootId;

  const upload = (files: FileList | File[]) => {
    const chosen = Array.from(files);
    if (chosen.length === 0) return;
    if (!currentParentId) {
      Toast.error("目录尚未加载完成，请稍后重试");
      return;
    }
    addFiles(chosen, currentParentId);
    Toast.success(`已加入 ${chosen.length} 个上传任务`);
  };

  const dropUpload = async (dataTransfer: DataTransfer) => {
    if (!currentParentId) {
      Toast.error("目录尚未加载完成，请稍后重试");
      return;
    }
    const entries = Array.from(dataTransfer.items)
      .map((item) =>
        typeof item.webkitGetAsEntry === "function"
          ? item.webkitGetAsEntry()
          : null,
      )
      .filter((entry): entry is FileSystemEntry => Boolean(entry));
    if (entries.length > 0) {
      const collected: UploadEntry[] = [];
      try {
        for (const entry of entries) await collectEntry(entry, [], collected);
      } catch {
        Toast.error("读取拖入的文件夹失败，请改用上传文件夹");
      }
      if (collected.length > 0) {
        addEntries(collected, currentParentId);
        Toast.success(`已加入 ${collected.length} 个上传任务`);
        return;
      }
    }
    if (dataTransfer.files.length > 0) upload(dataTransfer.files);
  };

  const runBatch = async (
    nodes: Node[],
    action: "move" | "copy",
    target: string,
  ) => {
    let success = 0;
    let failed = 0;
    for (let index = 0; index < nodes.length; index += BATCH_LIMIT) {
      const chunk = nodes.slice(index, index + BATCH_LIMIT);
      const result = await drive.batchNodes(
        chunk.map((node) => ({
          node: node.id,
          revision: node.revision,
          action,
          destination: {
            parent_id: target,
            name:
              action === "copy" && target === node.parent_id
                ? duplicateName(node.name)
                : node.name,
          },
        })),
      );
      for (const item of result.items) {
        if (item.status === 200) success++;
        else failed++;
      }
    }
    return { success, failed };
  };

  const moveInto = async (nodes: Node[], target: string) => {
    if (nodes.length === 0) return;
    setBusy(true);
    try {
      const { success, failed } = await runBatch(nodes, "move", target);
      if (failed > 0) Toast.warning(`已移动 ${success} 项，${failed} 项失败`);
      else Toast.success(`已移动 ${success} 项`);
      setSelected(new Set());
      refresh();
    } catch (error) {
      Toast.error(describe(error));
    } finally {
      setBusy(false);
    }
  };

  const confirmTrash = (nodes: Node[]) => {
    if (nodes.length === 0) return;
    const folders = nodes.filter((node) => node.kind === "folder").length;
    Modal.confirm({
      title: `将 ${nodes.length} 项移到回收站？`,
      content:
        folders > 0
          ? `其中包含 ${folders} 个文件夹及其全部内容。移入回收站后仍可恢复。`
          : "这些文件会保留在回收站，可随时恢复。",
      okText: "移到回收站",
      cancelText: "取消",
      okButtonProps: { type: "danger" },
      onOk: async () => {
        try {
          let success = 0;
          let failed = 0;
          for (let index = 0; index < nodes.length; index += BATCH_LIMIT) {
            const chunk = nodes.slice(index, index + BATCH_LIMIT);
            const result = await drive.batchNodes(
              chunk.map((node) => ({
                node: node.id,
                revision: node.revision,
                action: "trash" as const,
              })),
            );
            success += result.items.filter((item) => item.status === 200).length;
            failed += result.items.filter((item) => item.status !== 200).length;
          }
          if (failed > 0) Toast.warning(`已移入回收站 ${success} 项，${failed} 项失败`);
          else Toast.success(`已将 ${success} 项移到回收站`);
          setSelected(new Set());
          refresh();
        } catch (error) {
          Toast.error(describe(error));
        }
      },
    });
  };

  const importTimeline = async (node: Node) => {
    try {
      await drive.importToTimeline(node.id, node.revision, crypto.randomUUID());
      Toast.success("已加入照片时间轴，稍后可在照片中查看");
      void client.invalidateQueries({ queryKey: ["assets"] });
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const menuFor = (node: Node) => {
    const targets = selected.has(node.id) ? selectedNodes : [node];
    const multi = targets.length > 1;
    return (
      <Dropdown.Menu>
        <Dropdown.Item onClick={() => openNode(node)}>
          {node.kind === "folder" ? "打开文件夹" : "预览"}
        </Dropdown.Item>
        <Dropdown.Item onClick={() => void downloadNodes(targets)}>
          下载{multi ? ` ${targets.length} 项` : ""}
        </Dropdown.Item>
        <Dropdown.Item
          disabled={multi}
          onClick={() => {
            setDialogError("");
            setDialog({ type: "rename", node });
          }}
        >
          重命名
        </Dropdown.Item>
        <Dropdown.Divider />
        <Dropdown.Item
          icon={<IconFolderOpen aria-hidden />}
          onClick={() => {
            setDialogError("");
            setDialog({ type: "move", nodes: targets });
          }}
        >
          移动到…
        </Dropdown.Item>
        <Dropdown.Item
          icon={<IconCopy aria-hidden />}
          onClick={() => {
            setDialogError("");
            setDialog({ type: "copy", nodes: targets });
          }}
        >
          复制到…
        </Dropdown.Item>
        {!multi && node.kind === "file" && isTimelineImportable(node.name) ? (
          <Dropdown.Item onClick={() => void importTimeline(node)}>
            加入照片时间轴
          </Dropdown.Item>
        ) : null}
        <Dropdown.Divider />
        <Dropdown.Item
          type="danger"
          icon={<IconDelete aria-hidden />}
          onClick={() => confirmTrash(targets)}
        >
          移到回收站
        </Dropdown.Item>
      </Dropdown.Menu>
    );
  };

  const listVirtualizer = useVirtualizer({
    count: items.length + (list.hasNextPage ? 1 : 0),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 44,
    overscan: 14,
  });

  const [gridWidth, setGridWidth] = useState(0);
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) setGridWidth(entry.contentRect.width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const grid = useMemo(() => {
    const gap = 12;
    const padding = 16;
    const minimum = 164;
    const columns = Math.max(
      1,
      Math.floor((gridWidth - padding * 2 + gap) / (minimum + gap)),
    );
    const tile =
      (gridWidth - padding * 2 - gap * (columns - 1)) / Math.max(columns, 1);
    const tileHeight = Math.max(112, tile * 0.6) + 50;
    return { columns, gap, padding, tile, rowHeight: tileHeight + gap };
  }, [gridWidth]);

  const gridVirtualizer = useVirtualizer({
    count: Math.ceil(items.length / grid.columns) + (list.hasNextPage ? 1 : 0),
    getScrollElement: () => scrollRef.current,
    estimateSize: () => grid.rowHeight,
    overscan: 3,
  });

  useEffect(() => {
    gridVirtualizer.measure();
  }, [grid.rowHeight, gridVirtualizer]);

  // 提前一屏请求下一页：用户滚动到边界前数据已经就位，不出现底部加载闪烁。
  const listTail = listVirtualizer.getVirtualItems().at(-1)?.index ?? 0;
  const gridTail = gridVirtualizer.getVirtualItems().at(-1)?.index ?? 0;
  const fetchNextPage = list.fetchNextPage;
  useEffect(() => {
    if (!list.hasNextPage || list.isFetchingNextPage) return;
    const nearEnd =
      view === "list"
        ? listTail >= items.length - 3
        : gridTail >= Math.ceil(items.length / grid.columns) - 2;
    if (nearEnd) void fetchNextPage();
  }, [
    view,
    listTail,
    gridTail,
    items.length,
    grid.columns,
    list.hasNextPage,
    list.isFetchingNextPage,
    fetchNextPage,
  ]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest("input, textarea, select, [contenteditable='true']")
      )
        return;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "a") {
        event.preventDefault();
        setSelected(new Set(items.map((node) => node.id)));
        return;
      }
      if (event.key === "Escape") {
        if (previewId) setPreviewId(null);
        else if (selected.size > 0) setSelected(new Set());
        return;
      }
      if (
        (event.key === "Delete" || event.key === "Backspace") &&
        selected.size > 0
      ) {
        event.preventDefault();
        confirmTrash(selectedNodes);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [items, previewId, selected, selectedNodes]);

  const startDrag = (event: React.DragEvent, node: Node) => {
    const targets = selected.has(node.id) ? selectedNodes : [node];
    dragIds.current = targets.map((item) => item.id);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-privatecloud-nodes", "1");
    event.dataTransfer.setData("text/plain", targets.map((item) => item.name).join("\n"));
  };

  const canDropInto = (node: Node) =>
    node.kind === "folder" &&
    dragIds.current.length > 0 &&
    !dragIds.current.includes(node.id);

  const dragOverNode = (event: React.DragEvent, node: Node) => {
    if (!canDropInto(node)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "move";
    if (dropTarget !== node.id) setDropTarget(node.id);
  };

  const dropOnNode = (event: React.DragEvent, node: Node) => {
    if (!canDropInto(node)) return;
    event.preventDefault();
    event.stopPropagation();
    const ids = dragIds.current;
    dragIds.current = [];
    setDropTarget(null);
    const nodes = items.filter((item) => ids.includes(item.id));
    void moveInto(nodes, node.id);
  };

  const endDrag = () => {
    dragIds.current = [];
    setDropTarget(null);
  };

  // 方向键移动焦点：先确保虚拟列表滚动到目标行，再聚焦对应 DOM。
  useEffect(() => {
    if (focusIndex === null) return;
    listVirtualizer.scrollToIndex(focusIndex, { align: "auto" });
    const timer = setTimeout(() => {
      document
        .querySelector<HTMLElement>(`[data-row-index="${focusIndex}"]`)
        ?.focus();
    }, 30);
    return () => clearTimeout(timer);
  }, [focusIndex, listVirtualizer]);

  const submitDialog = async (value: string) => {
    setDialogError("");
    if (dialog?.type === "new-folder") {
      if (!currentParentId) return;
      setBusy(true);
      try {
        await drive.createFolder(currentParentId, value);
        Toast.success("文件夹已创建");
        setDialog(null);
        refresh();
      } catch (error) {
        setDialogError(describe(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (dialog?.type === "rename") {
      setBusy(true);
      try {
        await drive.renameNode(dialog.node.id, value, dialog.node.revision);
        Toast.success("已重命名");
        setDialog(null);
        refresh();
      } catch (error) {
        setDialogError(describe(error));
      } finally {
        setBusy(false);
      }
    }
  };

  const pickerBusy = busy;
  const empty = !list.isPending && items.length === 0;

  return (
    <div className={styles.page}>
      <PageHeader
        left={
          selected.size > 0 ? (
            <div className={styles.selectionInfo}>
              <span className={styles.selectionCount}>
                已选 {selected.size} 项{list.hasNextPage ? "（已加载范围）" : ""}
              </span>
              <button
                type="button"
                className={styles.clearSelection}
                onClick={() => setSelected(new Set())}
              >
                取消选择
              </button>
            </div>
          ) : (
            <nav className={styles.crumbs} aria-label="目录路径">
              <Link to="/files" className={parent ? styles.crumb : styles.rootTitle}>
                全部文件
              </Link>
              {(trail.data ?? [])
                .filter((node) => node.parent_id)
                .map((node, index, array) => (
                  <span key={node.id} className={styles.crumbWrap}>
                    <IconChevronRight className={styles.crumbSep} />
                    {index === array.length - 1 ? (
                      <span className={styles.currentCrumb} title={node.name}>
                        {node.name}
                      </span>
                    ) : (
                      <Link to={`/files/${node.id}`} className={styles.crumb}>
                        {node.name}
                      </Link>
                    )}
                  </span>
                ))}
              {parent !== null && trail.isPending ? (
                <span className={styles.crumbWrap}>
                  <IconChevronRight className={styles.crumbSep} />
                  <span className={styles.currentCrumb}>…</span>
                </span>
              ) : null}
            </nav>
          )
        }
        actions={
          selected.size > 0 ? (
            <div className={styles.actionGroup}>
              <Button
                theme="borderless"
                icon={<IconDownload aria-hidden />}
                onClick={() => void downloadNodes(selectedNodes)}
              >
                下载
              </Button>
              <Button
                theme="borderless"
                icon={<IconFolderOpen aria-hidden />}
                onClick={() => {
                  setDialogError("");
                  setDialog({ type: "move", nodes: selectedNodes });
                }}
              >
                移动
              </Button>
              <Button
                theme="borderless"
                icon={<IconCopy aria-hidden />}
                onClick={() => {
                  setDialogError("");
                  setDialog({ type: "copy", nodes: selectedNodes });
                }}
              >
                复制
              </Button>
              <Button
                theme="borderless"
                type="danger"
                icon={<IconDelete aria-hidden />}
                onClick={() => confirmTrash(selectedNodes)}
              >
                删除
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
                    <Dropdown.Item
                      onClick={() => {
                        const all = new Set(items.map((node) => node.id));
                        setSelected(
                          new Set([...all].filter((id) => !selected.has(id))),
                        );
                      }}
                    >
                      反向选择
                    </Dropdown.Item>
                    {selectedNodes.length === 1 &&
                    selectedNodes[0]?.kind === "file" &&
                    isTimelineImportable(selectedNodes[0].name) ? (
                      <Dropdown.Item
                        onClick={() => void importTimeline(selectedNodes[0]!)}
                      >
                        加入照片时间轴
                      </Dropdown.Item>
                    ) : null}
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
            <div className={styles.actionGroup}>
              <Button
                theme="solid"
                type="primary"
                icon={<IconUpload aria-hidden />}
                onClick={() => uploadInput.current?.click()}
              >
                上传
              </Button>
              <Dropdown
                trigger="click"
                position="bottomLeft"
                render={
                  <Dropdown.Menu>
                    <Dropdown.Item onClick={() => uploadInput.current?.click()}>
                      上传文件
                    </Dropdown.Item>
                    <Dropdown.Item onClick={() => folderInput.current?.click()}>
                      上传文件夹
                    </Dropdown.Item>
                  </Dropdown.Menu>
                }
              >
                <Button
                  theme="borderless"
                  icon={<IconChevronDown aria-hidden />}
                  aria-label="更多上传方式"
                  title="更多上传方式"
                />
              </Dropdown>
              <Button
                theme="borderless"
                aria-label="新建文件夹" title="新建文件夹" icon={<IconPlus aria-hidden />}
                onClick={() => {
                  setDialogError("");
                  setDialog({ type: "new-folder" });
                }}
              >
                <span className={styles.actionLabel}>新建文件夹</span>
              </Button>
              <Dropdown
                trigger="click"
                position="bottomRight"
                render={
                  <Dropdown.Menu>
                    {SORTS.map((option) => (
                      <Dropdown.Item
                        key={option.value}
                        active={option.value === sort}
                        onClick={() => setSort(option.value)}
                      >
                        {option.label}
                      </Dropdown.Item>
                    ))}
                  </Dropdown.Menu>
                }
              >
                <Button theme="borderless" title="排序" icon={<IconSort aria-hidden />}>
                  <span className={styles.actionLabel}>
                    {SORTS.find((option) => option.value === sort)?.label}
                  </span>
                </Button>
              </Dropdown>
              <div className={styles.viewToggle} role="group" aria-label="视图">
                <button
                  type="button"
                  className={styles.viewButton}
                  data-active={view === "list"}
                  onClick={() => setView("list")}
                  aria-label="列表视图"
                  title="列表视图"
                >
                  <IconListView />
                </button>
                <button
                  type="button"
                  className={styles.viewButton}
                  data-active={view === "grid"}
                  onClick={() => setView("grid")}
                  aria-label="网格视图"
                  title="网格视图"
                >
                  <IconGridView />
                </button>
              </div>
            </div>
          )
        }
      />

      <div
        className={styles.body}
        ref={scrollRef}
        data-testid="file-scroll"
        onDragEnter={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          dragDepth.current += 1;
          setDragging(true);
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          void dropUpload(event.dataTransfer);
        }}
      >
        {list.isError ? (
          <div className={styles.state}>
            <Banner
              type="danger"
              description={describe(list.error)}
              closeIcon={null}
            />
            <Button onClick={() => void list.refetch()}>重试</Button>
          </div>
        ) : list.isPending ? (
          <div className={styles.skeleton}>
            <Skeleton placeholder={<Skeleton.Paragraph rows={12} />} loading />
          </div>
        ) : empty ? (
          <div className={styles.state}>
            <Empty
              title={parent === null ? "还没有文件" : "这个文件夹是空的"}
              description={
                parent === null
                  ? "拖入文件，或从上方按钮上传、新建文件夹。"
                  : "可以把文件拖到这里，或在当前目录上传。"
              }
            >
              <Button
                theme="solid"
                type="primary"
                icon={<IconUpload aria-hidden />}
                onClick={() => uploadInput.current?.click()}
              >
                上传文件
              </Button>
            </Empty>
          </div>
        ) : view === "list" ? (
          <>
            <div className={styles.listHead}>
              <span>名称</span>
              <span className={styles.colTime}>创建时间</span>
              <span className={styles.colSize}>大小</span>
            </div>
            <div
              aria-label="文件列表"
              style={{
                height: listVirtualizer.getTotalSize(),
                position: "relative",
              }}
            >
              {listVirtualizer.getVirtualItems().map((virtualRow) => {
                const node = items[virtualRow.index];
                if (!node) {
                  return (
                    <div
                      key="loader"
                      className={styles.loadingRow}
                      style={{
                        transform: `translateY(${virtualRow.start}px)`,
                      }}
                    >
                      正在加载更多…
                    </div>
                  );
                }
                return (
                  <div
                    key={node.id}
                    className={styles.row}
                    style={{ transform: `translateY(${virtualRow.start}px)` }}
                    data-selected={selected.has(node.id)}
                    data-selectable-id={node.id}
                  >
                    <Dropdown
                      trigger="contextMenu"
                      position="bottomLeft"
                      render={menuFor(node)}
                    >
                      <div
                        className={styles.rowInner}
                        role="button"
                        aria-pressed={selected.has(node.id)}
                        tabIndex={
                          focusIndex === null
                            ? virtualRow.index === 0
                              ? 0
                              : -1
                            : focusIndex === virtualRow.index
                              ? 0
                              : -1
                        }
                        data-row-index={virtualRow.index}
                        onFocus={() => setFocusIndex(virtualRow.index)}
                        draggable
                        data-drop={dropTarget === node.id}
                        onDragStart={(event) => startDrag(event, node)}
                        onDragEnd={endDrag}
                        onDragOver={(event) => dragOverNode(event, node)}
                        onDragLeave={() => {
                          if (dropTarget === node.id) setDropTarget(null);
                        }}
                        onDrop={(event) => dropOnNode(event, node)}
                        onContextMenu={() => ensureSelectionForMenu(node)}
                        onClick={(event) =>
                          selectRow(virtualRow.index, event)
                        }
                        onDoubleClick={() => openNode(node)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            openNode(node);
                          }
                          if (event.key === " ") {
                            event.preventDefault();
                            toggleCheck(node);
                          }
                          const moves: Record<string, number | undefined> = {
                            ArrowDown: virtualRow.index + 1,
                            ArrowUp: virtualRow.index - 1,
                            Home: 0,
                            End: items.length - 1,
                          };
                          const next = moves[event.key];
                          if (next === undefined) return;
                          event.preventDefault();
                          const bounded = Math.max(
                            0,
                            Math.min(items.length - 1, next),
                          );
                          const target = items[bounded];
                          if (!target) return;
                          setFocusIndex(bounded);
                          setSelected(new Set([target.id]));
                          anchorIndex.current = bounded;
                        }}
                      >
                        <span
                          className={styles.checkbox}
                          data-checked={selected.has(node.id)}
                          aria-hidden
                          onClick={(event) => {
                            event.stopPropagation();
                            toggleCheck(node);
                          }}
                        />
                        <span className={styles.nameCell}>
                          {node.kind === "file" && isPreviewableImage(node.name) ? (
                            <img
                              className={styles.tinyThumb}
                              src={drive.previewUrl(node.id, 320)}
                              alt=""
                              loading="lazy"
                              decoding="async"
                            />
                          ) : (
                            <FileIcon name={node.name} kind={node.kind} size="sm" />
                          )}
                          <span className={styles.name} title={node.name}>
                            {node.name}
                          </span>
                        </span>
                        <span className={styles.time}>
                          {formatSmartTime(node.created_at)}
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
        ) : (
          <div
            className={styles.grid}
            style={{
              height: gridVirtualizer.getTotalSize() + grid.padding * 2,
              position: "relative",
            }}
          >
            {gridVirtualizer.getVirtualItems().map((virtualRow) => {
              const start = virtualRow.index * grid.columns;
              const slice = items.slice(start, start + grid.columns);
              if (slice.length === 0) {
                return (
                  <div
                    key="loader"
                    className={styles.gridLoader}
                    style={{
                      transform: `translateY(${virtualRow.start + grid.padding}px)`,
                    }}
                  >
                    正在加载更多…
                  </div>
                );
              }
              return (
                <div
                  key={virtualRow.key}
                  className={styles.gridRow}
                  style={{
                    transform: `translateY(${virtualRow.start + grid.padding}px)`,
                    gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))`,
                    gap: grid.gap,
                  }}
                >
                  {slice.map((node) => {
                    const index = items.indexOf(node);
                    return (
                      <Dropdown
                        key={node.id}
                        trigger="contextMenu"
                        position="bottomLeft"
                        render={menuFor(node)}
                      >
                        <div
                          className={styles.tile}
                          data-selected={selected.has(node.id)}
                          data-selectable-id={node.id}
                          data-drop={dropTarget === node.id}
                          draggable
                          onDragStart={(event) => startDrag(event, node)}
                          onDragEnd={endDrag}
                          onDragOver={(event) => dragOverNode(event, node)}
                          onDragLeave={() => {
                            if (dropTarget === node.id) setDropTarget(null);
                          }}
                          onDrop={(event) => dropOnNode(event, node)}
                          tabIndex={0}
                          role="button"
                          onContextMenu={() => ensureSelectionForMenu(node)}
                          onClick={(event) => selectRow(index, event)}
                          onDoubleClick={() => openNode(node)}
                          onKeyDown={(event) => {
                            if (event.key === "Enter") openNode(node);
                            if (event.key === " ") {
                              event.preventDefault();
                              toggleCheck(node);
                            }
                          }}
                        >
                          <span
                            className={styles.checkboxTile}
                            data-checked={selected.has(node.id)}
                            aria-hidden
                            onClick={(event) => {
                              event.stopPropagation();
                              toggleCheck(node);
                            }}
                          >
                          </span>
                          <div
                            className={styles.thumb}
                            style={{
                              height: Math.max(112, grid.tile * 0.6),
                            }}
                          >
                            {node.kind === "file" &&
                            (isPreviewableImage(node.name) ||
                              isPreviewableVideo(node.name)) ? (
                              <img
                                src={drive.previewUrl(node.id, 640)}
                                alt=""
                                loading="lazy"
                                decoding="async"
                              />
                            ) : (
                              <FileIcon
                                name={node.name}
                                kind={node.kind}
                                size="lg"
                              />
                            )}
                          </div>
                          <div className={styles.tileMeta}>
                            <span className={styles.tileName} title={node.name}>
                              {node.name}
                            </span>
                            <span className={styles.tileSub}>
                              {node.kind === "folder"
                                ? "文件夹"
                                : formatBytes(node.size)}
                            </span>
                          </div>
                        </div>
                      </Dropdown>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}

        {dragging ? (
          <div className={styles.dropOverlay}>
            <div className={styles.dropCard}>
              <IconUpload />
              <span>松开即可上传到「{currentName}」</span>
            </div>
          </div>
        ) : null}
      </div>

      <input
        ref={uploadInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          if (event.target.files) upload(event.target.files);
          event.target.value = "";
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        {...FOLDER_INPUT_PROPS}
        onChange={(event) => {
          if (event.target.files) upload(event.target.files);
          event.target.value = "";
        }}
      />

      <PreviewDialog
        node={previewNode}
        siblings={files}
        onClose={() => setPreviewId(null)}
        onNavigate={(node) => setPreviewId(node.id)}
      />

      <InputDialog
        visible={dialog?.type === "new-folder"}
        title="新建文件夹"
        label="名称"
        placeholder="例如：工作资料"
        confirmText="创建"
        busy={busy}
        error={dialogError}
        onSubmit={(value) => void submitDialog(value)}
        onCancel={() => setDialog(null)}
      />

      <InputDialog
        visible={dialog?.type === "rename"}
        title="重命名"
        label="新名称"
        initialValue={dialog?.type === "rename" ? dialog.node.name : ""}
        confirmText="保存"
        busy={busy}
        error={dialogError}
        onSubmit={(value) => void submitDialog(value)}
        onCancel={() => setDialog(null)}
      />

      <MarqueeOverlay rect={marqueeRect} />

      <FolderPickerDialog
        visible={dialog?.type === "move" || dialog?.type === "copy"}
        title={dialog?.type === "copy" ? "复制到" : "移动到"}
        confirmText={dialog?.type === "copy" ? "复制到这里" : "移动到这里"}
        excludeIds={
          dialog?.type === "move"
            ? dialog.nodes.filter((node) => node.kind === "folder").map((node) => node.id)
            : []
        }
        busy={pickerBusy}
        onCancel={() => setDialog(null)}
        onPick={(target) => {
          if (dialog?.type !== "move" && dialog?.type !== "copy") return;
          const action = dialog.type;
          const nodes = dialog.nodes;
          setBusy(true);
          void runBatch(nodes, action, target)
            .then(({ success, failed }) => {
              if (failed > 0) {
                Toast.warning(
                  `${action === "copy" ? "已复制" : "已移动"} ${success} 项，${failed} 项失败`,
                );
              } else {
                Toast.success(
                  `${action === "copy" ? "已复制" : "已移动"} ${success} 项`,
                );
              }
              setDialog(null);
              setSelected(new Set());
              refresh();
            })
            .catch((error) => Toast.error(describe(error)))
            .finally(() => setBusy(false));
        }}
      />
    </div>
  );
}
