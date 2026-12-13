import { it, expect } from "vitest";
import {
  between,
  count,
  days,
  envelope,
  exclude,
  has,
  include,
  invert,
  isEmpty,
  local,
  none,
  query,
  range,
  serialize,
  toggle,
  whole,
  type Row,
} from "./selection";

const row = (id: string, key: string, taken: string | null = null): Row => ({
  id,
  order_key: key,
  taken:
    taken ??
    new Date(Date.parse("2020-01-01T00:00:00Z") + Number(key)).toISOString(),
});

it("单个资产可以追加、取消并反向", () => {
  const a = row("a", "1"),
    b = row("b", "2");
  let m = include(none(), [a, b]);
  expect(count(m, [a, b])).toBe(2);
  expect(local(m)).toBe(true);
  m = toggle(m, a);
  expect(has(m, a)).toBe(false);
  expect(serialize(m)).toEqual({ plus: [{ id: "b" }], minus: [{ id: "a" }] });
  // 反向选择把例外转成正选，结果等于补集。
  const back = invert(m);
  expect(has(back, a)).toBe(true);
  expect(has(back, b)).toBe(false);
  expect(back.all).toBe(true);
});

it("键区间跨越未加载区域，区间与方向无关", () => {
  const rows = [row("a", "1"), row("b", "5"), row("c", "9")];
  const m = range(none(), "9", "5", true);
  expect(count(m, rows)).toBe(2);
  expect(has(m, row("a", "1"))).toBe(false);
  expect(between("9", "5")).toEqual({ lo: "5", hi: "9" });
  // 全选后区间不会新增成员，仍可逐个排除。
  const all = exclude(whole(), [rows[1]]);
  expect(count(all, rows)).toBe(2);
  expect(serialize(all)).toEqual({ all: true, minus: [{ id: "b" }] });
});

it("日期区间按拍摄时间选择且排除半开边界", () => {
  const base = Date.UTC(2020, 0, 2);
  const rows = [
    { id: "x", order_key: "k1", taken: new Date(base).toISOString() },
    {
      id: "y",
      order_key: "k2",
      taken: new Date(base + 86400000).toISOString(),
    },
  ];
  const m = days(none(), base / 1000, base / 1000 + 86400, true);
  expect(count(m, rows)).toBe(1);
  expect(has(m, rows[1])).toBe(false);
  // 未知拍摄时间不落入任何日期区间。
  expect(has(m, { id: "z", order_key: "k3", taken: null })).toBe(false);
});

it("空选择与数量估算", () => {
  expect(isEmpty(none())).toBe(true);
  expect(isEmpty(whole())).toBe(false);
  expect(count(whole(), [row("a", "1")])).toBe(1);
  expect(count(exclude(whole(), [row("a", "1")]), [row("a", "1")])).toBe(0);
  expect(local(whole())).toBe(false);
  expect(envelope([row("b", "5"), row("a", "2")])).toEqual({
    lo: "2",
    hi: "5",
  });
  expect(query(none())).toBe("sel=%7B%7D");
});

it("反选保留区间内被排除的例外", () => {
  const rows = ["1", "2", "3", "4"].map((k) => row(k, k));
  const selected = exclude(range(none(), "1", "3", true), [rows[1]]);
  const inverse = invert(selected);
  expect(rows.filter((r) => has(inverse, r))).toEqual([rows[1], rows[3]]);
  expect(count(invert(inverse), rows)).toBe(2);
});
