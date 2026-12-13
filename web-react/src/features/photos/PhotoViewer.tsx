import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  DatePicker,
  Modal,
  Skeleton,
  Toast,
} from "@douyinfe/semi-ui";
import {
  IconChevronLeft,
  IconChevronRight,
  IconClose,
  IconDelete,
  IconDownload,
  IconFolder,
  IconHeartStroked,
  IconInfoCircle,
  IconPlayCircle,
  IconRefresh,
} from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import {
  assetPreviewUrl,
  getAsset,
  listAlbums,
  patchAsset,
  photoActions,
  resourceContentUrl,
} from "@/api/photos";
import type { Asset, AssetDetail, Resource } from "@/api/types";
import { queryKeys } from "@/app/queryKeys";
import { browserDownload, startDownload } from "@/stores/transfers";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";
import styles from "./PhotoViewer.module.css";

type Props = {
  assets: Asset[];
  index: number;
  trashMode: boolean;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onAddToAlbum?: (asset: Asset) => void;
};

const ROLE_LABEL: Record<string, string> = {
  photo: "照片",
  pairedVideo: "实况视频",
  original: "原件",
};

function isVideoResource(resource: Resource | undefined) {
  return Boolean(resource?.media_type?.startsWith("video/"));
}

/** 原件下载沿用统一任务面板；不支持流式写入的浏览器回退到原生下载。 */
async function saveResource(resource: Resource) {
  const url = resourceContentUrl(resource.id);
  const result = await startDownload(url, resource.name, resource.size);
  if (result === "unsupported") {
    browserDownload(url, resource.name);
    Toast.info("浏览器将直接下载，无法在传输面板显示进度");
  }
}

function useAlbums(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.albums(),
    queryFn: () => listAlbums(),
    enabled,
    staleTime: 60_000,
  });
}

function InfoRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={styles.infoRow}>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function InfoPanel({
  detail,
  trashMode,
  onChanged,
}: {
  detail: AssetDetail | undefined;
  trashMode: boolean;
  onChanged: () => void;
}) {
  const client = useQueryClient();
  const [caption, setCaption] = useState("");
  const [saving, setSaving] = useState(false);
  const [taken, setTaken] = useState<Date | null>(null);
  const albums = useAlbums(true);

  useEffect(() => {
    setCaption(detail?.caption ?? "");
  }, [detail?.id, detail?.caption]);

  const albumNames = useMemo(() => {
    const map = new Map<string, string>();
    for (const album of albums.data?.items ?? []) map.set(album.id, album.title);
    return detail?.albums.map((id) => map.get(id) ?? "相册").join("、") ?? "";
  }, [albums.data, detail?.albums]);

  if (!detail) {
    return (
      <div className={styles.infoLoading}>
        <Skeleton placeholder={<Skeleton.Paragraph rows={8} />} loading />
      </div>
    );
  }

  const main = detail.resources.find((resource) => resource.role === "photo")
    ?? detail.resources[0];
  const width = detail.metadata?.width;
  const height = detail.metadata?.height;
  const duration = detail.metadata?.duration;
  const adjusted =
    detail.adjusted_taken && detail.adjusted_taken !== detail.original_taken;

  const saveCaption = async () => {
    setSaving(true);
    try {
      await patchAsset(detail.id, { caption }, detail.revision);
      Toast.success("说明已保存");
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.asset(detail.id) }),
        client.invalidateQueries({ queryKey: ["assets"] }),
      ]);
      onChanged();
    } catch (error) {
      Toast.error(describe(error));
    } finally {
      setSaving(false);
    }
  };

  const saveTaken = async (next: Date | null) => {
    if (!next) return;
    try {
      await photoActions({
        action: "set_taken",
        items: [{ id: detail.id, revision: detail.revision }],
        taken: next.toISOString(),
      });
      Toast.success("已校正拍摄时间");
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.asset(detail.id) }),
        client.invalidateQueries({ queryKey: ["assets"] }),
      ]);
      onChanged();
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const resetTaken = async () => {
    try {
      await photoActions({
        action: "reset_taken",
        items: [{ id: detail.id, revision: detail.revision }],
      });
      Toast.success("已恢复来源时间");
      await client.invalidateQueries({ queryKey: queryKeys.asset(detail.id) });
      onChanged();
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  return (
    <div className={styles.info}>
      <section className={styles.infoSection}>
        <h3 className={styles.infoTitle}>信息</h3>
        <dl className={styles.infoList}>
          <InfoRow label="拍摄时间">
            {formatDateTime(detail.taken)}
            {adjusted ? <span className={styles.badge}>已校正</span> : null}
          </InfoRow>
          <InfoRow label="来源">
            {detail.source?.startsWith("cloud:") ? "云端上传" : "设备备份"}
          </InfoRow>
          <InfoRow label="类型">
            {detail.kind === "video"
              ? "视频"
              : detail.kind === "live"
                ? "实况照片"
                : detail.kind === "raw"
                  ? "RAW"
                  : "照片"}
          </InfoRow>
          <InfoRow label="尺寸">
            {typeof width === "number" && typeof height === "number"
              ? `${width} × ${height}`
              : "—"}
          </InfoRow>
          {typeof duration === "number" ? (
            <InfoRow label="时长">{formatDuration(duration)}</InfoRow>
          ) : null}
          <InfoRow label="大小">{formatBytes(main?.size)}</InfoRow>
          <InfoRow label="相册">{albumNames || "未加入自建相册"}</InfoRow>
        </dl>
      </section>

      <section className={styles.infoSection}>
        <h3 className={styles.infoTitle}>原件</h3>
        <ul className={styles.resources}>
          {detail.resources.map((resource) => (
            <li key={resource.id} className={styles.resource}>
              <div className={styles.resourceMeta}>
                <span className={styles.resourceName} title={resource.name}>
                  {resource.name}
                </span>
                <span className={styles.resourceSub}>
                  {ROLE_LABEL[resource.role] ?? resource.role} ·{" "}
                  {formatBytes(resource.size)}
                </span>
              </div>
              <Button
                icon={<IconDownload aria-hidden />}
                size="small"
                aria-label="下载原件"
                onClick={() => void saveResource(resource)}
              />
            </li>
          ))}
        </ul>
      </section>

      {!trashMode ? (
        <>
          <section className={styles.infoSection}>
            <h3 className={styles.infoTitle}>说明</h3>
            <textarea
              className={styles.caption}
              aria-label="照片说明"
              value={caption}
              maxLength={2048}
              placeholder="为这张照片添加说明"
              onChange={(event) => setCaption(event.target.value)}
            />
            <div className={styles.captionFooter}>
              <span>{[...caption].length} / 2048</span>
              <Button
                size="small"
                theme="light"
                type="primary"
                loading={saving}
                disabled={caption === detail.caption}
                onClick={() => void saveCaption()}
              >
                保存
              </Button>
            </div>
          </section>

          <section className={styles.infoSection}>
            <h3 className={styles.infoTitle}>校正拍摄时间</h3>
            <div className={styles.takenRow}>
              <DatePicker
                type="dateTime"
                value={taken ?? undefined}
                onChange={(next) => {
                  const date = next as Date;
                  setTaken(date);
                  void saveTaken(date);
                }}
                placeholder="选择正确的拍摄时间"
                style={{ flex: 1 }}
              />
              {adjusted ? (
                <Button
                  icon={<IconRefresh aria-hidden />}
                  onClick={() => void resetTaken()}
                  aria-label="恢复来源时间"
                />
              ) : null}
            </div>
            <p className={styles.takenHint}>
              只影响云端展示与时间轴排序，不修改原件与手机图库。
            </p>
          </section>
        </>
      ) : (
        <p className={styles.trashHint}>
          回收站中的照片可以恢复或永久删除；恢复前只能预览。
        </p>
      )}
    </div>
  );
}

/**
 * 沉浸式照片查看器。
 * 覆盖层内完成切换、收藏、加入相册、下载与信息查看，不退出当前浏览流程。
 */
export function PhotoViewer({
  assets,
  index,
  trashMode,
  onIndexChange,
  onClose,
  onAddToAlbum,
}: Props) {
  const client = useQueryClient();
  const asset = assets[index];
  const [info, setInfo] = useState(false);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [playingLive, setPlayingLive] = useState(false);
  const [imageError, setImageError] = useState(false);
  const stage = useRef<HTMLDivElement | null>(null);
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null);

  const detail = useQuery({
    queryKey: queryKeys.asset(asset?.id ?? ""),
    queryFn: () => getAsset(asset!.id),
    enabled: Boolean(asset),
    staleTime: 15_000,
  });

  const reset = useCallback(() => {
    setScale(1);
    setOffset({ x: 0, y: 0 });
    setPlayingLive(false);
    setImageError(false);
  }, []);

  useEffect(() => {
    reset();
  }, [asset?.id, reset]);

  // 相邻照片的展示副本提前解码，切换时不出现等待。
  useEffect(() => {
    for (const neighbour of [assets[index - 1], assets[index + 1]]) {
      if (!neighbour) continue;
      const image = new Image();
      image.src = assetPreviewUrl(neighbour.id);
    }
  }, [assets, index]);

  useEffect(() => {
    const element = stage.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.12 : 0.89;
      setScale((current) => {
        const next = Math.min(6, Math.max(1, current * factor));
        if (next === 1) setOffset({ x: 0, y: 0 });
        return next;
      });
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const primary = detail.data?.resources.find((item) => item.role === "photo")
    ?? detail.data?.resources[0];
  const videoResource = detail.data?.resources.find(
    (item) => item.role === "pairedVideo" || (item.role !== "photo" && isVideoResource(item)),
  );
  const isVideo = asset?.kind === "video";
  const isLive = asset?.kind === "live";

  const toggleFavorite = async () => {
    if (!asset) return;
    try {
      await patchAsset(asset.id, { favorite: !asset.favorite }, asset.revision);
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.asset(asset.id) }),
        client.invalidateQueries({ queryKey: ["assets"] }),
      ]);
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const remove = () => {
    if (!asset) return;
    Modal.confirm({
      title: trashMode ? "永久删除这张照片？" : "将这张照片移到回收站？",
      content: trashMode
        ? "永久删除会清除全部版本和原件引用，且无法恢复。"
        : "照片会从时间轴和相册视图中隐藏，可以随时恢复。",
      okText: trashMode ? "永久删除" : "移到回收站",
      cancelText: "取消",
      okButtonProps: { type: "danger" },
      onOk: async () => {
        try {
          await photoActions({
            action: trashMode ? "purge" : "trash",
            items: [{ id: asset.id, revision: asset.revision }],
          });
          await Promise.all([
            client.invalidateQueries({ queryKey: ["assets"] }),
            client.invalidateQueries({ queryKey: ["albums"] }),
            client.invalidateQueries({ queryKey: ["status"] }),
          ]);
          Toast.success(trashMode ? "已永久删除" : "已移到回收站");
          onClose();
        } catch (error) {
          Toast.error(describe(error));
        }
      },
    });
  };

  const restore = async () => {
    if (!asset) return;
    try {
      await photoActions({
        action: "restore",
        items: [{ id: asset.id, revision: asset.revision }],
      });
      await Promise.all([
        client.invalidateQueries({ queryKey: ["assets"] }),
        client.invalidateQueries({ queryKey: ["trash-summary"] }),
      ]);
      Toast.success("已恢复");
      onClose();
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const download = async () => {
    if (!primary) return;
    await saveResource(primary);
  };

  const go = useCallback(
    (delta: number) => {
      const next = index + delta;
      if (next < 0 || next >= assets.length) return;
      onIndexChange(next);
    },
    [assets.length, index, onIndexChange],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea")) return;
      switch (event.key) {
        case "Escape":
          event.stopPropagation();
          if (info) setInfo(false);
          else onClose();
          break;
        case "ArrowLeft":
          event.preventDefault();
          event.stopPropagation();
          go(-1);
          break;
        case "ArrowRight":
          event.preventDefault();
          event.stopPropagation();
          go(1);
          break;
        case "i":
          setInfo((current) => !current);
          break;
        case "f":
          void toggleFavorite();
          break;
        case "Delete":
          remove();
          break;
        default:
          break;
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  if (!asset) return null;

  const imageSrc = isVideo
    ? null
    : playingLive && videoResource
      ? null
      : assetPreviewUrl(asset.id);

  return (
    <Modal
      visible
      onCancel={onClose}
      footer={null}
      closable={false}
      maskClosable={false}
      width="100vw"
      className={styles.modal}
      modalContentClass={styles.modalContent}
      style={{
        top: 0,
        margin: 0,
        padding: 0,
        height: "100dvh",
        maxWidth: "none",
        background: "transparent",
        boxShadow: "none",
      }}
      bodyStyle={{
        padding: 0,
        height: "100dvh",
        borderRadius: 0,
        background: "var(--pc-photo-bg)",
      }}
    >
      {/* 查看器固定为深色界面，内部 Semi 组件使用暗色令牌，避免白底输入框突兀。 */}
      <div className={`${styles.viewer} semi-always-dark`}>
        <header className={styles.top}>
          <button
            type="button"
            className={styles.iconButton}
            onClick={onClose}
            aria-label="关闭预览"
          >
            <IconClose />
          </button>
          <div className={styles.title}>
            <span>{formatDateTime(asset.taken)}</span>
            {asset.caption ? (
              <span className={styles.titleCaption}>{asset.caption}</span>
            ) : null}
          </div>
          <div className={styles.topActions}>
            {trashMode ? (
              <Button theme="borderless" onClick={() => void restore()}>
                恢复
              </Button>
            ) : null}
            <button
              type="button"
              className={styles.iconButton}
              data-favorite={Boolean(asset.favorite)}
              onClick={() => void toggleFavorite()}
              aria-label={asset.favorite ? "取消收藏" : "收藏"}
              title={asset.favorite ? "取消收藏" : "收藏"}
            >
              <IconHeartStroked />
            </button>
            {!trashMode && onAddToAlbum ? (
              <button
                type="button"
                className={styles.iconButton}
                onClick={() => onAddToAlbum(asset)}
                aria-label="添加到相册"
                title="添加到相册"
              >
                <IconFolder />
              </button>
            ) : null}
            <button
              type="button"
              className={styles.iconButton}
              onClick={() => void download()}
              aria-label="下载原件"
              title="下载原件"
            >
              <IconDownload />
            </button>
            <button
              type="button"
              className={styles.iconButton}
              data-open={info}
              onClick={() => setInfo((current) => !current)}
              aria-label="照片信息"
              title="照片信息"
            >
              <IconInfoCircle />
            </button>
            <button
              type="button"
              className={`${styles.iconButton} ${styles.danger}`}
              onClick={remove}
              aria-label={trashMode ? "永久删除" : "移到回收站"}
              title={trashMode ? "永久删除" : "移到回收站"}
            >
              <IconDelete />
            </button>
          </div>
        </header>

        <div className={styles.content} data-info={info}>
          <div
            className={styles.stage}
            ref={stage}
            onDoubleClick={() => {
              setScale((current) => (current > 1 ? 1 : 2.5));
              setOffset({ x: 0, y: 0 });
            }}
            onPointerDown={(event) => {
              if (scale <= 1) return;
              drag.current = {
                x: event.clientX,
                y: event.clientY,
                ox: offset.x,
                oy: offset.y,
              };
              event.currentTarget.setPointerCapture(event.pointerId);
            }}
            onPointerMove={(event) => {
              const start = drag.current;
              if (!start) return;
              setOffset({
                x: start.ox + event.clientX - start.x,
                y: start.oy + event.clientY - start.y,
              });
            }}
            onPointerUp={() => {
              drag.current = null;
            }}
          >
            {isVideo ? (
              <video
                className={styles.video}
                src={primary ? resourceContentUrl(primary.id) : undefined}
                controls
                autoPlay
                playsInline
              />
            ) : playingLive && videoResource ? (
              <video
                className={styles.media}
                src={resourceContentUrl(videoResource.id)}
                controls
                autoPlay
                playsInline
                onEnded={() => setPlayingLive(false)}
              />
            ) : imageError ? (
              <div className={styles.unavailable}>
                <p>这张照片暂时无法在浏览器中预览。</p>
                <Button
                  theme="solid"
                  type="primary"
                  icon={<IconDownload aria-hidden />}
                  onClick={() => void download()}
                >
                  下载原件
                </Button>
              </div>
            ) : (
              <img
                className={styles.media}
                src={imageSrc ?? ""}
                alt={asset.caption || "照片"}
                draggable={false}
                style={{
                  transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
                  cursor: scale > 1 ? "grab" : "default",
                }}
                onError={() => setImageError(true)}
              />
            )}

            {isLive && !playingLive ? (
              <button
                type="button"
                className={styles.liveButton}
                onClick={() => setPlayingLive(true)}
              >
                <IconPlayCircle /> 播放实况
              </button>
            ) : null}

            {index > 0 ? (
              <button
                type="button"
                className={`${styles.nav} ${styles.navLeft}`}
                onClick={() => go(-1)}
                aria-label="上一张"
              >
                <IconChevronLeft />
              </button>
            ) : null}
            {index < assets.length - 1 ? (
              <button
                type="button"
                className={`${styles.nav} ${styles.navRight}`}
                onClick={() => go(1)}
                aria-label="下一张"
              >
                <IconChevronRight />
              </button>
            ) : null}
          </div>

          {info ? (
            <aside className={styles.side} aria-label="照片信息">
              <InfoPanel
                detail={detail.data}
                trashMode={trashMode}
                onChanged={() =>
                  void client.invalidateQueries({ queryKey: ["assets"] })
                }
              />
            </aside>
          ) : null}
        </div>

        <footer className={styles.bottom}>
          <span
            className={styles.counter}
            data-testid="viewer-counter"
            aria-live="polite"
          >
            {index + 1} / {assets.length}
          </span>
          <span className={styles.hint}>
            ← → 切换 · 滚轮缩放 · 双击放大 · F 收藏 · I 信息 · Esc 关闭
          </span>
        </footer>
      </div>
    </Modal>
  );
}
