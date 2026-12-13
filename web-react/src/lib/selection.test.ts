import { describe, expect, it } from "vitest";
import {
  daySelection,
  emptySelection,
  envelope,
  has,
  includeRows,
  invertSelection,
  isLocal,
  rangeSelection,
  selectionKey,
  deserializeSelection,
  serializeSelection,
  toggleRow,
  wholeSelection,
  withTerm,
  excludeRows,
} from "./selection";

const row = (id: string, key: string, taken: string | null = null) => ({
  id,
  order_key: key,
  taken,
});

const rows = [
  row("a", "2021-01-01T00:00:00Z!a", "2021-01-01T00:00:00Z"),
  row("b", "2021-01-02T00:00:00Z!b", "2021-01-02T00:00:00Z"),
  row("c", "2021-01-03T00:00:00Z!c", "2021-01-03T00:00:00Z"),
];

describe("选择模型", () => {
  it("单资产追加与排除", () => {
    let model = emptySelection();
    model = toggleRow(model, rows[0]!);
    expect(has(model, rows[0]!)).toBe(true);
    expect(has(model, rows[1]!)).toBe(false);
    model = toggleRow(model, rows[1]!);
    expect(has(model, rows[1]!)).toBe(true);
    model = toggleRow(model, rows[0]!);
    expect(has(model, rows[0]!)).toBe(false);
    expect(has(model, rows[1]!)).toBe(true);
  });

  it("全选后排除的资产保持排除，且追加单项不再堆积条件", () => {
    let model = wholeSelection();
    model = excludeRows(model, [rows[1]!]);
    expect(has(model, rows[0]!)).toBe(true);
    expect(has(model, rows[1]!)).toBe(false);
    model = includeRows(model, [rows[2]!]);
    expect(model.plus).toHaveLength(0);
  });

  it("反选把整体排除项变成选中项", () => {
    let model = wholeSelection();
    model = excludeRows(model, [rows[0]!, rows[2]!]);
    const inverted = invertSelection(model);
    expect(has(inverted, rows[0]!)).toBe(true);
    expect(has(inverted, rows[2]!)).toBe(true);
    expect(has(inverted, rows[1]!)).toBe(false);
  });

  it("区间选择规范化端点并支持替换", () => {
    const model = rangeSelection(emptySelection(), rows[2]!.order_key, rows[0]!.order_key, true);
    expect(model.plus).toHaveLength(1);
    expect(has(model, rows[1]!)).toBe(true);
    expect(has(model, rows[2]!)).toBe(true);
  });

  it("日期分组再次点击改为整体排除", () => {
    const from = Date.parse("2021-01-01T00:00:00Z") / 1000;
    const to = Date.parse("2021-01-02T00:00:00Z") / 1000;
    let model = daySelection(emptySelection(), from, to, false);
    expect(has(model, rows[0]!)).toBe(true);
    expect(has(model, rows[1]!)).toBe(false);
    model = withTerm(model, { from, to }, false);
    expect(model.minus).toHaveLength(1);
  });

  it("只有单项条件时可在本地计数", () => {
    let model = includeRows(emptySelection(), [rows[0]!]);
    expect(isLocal(model)).toBe(true);
    model = rangeSelection(model, rows[0]!.order_key, rows[1]!.order_key, false);
    expect(isLocal(model)).toBe(false);
  });

  it("条件过多时可用顺序键包络", () => {
    expect(envelope([])).toBeNull();
    expect(envelope(rows)).toEqual({
      lo: rows[0]!.order_key,
      hi: rows[2]!.order_key,
    });
  });

  it("序列化省略空字段并保留 inverted", () => {
    const model = { ...emptySelection(), inverted: true, all: true };
    expect(serializeSelection(model)).toEqual({ inverted: true, all: true });
    expect(serializeSelection(emptySelection())).toEqual({});
  });

  it("反序列化补齐省略的空数组", () => {
    expect(deserializeSelection({ all: true })).toEqual({
      all: true,
      plus: [],
      minus: [],
    });
    expect(deserializeSelection({ inverted: true, plus: [{ id: "a" }] })).toEqual({
      inverted: true,
      all: false,
      plus: [{ id: "a" }],
      minus: [],
    });
  });

  it("精确键补上 ID 后同秒资产可区分", () => {
    expect(selectionKey({ id: "x", order_key: "same" })).toBe("same!x");
  });
});
