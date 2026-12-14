/**
 * 本地时区日期工具。
 * 原实现用 toISOString().slice(0,10)，在 UTC+8 的 0–8 点会返回「昨天」，
 * 导致回款/发货/签订日期默认值错一天。
 */
export function localDateString(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 把后端返回的日期值转成本地日期输入框可用的 YYYY-MM-DD */
export function toLocalDateInput(value?: string | Date | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : localDateString(date);
}
