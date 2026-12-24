import { prisma } from "@/lib/db";
import {
  isStockMovementType,
  parseShanghaiDate,
  STOCK_MOVEMENT_SUMMARY_CALIBER,
  stockMovementTypeLabel,
  type StockMovementType,
} from "@/lib/stock-movement";

export const STOCK_MOVEMENT_DEFAULT_PAGE_SIZE = 50;
export const STOCK_MOVEMENT_MAX_PAGE_SIZE = 100;
export const STOCK_MOVEMENT_MAX_PAGE = 10000;

export interface StockMovementQuery {
  warehouseId: string;
  materialId: string;
  type: StockMovementType | "";
  refType: string;
  refId: string;
  search: string;
  allWarehouses: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  /** 期间起点（Asia/Shanghai 当日 00:00:00.000） */
  periodStart: Date | null;
  /** 期间终点（Asia/Shanghai 当日 23:59:59.999，含当日） */
  periodEnd: Date | null;
  page: number;
  pageSize: number;
  skip: number;
}

export type StockMovementQueryParse = { ok: true; query: StockMovementQuery } | { ok: false; error: string };

/**
 * 解析并校验 GET /api/erp/stock-movements 参数。
 * 非法日期 / 枚举 / 分页返回业务文案（路由转 400），不抛 500；不传 page/pageSize 时默认 50 条。
 */
export function parseStockMovementQuery(searchParams: URLSearchParams): StockMovementQueryParse {
  const warehouseId = (searchParams.get("warehouseId") || "").trim();
  const materialId = (searchParams.get("materialId") || "").trim();
  const typeRaw = (searchParams.get("type") || "").trim();
  const refType = (searchParams.get("refType") || "").trim();
  const refId = (searchParams.get("refId") || "").trim();
  const search = (searchParams.get("search") || "").trim();
  if (search.length > 100) return { ok: false, error: "物料搜索内容不能超过 100 个字符" };

  const allWarehousesRaw = searchParams.get("allWarehouses");
  if (allWarehousesRaw !== null && !["", "0", "1"].includes(allWarehousesRaw.trim())) {
    return { ok: false, error: "全部仓库参数无效" };
  }
  const allWarehouses = allWarehousesRaw?.trim() === "1";
  if (typeRaw && !isStockMovementType(typeRaw)) return { ok: false, error: "流水类型参数无效" };
  if (allWarehouses && !materialId) return { ok: false, error: "查看全部仓库明细时必须指定物料" };

  const dateFromRaw = (searchParams.get("dateFrom") || "").trim();
  const dateToRaw = (searchParams.get("dateTo") || "").trim();
  const periodStart = dateFromRaw ? parseShanghaiDate(dateFromRaw, "start") : null;
  const periodEnd = dateToRaw ? parseShanghaiDate(dateToRaw, "end") : null;
  if (dateFromRaw && !periodStart) return { ok: false, error: "开始日期格式无效，应为 YYYY-MM-DD" };
  if (dateToRaw && !periodEnd) return { ok: false, error: "结束日期格式无效，应为 YYYY-MM-DD" };
  if (periodStart && periodEnd && periodStart.getTime() > periodEnd.getTime()) {
    return { ok: false, error: "开始日期不能晚于结束日期" };
  }

  const pageRaw = searchParams.get("page");
  const pageText = pageRaw === null || pageRaw.trim() === "" ? "1" : pageRaw.trim();
  if (!/^\d+$/.test(pageText)) return { ok: false, error: "页码必须为正整数" };
  const page = Number(pageText);
  if (!Number.isSafeInteger(page) || page < 1) return { ok: false, error: "页码必须大于等于 1" };
  if (page > STOCK_MOVEMENT_MAX_PAGE) return { ok: false, error: `页码不能超过 ${STOCK_MOVEMENT_MAX_PAGE}` };

  const pageSizeRaw = searchParams.get("pageSize");
  const pageSizeText = pageSizeRaw === null || pageSizeRaw.trim() === "" ? String(STOCK_MOVEMENT_DEFAULT_PAGE_SIZE) : pageSizeRaw.trim();
  if (!/^\d+$/.test(pageSizeText)) return { ok: false, error: "每页条数必须为正整数" };
  const pageSize = Number(pageSizeText);
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > STOCK_MOVEMENT_MAX_PAGE_SIZE) {
    return { ok: false, error: `每页条数必须在 1-${STOCK_MOVEMENT_MAX_PAGE_SIZE} 之间` };
  }

  return {
    ok: true,
    query: {
      warehouseId,
      materialId,
      type: typeRaw as StockMovementType | "",
      refType,
      refId,
      search,
      allWarehouses,
      dateFrom: dateFromRaw || null,
      dateTo: dateToRaw || null,
      periodStart,
      periodEnd,
      page,
      pageSize,
      skip: (page - 1) * pageSize,
    },
  };
}

