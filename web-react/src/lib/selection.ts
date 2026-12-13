/**
 * 声明式选择模型：只保存「范围 + 例外」，不保存已加载资产 ID。
 * 服务端用同一结构解析成员，因此跨分页、跨日期和未加载区域都能精确选择。
 * 选择本身与列表缓存、虚拟化窗口和图片请求完全解耦。
 */

export type SelectionTerm =
  | { id: string }
  | { lo: string; hi: string }
  | { from: number; to: number };

export type SelectionModel = {
  inverted?: boolean;
  all: boolean;
  plus: SelectionTerm[];
  minus: SelectionTerm[];
};

export type SelectableRow = {
  id: string;
  /** 列表顺序键；调用方需补上 `!id` 以消除同值歧义。 */
  order_key: string;
  taken: string | null;
};

/** 服务端单次提交上限 2000，留出余量给界面合并后的条件。 */
export const MAX_TERMS = 1800;

export const emptySelection = (): SelectionModel => ({
  all: false,
  plus: [],
  minus: [],
});

export const wholeSelection = (): SelectionModel => ({
  all: true,
  plus: [],
  minus: [],
});

export function isEmpty(model: SelectionModel) {
  return !model.inverted && !model.all && model.plus.length === 0;
}

function takenAt(row: SelectableRow) {
  return row.taken ? Date.parse(row.taken) : Number.NaN;
}

function hits(term: SelectionTerm, row: SelectableRow) {
  if ("id" in term) return term.id === row.id;
  if ("lo" in term)
    return row.order_key >= term.lo && row.order_key <= term.hi;
  const time = takenAt(row);
  return time >= term.from * 1000 && time < term.to * 1000;
}

/** 例外优先：命中排除项时，即使在全选或正选范围内也不选中。 */
export function has(model: SelectionModel, row: SelectableRow) {
  const member =
    (model.all || model.plus.some((term) => hits(term, row))) &&
    !model.minus.some((term) => hits(term, row));
  return Boolean(model.inverted) !== member;
}

export function count(model: SelectionModel, rows: SelectableRow[]) {
  return rows.reduce((total, row) => total + (has(model, row) ? 1 : 0), 0);
}

const ids = (rows: SelectableRow[]) => rows.map((row) => row.id);

function dropIds(terms: SelectionTerm[], rows: SelectableRow[]) {
  const set = new Set(ids(rows));
  return terms.filter((term) => !("id" in term && set.has(term.id)));
}

export function includeRows(
  model: SelectionModel,
  rows: SelectableRow[],
): SelectionModel {
  if (model.inverted) {
    return {
      ...excludeRows({ ...model, inverted: false }, rows),
      inverted: true,
    };
  }
  const ordered = ids(rows);
  return {
    all: model.all,
    // 已经全选时只需撤销例外，继续追加单项条件没有意义。
    plus: model.all
      ? model.plus
      : [...dropIds(model.plus, rows), ...ordered.map((id) => ({ id }))],
    minus: dropIds(model.minus, rows),
  };
}

export function excludeRows(
  model: SelectionModel,
  rows: SelectableRow[],
): SelectionModel {
  if (model.inverted) {
    return { ...includeRows({ ...model, inverted: false }, rows), inverted: true };
  }
  return {
    all: model.all,
    plus: dropIds(model.plus, rows),
    minus: [
      ...dropIds(model.minus, rows),
      ...ids(rows).map((id) => ({ id })),
    ],
  };
}

export function toggleRow(
  model: SelectionModel,
  row: SelectableRow,
): SelectionModel {
  return has(model, row) ? excludeRows(model, [row]) : includeRows(model, [row]);
}

export function sameSelection(a: SelectionModel, b: SelectionModel) {
  return JSON.stringify(serializeSelection(a)) === JSON.stringify(serializeSelection(b));
}

/** 顺序键区间按最小到最大规范化；服务端只需判断落点。 */
export function between(a: string, b: string): SelectionTerm {
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
}

