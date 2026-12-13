import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button, Input, Modal, Skeleton } from "@douyinfe/semi-ui";
import { IconPlus, IconSearch } from "@douyinfe/semi-icons";
import { listAlbums } from "@/api/photos";
import type { Collection } from "@/api/types";
import { queryKeys } from "@/app/queryKeys";
import { formatCount } from "@/lib/format";
import styles from "./AlbumPickerDialog.module.css";
import { AssetThumb } from "./AssetThumb";

type Props = {
  visible: boolean;
  busy: boolean;
  onClose: () => void;
  onPick: (album: Collection) => void;
  onCreate: (title: string) => void;
  title?: string;
  exclude?: string;
  allowCreate?: boolean;
};

export function AlbumPickerDialog({
  visible,
  busy,
  onClose,
  onPick,
  onCreate,
  title: heading = "添加到相册",
  exclude,
  allowCreate = true,
}: Props) {
  const [query, setQuery] = useState("");
  const [title, setTitle] = useState("");
  const albums = useQuery({
    queryKey: queryKeys.albums(),
    queryFn: () => listAlbums(),
    enabled: visible,
    staleTime: 20_000,
  });

  const items = useMemo(() => {
    const all = (albums.data?.items ?? []).filter(
      (album) =>
        album.kind === "album" &&
        album.source.startsWith("cloud:") &&
        !album.removed &&
        album.id !== exclude,
    );
    const needle = query.trim().toLowerCase();
    return needle
      ? all.filter((album) => album.title.toLowerCase().includes(needle))
      : all;
  }, [albums.data, exclude, query]);

  return (
    <Modal
      visible={visible}
      title={heading}
      onCancel={onClose}
      width={480}
      footer={null}
    >
      {allowCreate ? (
      <div className={styles.create}>
        <Input
          value={title}
          onChange={setTitle}
          placeholder="新建相册名称"
          prefix={<IconPlus aria-hidden />}
          onEnterPress={() => {
            if (!title.trim()) return;
            onCreate(title.trim());
            setTitle("");
          }}
        />
        <Button
          theme="solid"
          type="primary"
          disabled={!title.trim() || busy}
          onClick={() => {
            onCreate(title.trim());
            setTitle("");
          }}
        >
          新建
        </Button>
      </div>
      ) : null}

      <Input
        value={query}
        onChange={setQuery}
        prefix={<IconSearch aria-hidden />}
        placeholder="搜索相册"
        className={styles.search}
      />

      <div className={styles.list}>
        {albums.isPending ? (
          <Skeleton placeholder={<Skeleton.Paragraph rows={4} />} loading />
        ) : items.length === 0 ? (
          <p className={styles.empty}>
            {query ? "没有匹配的相册" : "还没有云端相册，可以在上方直接新建。"}
          </p>
        ) : (
          items.map((album) => (
            <button
              key={album.id}
              type="button"
              className={styles.row}
              disabled={busy}
              onClick={() => onPick(album)}
            >
              <span className={styles.cover}>
                {album.cover ? (
                  <AssetThumb assetId={album.cover} size={320} />
                ) : (
                  <span className={styles.coverEmpty} />
                )}
              </span>
              <span className={styles.meta}>
                <span className={styles.name}>{album.title}</span>
                <span className={styles.sub}>
                  {formatCount(album.asset_count)}
                  {album.video_count > 0 ? ` · ${album.video_count} 个视频` : ""}
                </span>
              </span>
            </button>
          ))
        )}
      </div>
    </Modal>
  );
}