/* ==================== 期间汇总与对账（纯函数，行为测试直接覆盖） ==================== */

/** 兼容 Prisma.Decimal / 字符串 / 数字（Prisma Decimal 的 valueOf 返回字符串，Number() 可直接转换） */
type NumericLike = number | string | { toString(): string };

export interface MovementFact {
  id: string;
  warehouseId: string;
  type?: string | null;
  refType?: string | null;
  quantity: NumericLike;
  beforeQty: NumericLike;
  afterQty: NumericLike;
  createdAt: Date | string;
}

export interface InventoryFact {
  warehouseId: string;
  quantity: NumericLike;
  totalAmount?: NumericLike | null;
}

export type OpeningSource = "MOVEMENT" | "HISTORICAL_INVENTORY" | "NONE";

export interface WarehouseMovementSummary {
  warehouseId: string;
  openingQty: number;
  openingSource: OpeningSource;
  inboundTotal: number;
  outboundTotal: number;
  currentQty: number;
  currentAmount: number;
}

export interface MovementSummary {
  materialId: string;
  warehouseId: string | null;
  allWarehouses: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  openingQty: number;
  openingSource: "MOVEMENT" | "HISTORICAL_INVENTORY" | "MIXED" | "NONE";
  inboundTotal: number;
  outboundTotal: number;
  netChange: number;
  currentQty: number;
  currentAmount: number;
  /** 期间截止日之后（到当前）发生的净变动；dateTo 为今天/未传时为 0 */
  afterPeriodNet: number;
  /** 对账推算的当前库存 = 期初 + 入库 − 出库 + 期后变动 */
  expectedQty: number;
  /** 差额 = 当前库存 − 推算库存；正常应为 0 */
  difference: number;
  balanced: boolean;
  /** 期间内、所选范围内的流水笔数（不含类型筛选影响） */
  movementCount: number;
  warehouses: WarehouseMovementSummary[];
  caliber: string;
}

const toCents = (value: unknown): number => Math.round((Number(value) || 0) * 100);
const fromCents = (cents: number): number => (cents === 0 ? 0 : cents / 100);

function timeOf(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}

