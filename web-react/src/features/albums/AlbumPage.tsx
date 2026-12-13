import { useCallback, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Dropdown, Empty, Modal, Skeleton, Toast } from "@douyinfe/semi-ui";
import {
  IconArrowLeft,
  IconDelete,
  IconDownload,
  IconHeartStroked,
  IconImage,
  IconMore,
  IconUndo,
} from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import {
  copyAlbum as copyAlbumApi,
  createCollection,
  deleteCollection,
  getCollection,
  listAlbumFolders,
  listAssets,
  patchCollection,
  putAlbumMember,
  photoActions,
} from "@/api/photos";
import { queryKeys } from "@/app/queryKeys";
import type { Collection } from "@/api/types";
import { PageHeader } from "@/components/layout/PageHeader";
import { usePrefs } from "@/stores/prefs";
import { formatBytes, formatCount } from "@/lib/format";
import { PhotoGrid } from "@/features/photos/PhotoGrid";
import { MarqueeOverlay, useMarquee } from "@/components/ui/useMarquee";
import { AlbumPickerDialog } from "@/features/photos/AlbumPickerDialog";
import { PhotoViewer } from "@/features/photos/PhotoViewer";
import { InputDialog } from "@/components/ui/InputDialog";
import { MoveCollectionDialog } from "./CollectionDialogs";
import { usePhotoSelection } from "@/features/photos/usePhotoSelection";
import styles from "./AlbumPage.module.css";

const DENSITIES = [120, 160, 200, 248];
const POSITION_MAX = 9223372036854775807n;

/**
 * 相册列表的顺序键是 printf('%020d', maxint - position)。
 * 拖拽改序必须提交目标成员的真实位置，不能用数组下标，否则位置有空隙时会算错。
 */
function albumPositionFromKey(orderKey: string | undefined): number | null {
  if (!orderKey) return null;
  const base = orderKey.split("!")[0] ?? "";
  if (!/^\d{20}$/.test(base)) return null;
  const position = POSITION_MAX - BigInt(base);
  return position >= 0n && position <= 2147483647n ? Number(position) : null;
}

