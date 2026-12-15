/**
 * 库存流水（物料进出库明细）纯函数：类型中文映射、Asia/Shanghai 日界解析、期间口径说明、
 * 单据定位地址与角色判定。平台服务端与 Web 抽屉共用同一份口径；桌面端在 src/lib/erp.ts 保持同语义。
 */

export const STOCK_MOVEMENT_TYPES = ["STOCK_IN", "STOCK_OUT", "CHECK_ADJUST", "TRANSFER_IN", "TRANSFER_OUT"] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STOCK_MOVEMENT_TYPE_LABELS: Record<StockMovementType, string> = {
  STOCK_IN: "入库",
  STOCK_OUT: "出库",
  CHECK_ADJUST: "盘点调整",
  TRANSFER_IN: "调拨入",
  TRANSFER_OUT: "调拨出",
};

/** 类型中文：入库作废是 STOCK_OUT + refType=StockInVoid 的反向冲销，单独显示为「入库作废」 */
export function stockMovementTypeLabel(type: string, refType?: string | null): string {
  if (type === "STOCK_OUT" && refType === "StockInVoid") return "入库作废";
  return STOCK_MOVEMENT_TYPE_LABELS[type as StockMovementType] ?? type;
}

export function isStockMovementType(value: string): value is StockMovementType {
  return (STOCK_MOVEMENT_TYPES as readonly string[]).includes(value);
}

/** 期间汇总与对账口径（后端 summary.caliber 返回同一段文字） */
export const STOCK_MOVEMENT_SUMMARY_CALIBER =
  "期间入库合计含入库、调拨入与盘点调增（流水 quantity > 0）；期间出库合计含出库、调拨出、盘点调减与入库作废（流水 quantity < 0，按绝对值计）；净变化 = 期间入库合计 − 期间出库合计；期初结存取所选范围开始前最后一笔流水的 afterQty，无流水的历史库存按当前结存计入期初；当前库存为所选范围各仓库存之和；对账公式：期初结存 + 期间入库 − 期间出库 + 期后变动 = 当前库存（期间截止日早于今天时，期后变动为截止日之后发生的净变动）。汇总不受类型筛选与分页影响。";

const SHANGHAI_DATE_FORMATTER = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * 解析 YYYY-MM-DD 为 Asia/Shanghai 日界：
 * start = 当日 00:00:00.000 (+08:00)，end = 当日 23:59:59.999 (+08:00)。
 * 非法格式或不存在日期（如 2026-02-30）返回 null。
 */
export function parseShanghaiDate(value: string, boundary: "start" | "end"): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T${boundary === "start" ? "00:00:00.000" : "23:59:59.999"}+08:00`);
  if (Number.isNaN(date.getTime())) return null;
  // 回读上海日期，拦截会被 Date 自动进位的非法日期
  return SHANGHAI_DATE_FORMATTER.format(date) === value ? date : null;
}

/** 当前（或指定时刻）的 Asia/Shanghai 日期 YYYY-MM-DD */
export function shanghaiDateString(value: Date = new Date()): string {
  return SHANGHAI_DATE_FORMATTER.format(value);
}

/** 对 YYYY-MM-DD 做自然日加减（按 UTC 日历计算，避免夏令时/时区漂移） */
export function addDaysToDateString(value: string, delta: number): string {
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day + delta));
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export type MovementDatePreset = "30d" | "month" | "all" | "custom";

/** 日期快捷筛选：近30天（含今天共30天）/ 本月（1 号至今天）/ 全部 / 自定义 */
export function resolveMovementDateRange(
  preset: MovementDatePreset,
  customFrom = "",
  customTo = "",
  now: Date = new Date(),
): { dateFrom: string | null; dateTo: string | null } {
  if (preset === "all") return { dateFrom: null, dateTo: null };
  if (preset === "custom") return { dateFrom: customFrom || null, dateTo: customTo || null };
  const today = shanghaiDateString(now);
  if (preset === "month") return { dateFrom: `${today.slice(0, 8)}01`, dateTo: today };
  return { dateFrom: addDaysToDateString(today, -29), dateTo: today };
}

/** 时间显示统一按 Asia/Shanghai：YYYY-MM-DD HH:mm:ss */
export function formatShanghaiDateTime(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const read = (type: string) => parts.find((part) => part.type === type)?.value || "";
  return `${read("year")}-${read("month")}-${read("day")} ${read("hour")}:${read("minute")}:${read("second")}`;
}

/** 数量变化带正负号：+10 / -2 / 0 */
export function formatSignedQuantity(value: number): string {
  const n = Number(value) || 0;
  const text = Math.abs(n).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
  if (n > 0) return `+${text}`;
  if (n < 0) return `-${text}`;
  return "0";
}

/**
 * 单据跳转地址：按 refType 跳到对应列表页并携带定位参数。
 * - StockIn / StockInVoid（documentId 为原入库单 id）→ 入库列表并打开详情弹窗
 * - StockOut / StockCheck → 对应列表并打开详情弹窗
 * - StockTransfer → 调拨列表并高亮定位该行
 * 无定位能力的类型返回 null（前端渲染纯文本，不做假链接）。
 */
export function stockMovementDocumentHref(refType: string | null | undefined, documentId: string | null | undefined): string | null {
  if (!documentId) return null;
  const id = encodeURIComponent(documentId);
  switch (refType) {
    case "StockIn":
    case "StockInVoid":
      return `/erp/stock-in?detailId=${id}`;
    case "StockOut":
      return `/erp/stock-out?detailId=${id}`;
    case "StockCheck":
      return `/erp/stock-check?detailId=${id}`;
    case "StockTransfer":
      return `/erp/stock-transfers?transferId=${id}`;
    default:
      return null;
  }
}

/** 可打开出入库/盘点/调拨单据页的角色（与 middleware.ts 页面白名单一致）；采购岗位只读台账，单号显示纯文本 */
export function canOpenStockDocument(role: string | null | undefined): boolean {
  return role === "SUPER_ADMIN" || role === "WAREHOUSE";
}
