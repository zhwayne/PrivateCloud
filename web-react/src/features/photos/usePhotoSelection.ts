import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ApiError, describe } from "@/api/client";
import {
  selectionAction,
  selectionExportUrl,
  selectionStats,
  type AssetScope,
  type PhotoAction,
} from "@/api/photos";
import type { Asset } from "@/api/types";
import {
  deserializeSelection,
  emptySelection,
  has as hasRow,
  invertSelection,
  isEmpty,
  isLocal,
  rangeSelection,
  selectionKey,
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
 * 选择只保存范围描述，数量与快照由服务端解析；执行前重新统计，
 * 防止确认期间新增或删除的资源被纳入批量动作。
 */
export function usePhotoSelection(scope: AssetScope, scopeKey: string) {
  const client = useQueryClient();
  const [model, setModel] = useState<SelectionModel>(emptySelection);
  const [selecting, setSelecting] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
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
  const count = empty
    ? 0
    : (localCount ?? stats.data?.count ?? null);

  const has = useCallback(
    (asset: Asset) =>
      hasRow(model, {
        id: asset.id,
        order_key: selectionKey(asset),
        taken: asset.taken,
      }),
    [model],
  );

  const reset = useCallback(() => {
    setModel(emptySelection());
    setSelecting(false);
    setError("");
  }, []);

  const toggle = useCallback((asset: Asset, event?: { shiftKey?: boolean }) => {
    setSelecting(true);
    setModel((current) => {
      const row = {
        id: asset.id,
        order_key: selectionKey(asset),
        taken: asset.taken,
      };
      // Shift 通过顺序键区间表达，可以跨越尚未加载的分页与日期分组。
      const anchored = anchorRef.current;
      if (event?.shiftKey && anchored) {
        return rangeSelection(
          current,
          selectionKey(anchored),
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
          order_key: selectionKey(asset),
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

  const selectDay = useCallback(
    (from: number, to: number, on: boolean) => {
      setSelecting(true);
      setModel((current) => withTerm(current, { from, to }, on));
    },
    [],
  );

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
    ) => {
      setExecuting(true);
      setError("");
      try {
        // 每次执行都重新取数量与快照：界面上的数字可能已经过期。
        const current = await selectionStats(scope, target);
        if (current.count === 0) throw new Error("没有可操作的项");
        const result = await selectionAction(scope, target, {
          action,
          count: current.count,
          snapshot: current.snapshot,
          ...extra,
        });
        await Promise.all([
          client.invalidateQueries({ queryKey: ["assets"] }),
          client.invalidateQueries({ queryKey: ["albums"] }),
          client.invalidateQueries({ queryKey: ["collection"] }),
          client.invalidateQueries({ queryKey: ["photo-usage"] }),
          client.invalidateQueries({ queryKey: ["selection"] }),
          client.invalidateQueries({ queryKey: ["trash-summary"] }),
          client.invalidateQueries({ queryKey: ["status"] }),
        ]);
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

  const executeAll = useCallback(
    (action: PhotoAction, extra: ExecuteExtra = {}) =>
      executeModel(wholeSelection(), action, extra),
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
    exportSelection,
  };
}

/** 记录 Shift 连选的起点；不参与渲染，放在模块作用域避免重复状态。 */
const anchorRef: { current: Asset | null } = { current: null };

export function resetSelectionAnchor() {
  anchorRef.current = null;
}

export function setSelectionAnchor(asset: Asset) {
  anchorRef.current = asset;
}