export function rangeSelection(
  model: SelectionModel,
  a: string,
  b: string,
  replace: boolean,
): SelectionModel {
  if (replace) return { all: false, plus: [between(a, b)], minus: [] };
  if (model.inverted) return withTerm(model, between(a, b), true);
  if (model.all) return model;
  return { all: false, plus: [...model.plus, between(a, b)], minus: model.minus };
}

/** 日期分组等整组选择：同一条件再次点击改为整体排除。 */
export function withTerm(
  model: SelectionModel,
  term: SelectionTerm,
  on: boolean,
): SelectionModel {
  if (model.inverted) {
    return {
      ...withTerm({ ...model, inverted: false }, term, !on),
      inverted: true,
    };
  }
  const equal = (candidate: SelectionTerm) =>
    JSON.stringify(candidate) === JSON.stringify(term);
  if (on) {
    return {
      all: model.all,
      plus: model.all
        ? model.plus
        : [...model.plus.filter((candidate) => !equal(candidate)), term],
      minus: model.minus.filter((candidate) => !equal(candidate)),
    };
  }
  return {
    all: model.all,
    plus: model.plus.filter((candidate) => !equal(candidate)),
    minus: [...model.minus.filter((candidate) => !equal(candidate)), term],
  };
}

/** 时间区间按拍摄时间选择，可跨越未加载分页。 */
export function daySelection(
  model: SelectionModel,
  from: number,
  to: number,
  replace: boolean,
): SelectionModel {
  const term: SelectionTerm = { from, to };
  if (replace) return { all: false, plus: [term], minus: [] };
  if (model.all) return model;
  return { all: false, plus: [...model.plus, term], minus: model.minus };
}

/**
 * 反向选择。区间内单独排除的项在反选后必须入选，
 * 因此不能简单交换正负条件，必要时用 inverted 交给服务端取补集。
 */
export function invertSelection(model: SelectionModel): SelectionModel {
  if (model.inverted) return { ...model, inverted: false };
  if (model.all) return { all: false, plus: model.minus, minus: [] };
  if (model.minus.length > 0 && !isLocal(model))
    return { ...model, inverted: true };
  return { all: true, plus: [], minus: model.plus };
}

/** 单项条件过多时用它们覆盖的顺序键包络替代，界面表现正是连续一片。 */
export function envelope(rows: SelectableRow[]): SelectionTerm | null {
  if (rows.length === 0) return null;
  const keys = rows.map((row) => row.order_key).sort();
  return { lo: keys[0]!, hi: keys[keys.length - 1]! };
}

export function termCount(model: SelectionModel) {
  return model.plus.length + model.minus.length;
}

/** 只有单个资产条件时数量可在本地精确得出，不必回源统计。 */
export function isLocal(model: SelectionModel) {
  return (
    !model.inverted &&
    !model.all &&
    model.plus.every((term) => "id" in term) &&
    model.minus.every((term) => "id" in term)
  );
}

/** 把省略空数组的线上结构恢复成内部模型，避免下游读取 undefined。 */
export function deserializeSelection(raw: unknown): SelectionModel {
  const value = (raw ?? {}) as Partial<SelectionModel>;
  return {
    ...(value.inverted ? { inverted: true } : {}),
    all: Boolean(value.all),
    plus: Array.isArray(value.plus) ? value.plus : [],
    minus: Array.isArray(value.minus) ? value.minus : [],
  };
}

export function serializeSelection(model: SelectionModel) {
  const output: Record<string, unknown> = {};
  if (model.inverted) output.inverted = true;
  if (model.all) output.all = true;
  if (model.plus.length > 0) output.plus = model.plus;
  if (model.minus.length > 0) output.minus = model.minus;
  return output;
}

export function selectionQuery(model: SelectionModel) {
  return "sel=" + encodeURIComponent(JSON.stringify(serializeSelection(model)));
}

/** 把一张照片的顺序键补成服务端可比较的精确键。 */
export function selectionKey(row: { id: string; order_key: string }) {
  return `${row.order_key}!${row.id}`;
}
