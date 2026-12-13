import { useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Banner, Button, Dropdown, Empty, Modal, Skeleton, Toast } from "@douyinfe/semi-ui";
import {
  IconChevronRight,
  IconFolder,
  IconPlus,
  IconSearch,
} from "@douyinfe/semi-icons";
import { describe } from "@/api/client";
import * as photosApi from "@/api/photos";
import type { Collection } from "@/api/types";
import { queryKeys } from "@/app/queryKeys";
import { PageHeader } from "@/components/layout/PageHeader";
import { InputDialog } from "@/components/ui/InputDialog";
import { formatCount } from "@/lib/format";
import { AssetThumb } from "@/features/photos/AssetThumb";
import {
  CreateCollectionDialog,
  MoveCollectionDialog,
} from "./CollectionDialogs";
import styles from "./AlbumsPage.module.css";

type Dialog =
  | { type: "create"; kind: "album" | "folder" }
  | { type: "rename"; collection: Collection }
  | { type: "move"; collection: Collection }
  | null;

export function AlbumsPage() {
  const [params, setParams] = useSearchParams();
  const client = useQueryClient();
  const navigate = useNavigate();
  const folder = params.get("folder");
  const sourceMode = params.get("source") === "1";
  const [query, setQuery] = useState("");
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const albums = useQuery({
    queryKey: queryKeys.albums(),
    queryFn: () => photosApi.listAlbums(),
    staleTime: 20_000,
  });
  const folders = useQuery({
    queryKey: queryKeys.albumFolders,
    queryFn: photosApi.listAlbumFolders,
    staleTime: 20_000,
  });

  const allFolders = folders.data?.items ?? [];
  const allAlbums = albums.data?.items ?? [];

  const sourcePrefix = "cloud:";
  const isCloud = (collection: Collection) =>
    collection.source.startsWith(sourcePrefix);

  const currentFolder = folder
    ? (allFolders.find((item) => item.id === folder) ?? null)
    : null;

  const displayFolders = useMemo(
    () =>
      allFolders.filter(
        (item) =>
          (folder ? item.parent === folder : item.parent === null) &&
          isCloud(item) === !sourceMode,
      ),
    [allFolders, folder, sourceMode],
  );

  const displayAlbums = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allAlbums.filter((item) => {
      const parentMatches = folder ? item.parent === folder : item.parent === null;
      if (!parentMatches) return false;
      if (isCloud(item) !== !sourceMode) return false;
      return needle ? item.title.toLowerCase().includes(needle) : true;
    });
  }, [allAlbums, folder, query, sourceMode]);

  const trail = useMemo(() => {
    const chain: Collection[] = [];
    let current = currentFolder;
    const seen = new Set<string>();
    while (current && !seen.has(current.id)) {
      seen.add(current.id);
      chain.unshift(current);
      current = current.parent
        ? (allFolders.find((item) => item.id === current!.parent) ?? null)
        : null;
    }
    return chain;
  }, [allFolders, currentFolder]);

  const goFolder = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("folder", id);
    else next.delete("folder");
    setParams(next, { replace: false });
  };

  const switchMode = (source: boolean) => {
    const next = new URLSearchParams();
    if (source) next.set("source", "1");
    setParams(next);
  };

  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["albums"] });
    void client.invalidateQueries({ queryKey: ["album-folders"] });
    void client.invalidateQueries({ queryKey: ["collection"] });
  };

  const run = async (action: () => Promise<unknown>, success: string) => {
    setBusy(true);
    setError("");
    try {
      await action();
      Toast.success(success);
      setDialog(null);
      refresh();
    } catch (cause) {
      const message = describe(cause);
      setError(message);
      Toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const create = (title: string) => {
    if (!dialog || dialog.type !== "create") return;
    const kind = dialog.kind;
    void run(
      () => photosApi.createCollection(kind, title, folder ?? null),
      kind === "album" ? "相册已创建" : "文件夹已创建",
    );
  };

  const rename = (title: string) => {
    if (!dialog || dialog.type !== "rename") return;
    const target = dialog.collection;
    void run(
      () =>
        photosApi.patchCollection(
          target.kind,
          target.id,
          { title, parent: target.parent },
          target.revision,
        ),
      "已重命名",
    );
  };

  const move = (parent: string | null) => {
    if (!dialog || dialog.type !== "move") return;
    const target = dialog.collection;
    void run(
      () =>
        photosApi.patchCollection(
          target.kind,
          target.id,
          { title: target.title, parent },
          target.revision,
        ),
      "已移动",
    );
  };

  const removeCollection = (collection: Collection) => {
    photosApi
      .deleteCollection(collection.kind, collection.id, collection.revision)
      .then(() => {
        Toast.success("已删除");
        refresh();
      })
      .catch((cause) => Toast.error(describe(cause)));
  };

  const copy = (collection: Collection) => {
    void run(
      () =>
        photosApi.copyAlbum(
          collection.id,
          `${collection.title} 副本`,
          collection.revision,
        ),
      "已复制相册",
    );
  };

  const clearCover = (collection: Collection) => {
    void run(
      () => photosApi.clearAlbumCover(collection.id, collection.revision),
      "已恢复自动封面",
    );
  };

  const menuFor = (collection: Collection) => (
    <Dropdown.Menu>
      <Dropdown.Item onClick={() => navigate(`/albums/${collection.id}`)}>
        打开
      </Dropdown.Item>
      {isCloud(collection) ? (
        <>
          <Dropdown.Item
            onClick={() => {
              setError("");
              setDialog({ type: "rename", collection });
            }}
          >
            重命名
          </Dropdown.Item>
          <Dropdown.Item
            onClick={() => {
              setError("");
              setDialog({ type: "move", collection });
            }}
          >
            移动到…
          </Dropdown.Item>
          {collection.kind === "album" ? (
            <>
              <Dropdown.Item onClick={() => copy(collection)}>
                复制相册
              </Dropdown.Item>
              <Dropdown.Item onClick={() => clearCover(collection)}>
                恢复自动封面
              </Dropdown.Item>
            </>
          ) : null}
          <Dropdown.Divider />
          <Dropdown.Item
            type="danger"
            onClick={() => {
              Modal.confirm({
                title: `删除「${collection.title}」？`,
                content:
                  collection.kind === "album"
                    ? "只会移除相册和成员关系，照片仍保留在图库中。"
                    : "仅空文件夹可以删除；如果仍有子项，请先移走或删除子项。",
                okText: "删除",
                cancelText: "取消",
                okButtonProps: { type: "danger" },
                onOk: () => removeCollection(collection),
              });
            }}
          >
            删除
          </Dropdown.Item>
        </>
      ) : (
        <Dropdown.Item disabled>手机来源只读</Dropdown.Item>
      )}
    </Dropdown.Menu>
  );

  const hasData = allAlbums.length > 0 || allFolders.length > 0;
  const loading = albums.isPending || folders.isPending;
  const failed = albums.error ?? folders.error;

  return (
    <div className={styles.page}>
      <PageHeader
        left={
          <div className={styles.titleBlock}>
            <h1 className={styles.title}>相册</h1>
            <span className={styles.subtitle}>
              {sourceMode ? "手机来源相册只读" : "云端相册可自由整理"}
            </span>
          </div>
        }
        actions={
          <div className={styles.actions}>
            <div className={styles.search}>
              <IconSearch />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索相册"
                aria-label="搜索相册"
              />
            </div>
            {!sourceMode ? (
              <>
                <Button
                  theme="borderless"
                  icon={<IconPlus aria-hidden />}
                  onClick={() => {
                    setError("");
                    setDialog({ type: "create", kind: "folder" });
                  }}
                >
                  <span className={styles.actionText}>新建文件夹</span>
                </Button>
                <Button
                  theme="solid"
                  type="primary"
                  icon={<IconPlus aria-hidden />}
                  onClick={() => {
                    setError("");
                    setDialog({ type: "create", kind: "album" });
                  }}
                >
                  新建相册
                </Button>
              </>
            ) : null}
          </div>
        }
      />

      <div className={styles.toolbar}>
        <nav className={styles.crumbs} aria-label="相册路径">
          <button
            type="button"
            className={styles.crumb}
            onClick={() => goFolder(null)}
          >
            {sourceMode ? "手机来源" : "全部相册"}
          </button>
          {trail.map((node) => (
            <span key={node.id} className={styles.crumbWrap}>
              <IconChevronRight className={styles.crumbSep} />
              <button
                type="button"
                className={styles.crumb}
                onClick={() => goFolder(node.id)}
              >
                {node.title}
              </button>
            </span>
          ))}
        </nav>
        <div className={styles.mode} role="tablist" aria-label="相册来源">
          <button
            type="button"
            role="tab"
            aria-selected={!sourceMode}
            data-active={!sourceMode}
            onClick={() => switchMode(false)}
          >
            云端相册
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={sourceMode}
            data-active={sourceMode}
            onClick={() => switchMode(true)}
          >
            手机来源
          </button>
        </div>
      </div>

      <div className={styles.body}>
        {failed ? (
          <div className={styles.state}>
            <Banner type="danger" description={describe(failed)} closeIcon={null} />
            <Button
              onClick={() => {
                void albums.refetch();
                void folders.refetch();
              }}
            >
              重试
            </Button>
          </div>
        ) : loading ? (
          <div className={styles.skeleton}>
            {Array.from({ length: 8 }).map((_, index) => (
              <Skeleton.Image key={index} style={{ width: "100%", height: 132, borderRadius: 8 }} />
            ))}
          </div>
        ) : !hasData ? (
          <div className={styles.state}>
            <Empty
              title={sourceMode ? "还没有手机来源相册" : "还没有相册"}
              description={
                sourceMode
                  ? "iPhone 完成一次备份后，来源相册结构会出现在这里。"
                  : "新建相册，把照片按旅行、家人或项目整理起来。"
              }
            >
              {!sourceMode ? (
                <Button
                  theme="solid"
                  type="primary"
                  onClick={() => {
                    setError("");
                    setDialog({ type: "create", kind: "album" });
                  }}
                >
                  新建相册
                </Button>
              ) : null}
            </Empty>
          </div>
        ) : (
          <>
            {displayFolders.length > 0 ? (
              <section className={styles.section}>
                <h2 className={styles.sectionTitle}>文件夹</h2>
                <div className={styles.grid}>
                  {displayFolders.map((collection) => (
                    <Dropdown
                      key={collection.id}
                      trigger="contextMenu"
                      position="bottomLeft"
                      render={menuFor(collection)}
                    >
                      <button
                        type="button"
                        className={styles.folderCard}
                        onClick={() => goFolder(collection.id)}
                      >
                        <span className={styles.folderIcon}>
                          <IconFolder />
                        </span>
                        <span className={styles.cardTitle} title={collection.title}>
                          {collection.title}
                        </span>
                        <span className={styles.cardSub}>
                          {allAlbums.filter((item) => item.parent === collection.id).length +
                            allFolders.filter((item) => item.parent === collection.id).length}{" "}
                          项
                        </span>
                      </button>
                    </Dropdown>
                  ))}
                </div>
              </section>
            ) : null}

            <section className={styles.section}>
              <h2 className={styles.sectionTitle}>相册</h2>
              {displayAlbums.length === 0 ? (
                <p className={styles.emptyLine}>
                  {query ? "没有匹配的相册" : "这个位置还没有相册。"}
                </p>
              ) : (
                <div className={styles.grid}>
                  {displayAlbums.map((collection) => (
                    <Dropdown
                      key={collection.id}
                      trigger="contextMenu"
                      position="bottomLeft"
                      render={menuFor(collection)}
                    >
                      <Link
                        to={`/albums/${collection.id}`}
                        className={styles.albumCard}
                      >
                        <span className={styles.cover}>
                          {collection.cover ? (
                            <AssetThumb
                              assetId={collection.cover}
                              size={640}
                            />
                          ) : (
                            <span className={styles.coverEmpty}>
                              <IconFolder />
                            </span>
                          )}
                        </span>
                        <span className={styles.albumMeta}>
                          <span className={styles.cardTitle} title={collection.title}>
                            {collection.title}
                          </span>
                          <span className={styles.cardSub}>
                            {formatCount(collection.asset_count)}
                            {!isCloud(collection) ? " · 只读" : ""}
                          </span>
                        </span>
                      </Link>
                    </Dropdown>
                  ))}
                </div>
              )}
            </section>
          </>
        )}
      </div>

      <CreateCollectionDialog
        visible={dialog?.type === "create"}
        kind={dialog?.type === "create" ? dialog.kind : "album"}
        busy={busy}
        onCancel={() => setDialog(null)}
        onSubmit={create}
      />

      <InputDialog
        visible={dialog?.type === "rename"}
        title="重命名"
        label="名称"
        initialValue={dialog?.type === "rename" ? dialog.collection.title : ""}
        confirmText="保存"
        busy={busy}
        error={error}
        onSubmit={rename}
        onCancel={() => setDialog(null)}
      />

      <MoveCollectionDialog
        visible={dialog?.type === "move"}
        title={dialog?.type === "move" ? `移动「${dialog.collection.title}」` : "移动"}
        folders={allFolders.filter((item) => isCloud(item))}
        excludeId={dialog?.type === "move" ? dialog.collection.id : undefined}
        currentParent={dialog?.type === "move" ? dialog.collection.parent : null}
        busy={busy}
        onCancel={() => setDialog(null)}
        onMove={move}
      />
    </div>
  );
}