function compareFacts(a: MovementFact, b: MovementFact): number {
  const diff = timeOf(a.createdAt) - timeOf(b.createdAt);
  if (diff !== 0) return diff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * 计算所选范围（单仓或全部仓库）与期间（可选起止日）的期间汇总与对账。
 *
 * 口径：
 * - 入库合计 / 出库合计按流水 quantity 正负归类：>0 计入入库（入库、调拨入、盘点调增），
 *   <0 按绝对值计入出库（出库、调拨出、盘点调减、入库作废）。
 * - 期初结存：所选范围开始前最后一笔流水的 afterQty；若开始前无流水但之后有流水，取最早一笔的 beforeQty
 *   （兼容建账前已存在的历史库存）；若该仓该物料完全没有流水，则把当前结存作为期初结存（历史库存），
 *   避免对账误报不平。
 * - 当前库存：所选范围各仓 Inventory.quantity 之和；全部仓库模式逐仓汇总后相加。
 * - 对账：期初 + 期间入库 − 期间出库 + 期后变动 = 当前库存。期后变动仅在 dateTo 早于当前时间时可能非 0。
 * - 本函数入参 movements 必须覆盖该物料（所选范围）的全部历史流水，不能只传期间内或类型筛选后的数据。
 */
export function computeMovementSummary(input: {
  materialId: string;
  warehouseId: string | null;
  allWarehouses: boolean;
  dateFrom: string | null;
  dateTo: string | null;
  periodStart: Date | null;
  periodEnd: Date | null;
  movements: MovementFact[];
  inventories: InventoryFact[];
}): MovementSummary {
  const allScope = input.allWarehouses || !input.warehouseId;
  const startMs = input.periodStart ? input.periodStart.getTime() : null;
  const endMs = input.periodEnd ? input.periodEnd.getTime() : null;

  const inScope = (warehouseId: string) => allScope || warehouseId === input.warehouseId;

  const movementsByWarehouse = new Map<string, MovementFact[]>();
  for (const movement of input.movements) {
    if (!inScope(movement.warehouseId)) continue;
    const list = movementsByWarehouse.get(movement.warehouseId);
    if (list) list.push(movement);
    else movementsByWarehouse.set(movement.warehouseId, [movement]);
  }
  const inventoryByWarehouse = new Map<string, InventoryFact>();
  for (const inventory of input.inventories) {
    if (!inScope(inventory.warehouseId)) continue;
    inventoryByWarehouse.set(inventory.warehouseId, inventory);
  }

  const warehouseIds = new Set<string>([...movementsByWarehouse.keys(), ...inventoryByWarehouse.keys()]);
  if (!allScope && input.warehouseId) warehouseIds.add(input.warehouseId);

  const warehouses: WarehouseMovementSummary[] = [];
  let openingCents = 0;
  let inboundCents = 0;
  let outboundCents = 0;
  let currentCents = 0;
  let currentAmountCents = 0;
  let afterPeriodCents = 0;
  let movementCount = 0;
  const sources = new Set<OpeningSource>();

  for (const warehouseId of warehouseIds) {
    const sorted = [...(movementsByWarehouse.get(warehouseId) || [])].sort(compareFacts);
    const inventory = inventoryByWarehouse.get(warehouseId);
    const warehouseCurrentCents = toCents(inventory?.quantity);
    const warehouseAmountCents = toCents(inventory?.totalAmount);

    let warehouseOpeningCents: number;
    let openingSource: OpeningSource;
    if (startMs !== null) {
      // 所选范围开始前最后一笔流水
      let lastBefore: MovementFact | null = null;
      for (const movement of sorted) {
        if (timeOf(movement.createdAt) < startMs) lastBefore = movement;
      }
      if (lastBefore) {
        warehouseOpeningCents = toCents(lastBefore.afterQty);
        openingSource = "MOVEMENT";
      } else if (sorted.length > 0) {
        // 开始前无流水：最早一笔流水之前的结存即期初（通常为 0，历史建账库存则为其 beforeQty）
        warehouseOpeningCents = toCents(sorted[0].beforeQty);
        openingSource = "MOVEMENT";
      } else {
        // 完全没有流水：无流水的历史库存按当前结存计入期初，避免误报不平
        warehouseOpeningCents = warehouseCurrentCents;
        openingSource = warehouseCurrentCents !== 0 ? "HISTORICAL_INVENTORY" : "NONE";
      }
    } else if (sorted.length > 0) {
      warehouseOpeningCents = toCents(sorted[0].beforeQty);
      openingSource = "MOVEMENT";
    } else {
      warehouseOpeningCents = warehouseCurrentCents;
      openingSource = warehouseCurrentCents !== 0 ? "HISTORICAL_INVENTORY" : "NONE";
    }

    let warehouseInCents = 0;
    let warehouseOutCents = 0;
    for (const movement of sorted) {
      const t = timeOf(movement.createdAt);
      if (startMs !== null && t < startMs) continue;
      const qtyCents = toCents(movement.quantity);
      if (endMs !== null && t > endMs) {
        afterPeriodCents += qtyCents;
        continue;
      }
      movementCount += 1;
      if (qtyCents > 0) warehouseInCents += qtyCents;
      else if (qtyCents < 0) warehouseOutCents += -qtyCents;
    }

    openingCents += warehouseOpeningCents;
    inboundCents += warehouseInCents;
    outboundCents += warehouseOutCents;
    currentCents += warehouseCurrentCents;
    currentAmountCents += warehouseAmountCents;
    if (openingSource !== "NONE") sources.add(openingSource);

    warehouses.push({
      warehouseId,
      openingQty: fromCents(warehouseOpeningCents),
      openingSource,
      inboundTotal: fromCents(warehouseInCents),
      outboundTotal: fromCents(warehouseOutCents),
      currentQty: fromCents(warehouseCurrentCents),
      currentAmount: fromCents(warehouseAmountCents),
    });
  }

  const expectedCents = openingCents + inboundCents - outboundCents + afterPeriodCents;
  const differenceCents = currentCents - expectedCents;
  const openingSource: MovementSummary["openingSource"] =
    sources.size === 0 ? "NONE" : sources.size > 1 ? "MIXED" : [...sources][0];

  return {
    materialId: input.materialId,
    warehouseId: allScope ? null : input.warehouseId,
    allWarehouses: allScope,
    dateFrom: input.dateFrom,
    dateTo: input.dateTo,
    openingQty: fromCents(openingCents),
    openingSource,
    inboundTotal: fromCents(inboundCents),
    outboundTotal: fromCents(outboundCents),
    netChange: fromCents(inboundCents - outboundCents),
    currentQty: fromCents(currentCents),
    currentAmount: fromCents(currentAmountCents),
    afterPeriodNet: fromCents(afterPeriodCents),
    expectedQty: fromCents(expectedCents),
    difference: fromCents(differenceCents),
    balanced: differenceCents === 0,
    movementCount,
    warehouses,
    caliber: STOCK_MOVEMENT_SUMMARY_CALIBER,
  };
}

/* ==================== 查询与行补全 ==================== */

type MovementRow = {
  id: string;
  warehouseId: string;
  materialId: string;
  type: string;
  quantity: unknown;
  beforeQty: unknown;
  afterQty: unknown;
  refType: string;
  refId: string;
  remark: string | null;
  createdById: string;
  createdAt: Date;
  warehouse?: { id: string; name: string; code: string } | null;
  material?: { id: string; name: string; code: string; spec: string | null; unit: string } | null;
};

/** 按 refType+refId 关联单据编号；关联不到返回 null（不编造），并给出前端定位用的 documentId */
async function resolveDocuments(movements: MovementRow[]) {
  const idsOf = (refType: string) => [...new Set(movements.filter((row) => row.refType === refType).map((row) => row.refId).filter(Boolean))];
  const stockInIds = idsOf("StockIn");
  const stockOutIds = idsOf("StockOut");
  const stockCheckIds = idsOf("StockCheck");
  const stockTransferIds = idsOf("StockTransfer");
  const stockInVoidIds = idsOf("StockInVoid");

  const [stockIns, stockOuts, stockChecks, stockTransfers, stockInVoids] = await Promise.all([
    stockInIds.length ? prisma.stockIn.findMany({ where: { id: { in: stockInIds } }, select: { id: true, batchNo: true } }) : Promise.resolve([]),
    stockOutIds.length ? prisma.stockOut.findMany({ where: { id: { in: stockOutIds } }, select: { id: true, batchNo: true } }) : Promise.resolve([]),
    stockCheckIds.length ? prisma.stockCheck.findMany({ where: { id: { in: stockCheckIds } }, select: { id: true, batchNo: true } }) : Promise.resolve([]),
    stockTransferIds.length ? prisma.stockTransfer.findMany({ where: { id: { in: stockTransferIds } }, select: { id: true, transferNo: true } }) : Promise.resolve([]),
    stockInVoidIds.length
      ? prisma.stockInVoid.findMany({ where: { id: { in: stockInVoidIds } }, select: { id: true, stockIn: { select: { id: true, batchNo: true } } } })
      : Promise.resolve([]),
  ]);

  const stockInMap = new Map(stockIns.map((row) => [row.id, row.batchNo]));
  const stockOutMap = new Map(stockOuts.map((row) => [row.id, row.batchNo]));
  const stockCheckMap = new Map(stockChecks.map((row) => [row.id, row.batchNo]));
  const stockTransferMap = new Map(stockTransfers.map((row) => [row.id, row.transferNo]));
  // 入库作废：流水 refId 指向作废记录，单号沿用原入库单 batchNo，定位到原入库单详情（其中含作废审计）
  const stockInVoidMap = new Map(stockInVoids.map((row) => [row.id, { stockInId: row.stockIn?.id ?? null, batchNo: row.stockIn?.batchNo ?? null }]));

  return (movement: MovementRow): { documentNo: string | null; documentId: string | null } => {
    switch (movement.refType) {
      case "StockIn":
        return { documentNo: stockInMap.get(movement.refId) ?? null, documentId: stockInMap.has(movement.refId) ? movement.refId : null };
      case "StockOut":
        return { documentNo: stockOutMap.get(movement.refId) ?? null, documentId: stockOutMap.has(movement.refId) ? movement.refId : null };
      case "StockCheck":
        return { documentNo: stockCheckMap.get(movement.refId) ?? null, documentId: stockCheckMap.has(movement.refId) ? movement.refId : null };
      case "StockTransfer":
        return { documentNo: stockTransferMap.get(movement.refId) ?? null, documentId: stockTransferMap.has(movement.refId) ? movement.refId : null };
      case "StockInVoid": {
        const record = stockInVoidMap.get(movement.refId);
        return { documentNo: record?.batchNo ?? null, documentId: record?.stockInId ?? null };
      }
      default:
        return { documentNo: null, documentId: null };
    }
  };
}

async function enrichMovements(movements: MovementRow[]) {
  const userIds = [...new Set(movements.map((row) => row.createdById).filter(Boolean))];
  const [users, resolveDocument] = await Promise.all([
    userIds.length ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } }) : Promise.resolve([]),
    resolveDocuments(movements),
  ]);
  const userNameMap = new Map(users.map((row) => [row.id, row.name || null]));

  return movements.map((movement) => {
    const document = resolveDocument(movement);
    return {
      ...movement,
      warehouseName: movement.warehouse?.name ?? null,
      operatorName: userNameMap.get(movement.createdById) ?? null,
      typeLabel: stockMovementTypeLabel(movement.type, movement.refType),
      documentNo: document.documentNo,
      documentId: document.documentId,
    };
  });
}