export function AlbumPage() {
  const { albumId = "" } = useParams();
  const navigate = useNavigate();
  const client = useQueryClient();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const densityIndex = usePrefs((state) => state.photoDensity);
  const density = DENSITIES[densityIndex] ?? 160;
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [dialog, setDialog] = useState<"rename" | "move" | null>(null);
  const [busy, setBusy] = useState(false);
  const [moving, setMoving] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [error, setError] = useState("");

  const album = useQuery({
    queryKey: queryKeys.collection("album", albumId),
    queryFn: () => getCollection("album", albumId),
    enabled: Boolean(albumId),
  });
  const folders = useQuery({
    queryKey: queryKeys.albumFolders,
    queryFn: listAlbumFolders,
    staleTime: 60_000,
  });

  const scope = useMemo(() => ({ album: albumId }), [albumId]);
  const selection = usePhotoSelection(scope, albumId);

  const list = useInfiniteQuery({
    queryKey: [...queryKeys.assets(scope), "album"],
    queryFn: ({ pageParam }) =>
      listAssets(scope, { cursor: pageParam, limit: 200 }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) => last.next_cursor ?? undefined,
  });

  const assets = useMemo(
    () => list.data?.pages.flatMap((page) => page.items) ?? [],
    [list.data],
  );
  const selectAssets = selection.selectAssets;
  const handleMarquee = useCallback(
    (ids: string[], additive: boolean) => {
      selectAssets(ids, additive);
    },
    [selectAssets],
  );
  const marqueeRect = useMarquee({
    containerRef: scrollRef,
    enabled: viewerIndex === null && dialog === null,
    onSelect: handleMarquee,
  });
  const selectedAssets = useMemo(
    () => assets.filter((asset) => selection.has(asset)),
    [assets, selection.model],
  );
  const single = selection.count === 1 && selectedAssets.length === 1
    ? selectedAssets[0]
    : null;
  const collection = album.data;
  const readOnly = Boolean(collection && !collection.source.startsWith("cloud:"));

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["assets"] });
    void client.invalidateQueries({ queryKey: ["albums"] });
    void client.invalidateQueries({ queryKey: ["collection"] });
  };

  const act = async (action: Parameters<typeof selection.execute>[0], verb: string) => {
    try {
      const result = await selection.execute(action);
      Toast.success(`${verb} ${result.count} 项`);
      refresh();
    } catch (cause) {
      Toast.error(describe(cause));
    }
  };

  const moveToAlbum = async (target: Collection) => {
    if (!collection || readOnly || selectedAssets.length === 0) return;
    setMoving(true);
    try {
      await photoActions({
        action: "move",
        album: collection.id,
        revision: collection.revision,
        target: target.id,
        target_revision: target.revision,
        items: selectedAssets.map((asset) => ({
          id: asset.id,
          revision: asset.revision,
        })),
      });
      Toast.success(`已移动 ${selectedAssets.length} 项到「${target.title}」`);
      setMoveOpen(false);
      selection.reset();
      refresh();
    } catch (cause) {
      Toast.error(describe(cause));
    } finally {
      setMoving(false);
    }
  };

  const createAndMove = async (title: string) => {
    if (!collection || readOnly) return;
    setMoving(true);
    try {
      const album = await createCollection("album", title);
      await moveToAlbum(album);
    } catch (cause) {
      Toast.error(describe(cause));
      setMoving(false);
    }
  };

  const setCover = async () => {
    if (!single || !collection) return;
    try {
      await photoActions({
        action: "cover",
        album: collection.id,
        revision: collection.revision,
        items: [{ id: single.id, revision: single.revision }],
      });
      Toast.success("已设为相册封面");
      refresh();
      selection.reset();
    } catch (cause) {
      Toast.error(describe(cause));
    }
  };

  const rename = async (title: string) => {
    if (!collection) return;
    setBusy(true);
    setError("");
    try {
      await patchCollection(
        "album",
        collection.id,
        { title, parent: collection.parent },
        collection.revision,
      );
      Toast.success("已重命名");
      setDialog(null);
      refresh();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  const move = async (parent: string | null) => {
    if (!collection) return;
    setBusy(true);
    setError("");
    try {
      await patchCollection(
        "album",
        collection.id,
        { title: collection.title, parent },
        collection.revision,
      );
      Toast.success("已移动");
      setDialog(null);
      refresh();
    } catch (cause) {
      setError(describe(cause));
    } finally {
      setBusy(false);
    }
  };

  const removeAlbum = () => {
    if (!collection) return;
    Modal.confirm({
      title: `删除相册「${collection.title}」？`,
      content: "只清除相册和成员关系，照片仍保留在图库中。",
      okText: "删除相册",
      cancelText: "取消",
      okButtonProps: { type: "danger" },
      onOk: async () => {
        try {
          await deleteCollection("album", collection.id, collection.revision);
          Toast.success("已删除相册");
          navigate("/albums");
        } catch (cause) {
          Toast.error(describe(cause));
        }
      },
    });
  };

  const copyAlbum = async () => {
    if (!collection) return;
    try {
      await copyAlbumApi(
        collection.id,
        `${collection.title} 副本`,
        collection.revision,
      );
      Toast.success("已复制到根目录");
      refresh();
    } catch (cause) {
      Toast.error(describe(cause));
    }
  };

  const reorder = async (fromId: string, toId: string) => {
    if (!collection || readOnly) return;
    const target = assets.find((asset) => asset.id === toId);
    const position = albumPositionFromKey(target?.order_key);
    if (position === null) return;
    try {
      await putAlbumMember(collection.id, fromId, collection.revision, position);
      Toast.success("顺序已更新");
      refresh();
    } catch (cause) {
      Toast.error(describe(cause));
    }
  };

  const moreMenu = (
    <Dropdown.Menu>
      {!readOnly ? (
        <Dropdown.Item
          icon={<IconImage aria-hidden />}
          disabled={!single}
          onClick={() => {
            setMoreOpen(false);
            void setCover();
          }}
        >
          设为封面
        </Dropdown.Item>
      ) : null}
      {!readOnly ? (
        <Dropdown.Item
          disabled={!selection.count || selectedAssets.length === 0}
          onClick={() => {
            setMoreOpen(false);
            setMoveOpen(true);
          }}
        >
          移动到相册…
        </Dropdown.Item>
      ) : null}
      <Dropdown.Item
        onClick={() => {
          setMoreOpen(false);
          void act("archive", "已归档");
        }}
      >
        归档
      </Dropdown.Item>
      <Dropdown.Item
        onClick={() => {
          setMoreOpen(false);
          void act("unarchive", "已取消归档");
        }}
      >
        取消归档
      </Dropdown.Item>
      <Dropdown.Divider />
      <Dropdown.Item
        onClick={() => {
          setMoreOpen(false);
          selection.reset();
        }}
      >
        清除选择
      </Dropdown.Item>
    </Dropdown.Menu>
  );

  const selectionActions = (
    <div className={styles.actions}>
      <Button
        theme="borderless"
        icon={<IconDownload aria-hidden />}
        disabled={(selection.count ?? 0) === 0}
        onClick={() => void selection.exportSelection()}
      >
        <span className={styles.actionText}>下载</span>
      </Button>
      <Button
        theme="borderless"
        icon={<IconHeartStroked aria-hidden />}
        aria-label="收藏"
        title="收藏"
        disabled={(selection.count ?? 0) === 0}
        onClick={() => void act("favorite", "已收藏")}
      />
      {!readOnly ? (
        <Button
          theme="borderless"
          icon={<IconUndo aria-hidden />}
          disabled={(selection.count ?? 0) === 0}
          onClick={() => void act("remove", "已移出相册")}
        >
          <span className={styles.actionText}>移出相册</span>
        </Button>
      ) : null}
      <Button
        theme="borderless"
        type="danger"
        icon={<IconDelete aria-hidden />}
        disabled={(selection.count ?? 0) === 0}
        onClick={() =>
          Modal.confirm({
            title: "将所选照片移到回收站？",
            content: "照片会从时间轴与所有相册视图中隐藏，可以随时恢复。",
            okText: "移到回收站",
            cancelText: "取消",
            okButtonProps: { type: "danger" },
            onOk: () => act("trash", "已移到回收站"),
          })
        }
      >
        <span className={styles.actionText}>删除</span>
      </Button>
      <Dropdown
        trigger="click"
        position="bottomRight"
        visible={moreOpen}
        onVisibleChange={setMoreOpen}
        render={moreMenu}
      >
        <Button theme="borderless" icon={<IconMore aria-hidden />} aria-label="更多操作" />
      </Dropdown>
    </div>
  );

  const browseActions = (
    <div className={styles.actions}>
      <Button theme="borderless" onClick={() => selection.setSelecting(true)}>
        选择
      </Button>
      {!readOnly ? (
        <Dropdown
          trigger="click"
          position="bottomRight"
          render={
            <Dropdown.Menu>
              <Dropdown.Item onClick={() => setDialog("rename")}>
                重命名
              </Dropdown.Item>
              <Dropdown.Item onClick={() => setDialog("move")}>
                移动到…
              </Dropdown.Item>
              <Dropdown.Item onClick={() => void copyAlbum()}>
                复制相册
              </Dropdown.Item>
              <Dropdown.Divider />
              <Dropdown.Item type="danger" onClick={removeAlbum}>
                删除相册
              </Dropdown.Item>
            </Dropdown.Menu>
          }
        >
          <Button theme="borderless" icon={<IconMore aria-hidden />} aria-label="相册操作" />
        </Dropdown>
      ) : null}
    </div>
  );

  return (
    <div className={styles.page}>
      <PageHeader
        left={
          selection.selecting ? (
            <div className={styles.selectionInfo}>
              <span className={styles.selectionCount}>
                {selection.count === null ? "已选 …" : `已选 ${selection.count} 项`}
              </span>
              <button
                type="button"
                className={styles.clear}
                onClick={() => selection.reset()}
              >
                取消选择
              </button>
            </div>
          ) : (
            <div className={styles.titleRow}>
              <Link to="/albums" className={styles.back} aria-label="返回相册">
                <IconArrowLeft />
              </Link>
              <div className={styles.titleBlock}>
                <h1 className={styles.title} title={collection?.title}>
                  {collection?.title ?? "相册"}
                </h1>
                <span className={styles.subtitle}>
                  {collection
                    ? [
                        formatCount(collection.asset_count),
                        collection.video_count > 0
                          ? `${collection.video_count} 个视频`
                          : "",
                        collection.byte_count
                          ? formatBytes(collection.byte_count)
                          : "",
                        readOnly ? "来源相册只读" : "",
                      ]
                        .filter(Boolean)
                        .join(" · ")
                    : "…"}
                </span>
              </div>
            </div>
          )
        }
        actions={selection.selecting ? selectionActions : browseActions}
      />

      <div
        className={styles.body}
        ref={scrollRef}
      >
        {selection.error ? (
          <div className={styles.inlineError}>
            <Banner type="danger" description={selection.error} closeIcon={null} />
          </div>
        ) : null}
        {album.isError ? (
          <div className={styles.state}>
            <Banner
              type="danger"
              description={describe(album.error)}
              closeIcon={null}
            />
            <Button onClick={() => void album.refetch()}>重试</Button>
          </div>
        ) : list.isError ? (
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
            {Array.from({ length: 12 }).map((_, index) => (
              <Skeleton.Image
                key={index}
                style={{ width: density, height: density, borderRadius: 4 }}
              />
            ))}
          </div>
        ) : assets.length === 0 ? (
          <div className={styles.state}>
            <Empty
              title="相册里还没有照片"
              description="在时间轴中选择照片，然后添加到这个相册。"
            >
              <Link to="/photos">
                <Button theme="solid" type="primary" icon={<IconImage aria-hidden />}>
                  去时间轴挑选
                </Button>
              </Link>
            </Empty>
          </div>
        ) : (
          <PhotoGrid
            assets={assets}
            density={density}
            grouping="none"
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
            onReorder={readOnly ? undefined : (from, to) => void reorder(from, to)}
            hasMore={list.hasNextPage}
            onLoadMore={() => {
              if (list.hasNextPage && !list.isFetchingNextPage) {
                void list.fetchNextPage();
              }
            }}
          />
        )}
      </div>

      <MarqueeOverlay rect={marqueeRect} />

      {viewerIndex !== null && assets[viewerIndex] ? (
        <PhotoViewer
          assets={assets}
          index={viewerIndex}
          trashMode={false}
          onIndexChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      ) : null}

      <InputDialog
        visible={dialog === "rename"}
        title="重命名相册"
        label="名称"
        initialValue={collection?.title ?? ""}
        confirmText="保存"
        busy={busy}
        error={error}
        onSubmit={(title) => void rename(title)}
        onCancel={() => setDialog(null)}
      />

      <AlbumPickerDialog
        visible={moveOpen}
        title="移动到相册"
        exclude={collection?.id}
        busy={moving}
        onClose={() => setMoveOpen(false)}
        onPick={(target) => void moveToAlbum(target)}
        onCreate={(title) => void createAndMove(title)}
      />

      <MoveCollectionDialog
        visible={dialog === "move"}
        title={`移动「${collection?.title ?? ""}」`}
        folders={(folders.data?.items ?? []).filter((item) =>
          item.source.startsWith("cloud:"),
        )}
        currentParent={collection?.parent ?? null}
        busy={busy}
        onCancel={() => setDialog(null)}
        onMove={(parent) => void move(parent)}
      />
    </div>
  );
}
