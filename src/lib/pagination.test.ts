import { describe, expect, it } from "vitest";
import { paginationMeta, parsePagination } from "@/lib/pagination";

function params(query: string) {
  return new URLSearchParams(query);
}

describe("parsePagination", () => {
  it("未传分页参数时保持旧的全量行为", () => {
    expect(parsePagination(params("status=PENDING"))).toEqual({
      ok: true,
      enabled: false,
      page: 1,
      pageSize: 20,
      skip: 0,
    });
  });

  it("传入 page 即启用分页并计算 skip", () => {
    expect(parsePagination(params("page=3&pageSize=50"))).toEqual({
      ok: true,
      enabled: true,
      page: 3,
      pageSize: 50,
      skip: 100,
    });
  });

  it("只传 pageSize 时页码默认 1", () => {
    const parsed = parsePagination(params("pageSize=10"));
    expect(parsed.ok && parsed.enabled && parsed.page).toBe(1);
  });

  it("非法分页参数返回明确错误而不是 NaN", () => {
    expect(parsePagination(params("page=abc")).ok).toBe(false);
    expect(parsePagination(params("page=0")).ok).toBe(false);
    expect(parsePagination(params("page=1&pageSize=0")).ok).toBe(false);
    expect(parsePagination(params("page=1&pageSize=101")).ok).toBe(false);
    expect(parsePagination(params("page=1.5")).ok).toBe(false);
  });

  it("paginationMeta 计算总页数至少为 1", () => {
    expect(paginationMeta(1, 20, 0)).toEqual({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
    expect(paginationMeta(2, 20, 41)).toEqual({ page: 2, pageSize: 20, total: 41, totalPages: 3 });
  });
});
