import { describe, expect, it } from "vitest";
import {
  formatBytes,
  formatDuration,
  formatEta,
  formatPercent,
  formatSpeed,
} from "./format";

describe("格式化", () => {
  it("字节数按 1024 进制并保留有效位", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(10 * 1024 * 1024)).toBe("10.0 MB");
    expect(formatBytes(null)).toBe("—");
  });

  it("速度与时长", () => {
    expect(formatSpeed(0)).toBe("—");
    expect(formatSpeed(2 * 1024 * 1024)).toBe("2.0 MB/s");
    expect(formatDuration(45)).toBe("45 秒");
    expect(formatDuration(125)).toBe("2 分 5 秒");
    expect(formatDuration(3700)).toBe("1 小时 1 分");
  });

  it("剩余时间过短或无法计算时不显示", () => {
    expect(formatEta(100, 100)).toBe("—");
    expect(formatEta(10_000, 100)).toBe("1 分 40 秒");
  });

  it("百分比限定在 0 到 100", () => {
    expect(formatPercent(0.335)).toBe("34%");
    expect(formatPercent(2)).toBe("100%");
  });
});