/**
 * 汇总独立于明细筛选：只按物料 + 仓库范围 + 日期期间计算，不受 type/refType 筛选与分页影响，
 * 否则页头合计与对账行会随筛选变化而失真。未指定物料时无法给出有意义的单物料对账，summary 返回 null。
 */
async function buildSummary(query: StockMovementQuery) {
  if (!query.materialId) return null;
  const allScope = query.allWarehouses || !query.warehouseId;
  const scopeWhere = allScope ? {} : { warehouseId: query.warehouseId };

  const [movements, inventories, material, warehouse] = await Promise.all([
    prisma.stockMovement.findMany({
      where: { materialId: query.materialId, ...scopeWhere },
      select: { id: true, warehouseId: true, type: true, refType: true, quantity: true, beforeQty: true, afterQty: true, createdAt: true },
    }),
    prisma.inventory.findMany({
      where: { materialId: query.materialId, ...scopeWhere },
      select: { warehouseId: true, quantity: true, totalAmount: true },
    }),
    prisma.material.findUnique({
      where: { id: query.materialId },
      select: { id: true, code: true, name: true, spec: true, unit: true },
    }),
    allScope
      ? Promise.resolve(null)
      : prisma.warehouse.findUnique({ where: { id: query.warehouseId }, select: { id: true, name: true, code: true } }),
  ]);

  const summary = computeMovementSummary({
    materialId: query.materialId,
    warehouseId: allScope ? null : query.warehouseId,
    allWarehouses: allScope,
    dateFrom: query.dateFrom,
    dateTo: query.dateTo,
    periodStart: query.periodStart,
    periodEnd: query.periodEnd,
    movements,
    inventories,
  });

  return { ...summary, material: material ?? null, warehouse: warehouse ?? null };
}

