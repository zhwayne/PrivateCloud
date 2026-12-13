/**
 * 图库时间处理。
 * 拍摄时间在服务端统一以 UTC-07:00 文本保存，展示与分组按浏览器本地时区；
 * 日期选择与服务端区间选择都必须换算成同一瞬间，避免跨时区错一天。
 */

const DAY = 86_400_000;

export function parseAssetTime(value: string | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function localDayKey(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function localDayStart(value: Date): Date {
  return new Date(value.getFullYear(), value.getMonth(), value.getDate());
}

/** 某本地自然日的半开区间 [00:00, 次日 00:00)，单位秒。 */
export function localDayRange(value: Date): { from: number; to: number } {
  const start = localDayStart(value).getTime();
  return { from: Math.floor(start / 1000), to: Math.floor((start + DAY) / 1000) };
}

export function localMonthKey(value: Date): string {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}`;
}

const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

export function formatDayHeading(key: string): string {
  if (key === "unknown") return "时间未知";
  const [year, month, day] = key.split("-").map(Number);
  const date = new Date(year!, (month ?? 1) - 1, day ?? 1);
  return `${year}年${month}月${day}日 ${weekdays[date.getDay()]}`;
}

export function formatMonthHeading(key: string): string {
  const [year, month] = key.split("-").map(Number);
  return `${year}年${month}月`;
}

/**
 * 生成与服务端顺序键同格式的日期边界文本。
 * seek 使用列表顺序键比较，边界必须用 UTC-07:00 偏移表示才能与库内值对齐。
 */
export function seekKey(date: Date): string {
  const shifted = new Date(date.getTime() - 7 * 3_600_000);
  return shifted.toISOString().slice(0, 19) + "-07:00";
}

/** 跳到某本地自然日：定位到该日结束之后，包含当天全部照片。 */
export function seekKeyForDay(date: Date): string {
  const next = new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() + 1,
  );
  return seekKey(next);
}

export function startOfLocalDay(date: Date): Date {
  return localDayStart(date);
}

export function addDays(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

export function daysBetween(a: Date, b: Date): number {
  return Math.round((localDayStart(a).getTime() - localDayStart(b).getTime()) / DAY);
}

export function formatDateInput(date: Date): string {
  return localDayKey(date);
}
