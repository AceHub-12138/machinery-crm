import { describe, expect, it } from "vitest";
import { canonicalCurrency, normalizeCurrency } from "@/lib/currency-code";

describe("normalizeCurrency", () => {
  it("空值回落到 fallback", () => {
    expect(normalizeCurrency(undefined)).toBe("CNY");
    expect(normalizeCurrency("")).toBe("CNY");
    expect(normalizeCurrency("  ", "EUR")).toBe("EUR");
  });

  it("去空格并转大写后校验白名单", () => {
    expect(normalizeCurrency(" usd ")).toBe("USD");
    expect(normalizeCurrency("eUr")).toBe("EUR");
    expect(normalizeCurrency("cny")).toBe("CNY");
  });

  it("非法币种（中文/非三位/未支持代码）返回 null", () => {
    expect(normalizeCurrency("人民币")).toBeNull();
    expect(normalizeCurrency("US")).toBeNull();
    expect(normalizeCurrency("JPY")).toBeNull();
    expect(normalizeCurrency("USDT")).toBeNull();
  });

  it("canonicalCurrency 不提供 fallback，脏值返回 null", () => {
    expect(canonicalCurrency("usd ")).toBe("USD");
    expect(canonicalCurrency("人民币")).toBeNull();
    expect(canonicalCurrency("")).toBeNull();
  });
});
