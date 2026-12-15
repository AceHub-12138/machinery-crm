export type PaginationParse =
  | { ok: true; enabled: boolean; page: number; pageSize: number; skip: number }
  | { ok: false; error: string };

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

/**
 * 列表接口分页参数解析：
 * - 未传 page/pageSize 时保持旧行为（全量数组），兼容旧调用方；
 * - 传入任一参数即启用分页，响应改为 { items, pagination }；
 * - 非法值返回 400 文案，避免 parseInt("abc") 得到 NaN 后抛 500。
 */
export function parsePagination(searchParams: URLSearchParams, defaultPageSize = 20): PaginationParse {
  const rawPage = searchParams.get("page");
  const rawSize = searchParams.get("pageSize");
  if (rawPage === null && rawSize === null) {
    return { ok: true, enabled: false, page: 1, pageSize: defaultPageSize, skip: 0 };
  }
  const pageText = rawPage ?? "1";
  const sizeText = rawSize ?? String(defaultPageSize);
  if (!/^\d+$/.test(pageText)) return { ok: false, error: "页码必须为正整数" };
  if (!/^\d+$/.test(sizeText)) return { ok: false, error: "每页条数必须为正整数" };
  const page = Number(pageText);
  const pageSize = Number(sizeText);
  if (!Number.isSafeInteger(page) || page < 1) return { ok: false, error: "页码必须大于等于 1" };
  if (pageSize < 1 || pageSize > 100) return { ok: false, error: "每页条数必须在 1-100 之间" };
  return { ok: true, enabled: true, page, pageSize, skip: (page - 1) * pageSize };
}

export function paginationMeta(page: number, pageSize: number, total: number): PaginationMeta {
  return { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) };
}
