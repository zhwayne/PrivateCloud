/** 合并类名：忽略假值，避免为它引入额外依赖。 */
export function cn(...parts: (string | false | null | undefined)[]) {
  return parts.filter(Boolean).join(" ");
}
