/**
 * 盘点实盘数的解析与合并。
 *
 * 背景：旧实现里 POST 直接 parseFloat 前端传入的 actualQty（-5 也能落库），
 * PUT 又只用「本次提交的明细」判断是否填全，于是「预填 -5 → PUT items: [] → DONE」
 * 可以绕过校验且不产生任何库存调整。这里把两条规则收敛成纯函数，便于测试。
 */

export type ParseResult = { ok: true; value: number | null } | { ok: false };

/** 解析创建盘点单时的预填实盘数：空值表示未填，非空必须是非负有限数字 */
export function parseOptionalActualQty(value: unknown): ParseResult {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value === "string" && value.trim() === "") return { ok: true, value: null };
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return { ok: false };
  return { ok: true, value: num };
}

export type StoredCheckItem = { id: string; actualQty: unknown };
export type SubmittedCheckItem = { id: string; actualQty: unknown };

export type ResolveResult =
  | { ok: true; values: Map<string, number> }
  | { ok: false; status: number; error: string };

/**
 * 合并「本次提交值」与「已存值」，得到每个明细最终生效的实盘数。
 * - 提交明细为空：直接拒绝（不允许空提交完成盘点）
 * - 提交值优先，未提交则用已存值
 * - 任一明细缺少有效值（空 / 非数字 / 负数）即拒绝
 */
export function resolveActualQuantities(
  storedItems: StoredCheckItem[],
  submittedItems: SubmittedCheckItem[],
): ResolveResult {
  if (!Array.isArray(submittedItems) || submittedItems.length === 0) {
    return { ok: false, status: 400, error: "请提交盘点明细，不能直接完成盘点" };
  }
  const submitted = new Map<string, unknown>();
  for (const item of submittedItems) {
    if (!item || typeof item.id !== "string" || !item.id) {
      return { ok: false, status: 400, error: "盘点明细格式不正确" };
    }
    submitted.set(item.id, item.actualQty);
  }
  if (storedItems.length === 0) {
    return { ok: false, status: 400, error: "盘点单没有明细，无法完成盘点" };
  }
  const values = new Map<string, number>();
  for (const row of storedItems) {
    const raw = submitted.has(row.id) ? submitted.get(row.id) : row.actualQty;
    if (raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "")) {
      return { ok: false, status: 400, error: "还有未填写实盘数量的明细，请补全后再提交盘点" };
    }
    const num = Number(raw);
    if (!Number.isFinite(num) || num < 0) {
      return { ok: false, status: 400, error: "实盘数量必须是不小于 0 的数字" };
    }
    values.set(row.id, num);
  }
  return { ok: true, values };
}

/** 盘点调整流水备注：期间发生过出入库时要能看出账面数与当前结存的差异来源 */
export function buildCheckAdjustRemark(input: {
  actualQty: number;
  bookQty: number;
  beforeQty: number;
  reason?: string | null;
}): string {
  const base = `盘点调整：${input.reason?.trim() || "盘点差异"}`;
  const parts = [`实盘 ${input.actualQty}`, `账面 ${input.bookQty}`];
  if (input.bookQty !== input.beforeQty) {
    parts.push(`盘点时结存 ${input.beforeQty}（盘点期间发生出入库）`);
  }
  return `${base}（${parts.join("，")}）`;
}