/** GET /api/erp/stock-movements：兼容原参数与响应结构（items + pagination），新增日期范围、汇总与行补全字段 */
export async function listStockMovements(query: StockMovementQuery) {
  const where: Record<string, unknown> = {};
  if (query.allWarehouses) {
    if (query.materialId) where.materialId = query.materialId;
  } else {
    if (query.warehouseId) where.warehouseId = query.warehouseId;
    if (query.materialId) where.materialId = query.materialId;
  }
  if (query.type) where.type = query.type;
  if (query.refType) where.refType = query.refType;
  if (query.refId) where.refId = query.refId;
  where.quantity = { not: 0 };
  if (query.search) {
    where.material = {
      is: {
        OR: [
          { code: { contains: query.search } },
          { name: { contains: query.search } },
          { spec: { contains: query.search } },
        ],
      },
    };
  }
  if (query.periodStart || query.periodEnd) {
    where.createdAt = {
      ...(query.periodStart ? { gte: query.periodStart } : {}),
      ...(query.periodEnd ? { lte: query.periodEnd } : {}),
    };
  }

  const [movements, total, summary, materialsWithMovements, inboundAggregate, outboundAggregate] = await Promise.all([
    prisma.stockMovement.findMany({
      where,
      include: {
        warehouse: { select: { id: true, name: true, code: true } },
        material: { select: { id: true, name: true, code: true, spec: true, unit: true } },
      },
      // 同一毫秒多笔流水用 id 倒序兜底，保证分页稳定
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: query.skip,
      take: query.pageSize,
    }),
    prisma.stockMovement.count({ where }),
    buildSummary(query),
    prisma.stockMovement.groupBy({ by: ["materialId"], where }),
    prisma.stockMovement.aggregate({ where: { ...where, quantity: { gt: 0 } }, _sum: { quantity: true } }),
    prisma.stockMovement.aggregate({ where: { ...where, quantity: { lt: 0 } }, _sum: { quantity: true } }),
  ]);
  const totalInCents = Math.round(Number(inboundAggregate._sum.quantity ?? 0) * 100);
  const totalOutCents = Math.round(Math.abs(Number(outboundAggregate._sum.quantity ?? 0)) * 100);

  const items = await enrichMovements(movements as MovementRow[]);

  return {
    items,
    pagination: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.ceil(total / query.pageSize) },
    summary,
    periodSummary: {
      materialCount: materialsWithMovements.length,
      movementCount: total,
      inboundTotal: totalInCents / 100,
      outboundTotal: totalOutCents / 100,
      netChange: (totalInCents - totalOutCents) / 100,
    },
    filters: {
      warehouseId: query.allWarehouses ? null : query.warehouseId || null,
      materialId: query.materialId || null,
      allWarehouses: query.allWarehouses,
      type: query.type || null,
      refType: query.refType || null,
      refId: query.refId || null,
      search: query.search || null,
      dateFrom: query.dateFrom,
      dateTo: query.dateTo,
    },
  };
}
