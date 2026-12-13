// 选择模型只保存描述，不保存资产列表：作用域内全选，加上若干范围或单个资产，
// 再减去若干例外。加载、分页、缓存回收因此都不影响选择，服务端按同一描述解析成员。
export type Term =
  { id: string } | { lo: string; hi: string } | { from: number; to: number };
export type Model = {
  inverted?: boolean;
  all: boolean;
  plus: Term[];
  minus: Term[];
};
export type Row = { id: string; order_key: string; taken: string | null };

// 与后端一致的单次提交上限，超过时由调用方改成键包络或分次执行。
export const maxTerms = 1500;

export const none = (): Model => ({ all: false, plus: [], minus: [] });
export const whole = (): Model => ({ all: true, plus: [], minus: [] });

export function isEmpty(m: Model) {
  return !m.inverted && !m.all && m.plus.length === 0;
}

function at(row: Row) {
  // 未知拍摄时间在库里是最小键，按时间区间选择时不命中。
  return row.taken ? Date.parse(row.taken) : NaN;
}

function hit(term: Term, row: Row) {
  if ("id" in term) return term.id === row.id;
  if ("lo" in term) return row.order_key >= term.lo && row.order_key <= term.hi;
  const time = at(row);
  return time >= term.from * 1000 && time < term.to * 1000;
}

// 例外优先：命中排除项的资产即使在全选或正选范围内也不算选中。
export function has(m: Model, row: Row) {
  return (
    !!m.inverted !==
    ((m.all || m.plus.some((t) => hit(t, row))) &&
      !m.minus.some((t) => hit(t, row)))
  );
}

export function count(m: Model, rows: Row[]) {
  let n = 0;
  for (const row of rows) if (has(m, row)) n++;
  return n;
}

export function include(m: Model, rows: Row[]): Model {
  if (m.inverted)
    return { ...exclude({ ...m, inverted: false }, rows), inverted: true };
  const ids = rows.map((r) => r.id);
  const keep = (t: Term) => !("id" in t && ids.includes(t.id));
  return {
    all: m.all,
    // 已全选时只移除例外，不必再堆积单资产条件。
    plus: m.all
      ? m.plus
      : [...m.plus.filter(keep), ...ids.map((id) => ({ id }))],
    minus: m.minus.filter(keep),
  };
}

export function exclude(m: Model, rows: Row[]): Model {
  if (m.inverted)
    return { ...include({ ...m, inverted: false }, rows), inverted: true };
  const ids = rows.map((r) => r.id);
  const keep = (t: Term) => !("id" in t && ids.includes(t.id));
  return {
    all: m.all,
    plus: m.plus.filter(keep),
    minus: [...m.minus.filter(keep), ...ids.map((id) => ({ id }))],
  };
}

export function toggle(m: Model, row: Row): Model {
  return has(m, row) ? exclude(m, [row]) : include(m, [row]);
}

export function same(a: Model, b: Model) {
  return JSON.stringify(a) === JSON.stringify(b);
}

// 顺序键区间按最小到最大规范化；服务端只需要判断是否落在区间内。
export function between(a: string, b: string): Term {
  return a <= b ? { lo: a, hi: b } : { lo: b, hi: a };
}

export function range(m: Model, a: string, b: string, replace: boolean): Model {
  const term = between(a, b);
  if (replace) return { all: false, plus: [term], minus: [] };
  if (m.inverted) return addTerm(m, term, true);
  // 全选状态下区间不会增加新成员。
  if (m.all) return m;
  return { all: false, plus: [...m.plus, term], minus: m.minus };
}

// 整组选择：同一条件再次点击改为排除，不叠加重复区间。
export function addTerm(m: Model, term: Term, on: boolean): Model {
  if (m.inverted)
    return { ...addTerm({ ...m, inverted: false }, term, !on), inverted: true };
  const equal = (t: Term) => JSON.stringify(t) === JSON.stringify(term);
  if (on)
    return {
      all: m.all,
      plus: m.all ? m.plus : [...m.plus.filter((t) => !equal(t)), term],
      minus: m.minus.filter((t) => !equal(t)),
    };
  return {
    all: m.all,
    plus: m.plus.filter((t) => !equal(t)),
    minus: [...m.minus.filter((t) => !equal(t)), term],
  };
}

// 日期分组按拍摄时间区间选择，跨越未加载区域时也精确。
export function days(
  m: Model,
  from: number,
  to: number,
  replace: boolean,
): Model {
  const term: Term = { from, to };
  if (replace) return { all: false, plus: [term], minus: [] };
  if (m.all) return m;
  return { all: false, plus: [...m.plus, term], minus: m.minus };
}

// 反向选择：全选与正选互换，例外成为正选，等价于对当前选中集合取补集。
export function invert(m: Model): Model {
  // 区间内单独排除的项在反选后必须入选，简单交换正负条件会丢失这些项。
  if (m.inverted) return { ...m, inverted: false };
  if (m.all) return { all: false, plus: m.minus, minus: [] };
  if (m.minus.length && !local(m)) return { ...m, inverted: true };
  return { all: true, plus: [], minus: m.plus };
}

// 单资产条件过多时用它们覆盖的键包络替代，界面上这正是连续的一片网格。
export function envelope(rows: Row[]): Term | null {
  if (!rows.length) return null;
  const keys = rows.map((r) => r.order_key).sort();
  return { lo: keys[0], hi: keys[keys.length - 1] };
}

export function terms(m: Model) {
  return m.plus.length + m.minus.length;
}

// 只有单个资产条件时数量可以本地精确得出，不必回源。
export function local(m: Model) {
  return (
    !m.inverted &&
    !m.all &&
    m.plus.every((t) => "id" in t) &&
    m.minus.every((t) => "id" in t)
  );
}

export function serialize(m: Model) {
  const out: Record<string, unknown> = {};
  if (m.inverted) out.inverted = true;
  if (m.all) out.all = true;
  if (m.plus.length) out.plus = m.plus;
  if (m.minus.length) out.minus = m.minus;
  return out;
}

export function query(m: Model) {
  return "sel=" + encodeURIComponent(JSON.stringify(serialize(m)));
}
