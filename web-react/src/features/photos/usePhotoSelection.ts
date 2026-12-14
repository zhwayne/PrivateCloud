import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, describe } from "@/api/client";
import {
  selectionAction,
  selectionExportUrl,
  selectionStats,
  type AssetScope,
  type PhotoAction,
} from "@/api/photos";
import { Modal, Toast } from "@douyinfe/semi-ui";
import type { Asset, SelectionStats } from "@/api/types";
import {
  deserializeSelection,
  emptySelection,
  has as hasRow,
  invertSelection,
  isEmpty,
  isLocal,
  rangeSelection,
  serializeSelection,
  type SelectionTerm,
  toggleRow,
  wholeSelection,
  withTerm,
  type SelectionModel,
} from "@/lib/selection";
import { useDebounced } from "@/lib/useDebounced";
import { queryKeys } from "@/app/queryKeys";
import { browserDownload, startDownload } from "@/stores/transfers";

type ExecuteExtra = {
  title?: string;
  taken?: string;
  target?: string;
  target_revision?: number;
  album?: string;
};

/**
 * 图库选择状态。
 * 选择只保存范围描述，数量与快照由服务端解析；确认时固定数量与快照，
 * 防止确认期间新增或删除的资源被纳入批量动作。
 */
export function usePhotoSelection(scope: AssetScope, scopeKey: string) {
  const client = useQueryClient();
  const anchorRef = useRef<Asset | null>(null);
  const [model, setModel] = useState<SelectionModel>(emptySelection);
  const [selecting, setSelecting] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    anchorRef.current = null;
    setModel(emptySelection());
    setSelecting(false);
  }, [scopeKey]);

  const serialized = useMemo(
    () => JSON.stringify(serializeSelection(model)),
    [model],
  );
  const debounced = useDebounced(serialized, 220);

  const stats = useQuery({
    queryKey: queryKeys.selection(scope, debounced),
    queryFn: () =>
      selectionStats(scope, deserializeSelection(JSON.parse(debounced))),
    enabled: debounced !== "{}",
    staleTime: 8_000,
  });

  const localCount = isLocal(model)
    ? model.plus.filter((term) => "id" in term).length -
      model.minus.filter((term) => "id" in term).length
    : null;
  const empty = isEmpty(model);
  const count = empty ? 0 : (localCount ?? stats.data?.count ?? null);

  const has = useCallback(
    (asset: Asset) =>
      hasRow(model, {
        id: asset.id,
        order_key: asset.order_key,
        taken: asset.taken,
      }),
    [model],
  );

  const reset = useCallback(() => {
    anchorRef.current = null;
    setModel(emptySelection());
    setSelecting(false);
    setError("");
  }, []);

  const toggle = useCallback((asset: Asset, event?: { shiftKey?: boolean }) => {
    setSelecting(true);
    setModel((current) => {
      const row = {
        id: asset.id,
        order_key: asset.order_key,
        taken: asset.taken,
      };
      // listAssets 已补上唯一 ID，再次拼接会让服务端遗漏 Shift 范围端点。
      const anchored = anchorRef.current;
      if (event?.shiftKey && anchored) {
        return rangeSelection(
          current,
          anchored.order_key,
          row.order_key,
          false,
        );
      }
      anchorRef.current = asset;
      return toggleRow(current, row);
    });
  }, []);

  const include = useCallback((assets: Asset[]) => {
    setSelecting(true);
    setModel((current) => {
      let next = current;
      for (const asset of assets) {
        next = toggleRow(next, {
          id: asset.id,
          order_key: asset.order_key,
          taken: asset.taken,
        });
      }
      return next;
    });
  }, []);

  const selectAll = useCallback(() => {
    setSelecting(true);
    setModel(wholeSelection());
  }, []);

  const invert = useCallback(() => {
    setSelecting(true);
    setModel((current) => invertSelection(current));
  }, []);

  const selectDay = useCallback((from: number, to: number, on: boolean) => {
    setSelecting(true);
    setModel((current) => withTerm(current, { from, to }, on));
  }, []);

  /** 框选用：按当前可见资产生成单项条件；additive 时与已有选择合并。 */
  const selectAssets = useCallback((assetIds: string[], additive: boolean) => {
    if (assetIds.length === 0) return;
    setSelecting(true);
    setModel((current) => {
      const terms = assetIds.map((id) => ({ id }));
      if (!additive) return { all: false, plus: terms, minus: [] };
      const keep = (term: SelectionTerm) =>
        !("id" in term && assetIds.includes(term.id));
      return {
        all: current.all,
        plus: current.all
          ? current.plus
          : [...current.plus.filter(keep), ...terms],
        minus: current.minus.filter(keep),
      };
    });
  }, []);

  const selectDayAssets = useCallback((assets: Asset[], on: boolean) => {
    setSelecting(true);
    setModel((current) => {
      let next = current;
      for (const asset of assets) {
        next = on
          ? withTerm(next, { id: asset.id }, true)
          : withTerm(next, { id: asset.id }, false);
      }
      return next;
    });
  }, []);

  const executeModel = useCallback(
    async (
      target: SelectionModel,
      action: PhotoAction,
      extra: ExecuteExtra = {},
      confirmed?: SelectionStats,
    ) => {
      setExecuting(true);
      setError("");
      try {
        // 确认后不能重新统计，否则期间新增的资源会绕过用户确认。
        const current = confirmed ?? (await selectionStats(scope, target));
        if (current.count === 0) throw new Error("没有可操作的项");
        const result = await selectionAction(scope, target, {
          action,
          count: current.count,
          snapshot: current.snapshot,
          ...extra,
        });
        await Promise.all([
          client.invalidateQueries({ queryKey: ["assets"] }),
          client.invalidateQueries({ queryKey: ["search-assets"] }),
          client.invalidateQueries({ queryKey: ["albums"] }),
          client.invalidateQueries({ queryKey: ["collection"] }),
          client.invalidateQueries({ queryKey: ["photo-usage"] }),
          client.invalidateQueries({ queryKey: ["selection"] }),
          client.invalidateQueries({ queryKey: ["trash-summary"] }),
          client.invalidateQueries({ queryKey: ["status"] }),
        ]);
        anchorRef.current = null;
        setModel(emptySelection());
        setSelecting(false);
        return { count: current.count, album: result.album };
      } catch (cause) {
        if (cause instanceof ApiError && cause.status === 412) {
          setError("照片范围已变化，请重新确认后操作");
          void stats.refetch();
        } else {
          setError(describe(cause));
        }
        throw cause;
      } finally {
        setExecuting(false);
      }
    },
    [client, scope, stats],
  );

  const execute = useCallback(
    (action: PhotoAction, extra: ExecuteExtra = {}) =>
      executeModel(model, action, extra),
    [executeModel, model],
  );

  const confirmRemoval = async (action: "trash" | "purge" = "trash") => {
    try {
      const total = await selectionStats(scope, model);
      if (!total.count) {
        Toast.info("没有可操作的项");
        return;
      }
      const purge = action === "purge";
      Modal.confirm({
        title: purge
          ? `永久删除 ${total.count} 项照片？`
          : `将 ${total.count} 项照片移到回收站？`,
        content: purge
          ? "全部版本和原件引用都会被清除，无法恢复。"
          : "照片会从时间轴与所有相册视图中隐藏，可以随时恢复。",
        okText: purge ? "永久删除" : "移到回收站",
        cancelText: "取消",
        okButtonProps: { type: "danger" },
        onOk: async () => {
          try {
            const result = await executeModel(model, action, {}, total);
            Toast.success(
              `${purge ? "已永久删除" : "已移到回收站"} ${result.count} 项`,
            );
          } catch (error) {
            Toast.error(describe(error));
          }
        },
      });
    } catch (error) {
      Toast.error(describe(error));
    }
  };

  const executeAll = useCallback(
    (action: "restore" | "purge", confirmed: SelectionStats) =>
      executeModel(wholeSelection(), action, {}, confirmed),
    [executeModel],
  );

  const exportSelection = useCallback(async () => {
    const url = selectionExportUrl(scope, model);
    const name = `PrivateCloud-照片-${new Date().toISOString().slice(0, 10)}.zip`;
    const result = await startDownload(url, name);
    if (result === "unsupported") browserDownload(url, name);
  }, [model, scope]);

  return {
    model,
    setModel,
    selecting,
    setSelecting,
    count,
    has,
    stats: stats.data,
    statsLoading: stats.isFetching,
    executing,
    error,
    reset,
    toggle,
    include,
    selectAll,
    invert,
    selectDay,
    selectDayAssets,
    selectAssets,
    execute,
    executeAll,
    confirmRemoval,
    exportSelection,
  };
}
