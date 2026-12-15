export const SUPPORTED_CURRENCIES = ["CNY", "USD", "EUR"] as const;
export type CurrencyCode = (typeof SUPPORTED_CURRENCIES)[number];

/**
 * 币种规范化与白名单：
 * - 空值回落到 fallback；
 * - 去空格并转大写后必须在白名单内，否则返回 null（由调用方返回 400）；
 * - 兼容历史脏值（如 "cny "、"Usd"）用于比较，但不再允许写入新脏值。
 */
export function normalizeCurrency(value: unknown, fallback: CurrencyCode = "CNY"): CurrencyCode | null {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const code = String(value).trim().toUpperCase();
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(code) ? (code as CurrencyCode) : null;
}

/** 产品/报价历史币种比较用：无法识别时返回 null */
export function canonicalCurrency(value: unknown): CurrencyCode | null {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  const code = String(value).trim().toUpperCase();
  return (SUPPORTED_CURRENCIES as readonly string[]).includes(code) ? (code as CurrencyCode) : null;
}
