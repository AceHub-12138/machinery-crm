import { describe, expect, it } from "vitest";
import {
  addDaysToDateString,
  canOpenStockDocument,
  formatShanghaiDateTime,
  formatSignedQuantity,
  parseShanghaiDate,
  resolveMovementDateRange,
  shanghaiDateString,
  stockMovementDocumentHref,
  stockMovementTypeLabel,
} from "./stock-movement";
import {
  computeMovementSummary,
  parseStockMovementQuery,
  STOCK_MOVEMENT_DEFAULT_PAGE_SIZE,
  STOCK_MOVEMENT_MAX_PAGE,
  type InventoryFact,
  type MovementFact,
} from "@/modules/erp/inventory/stock-movements";

const shanghai = (text: string) => new Date(`${text}+08:00`);

function movement(overrides: Partial<MovementFact> & { id: string; quantity: number | string; createdAt: string }): MovementFact {
  return {
    warehouseId: "wh-1",
    type: "STOCK_IN",
    refType: "StockIn",
    beforeQty: 0,
    afterQty: 0,
    ...overrides,
  };
}

describe("库存流水类型中文映射", () => {
  it("五类流水与入库作废显示为约定中文", () => {
    expect(stockMovementTypeLabel("STOCK_IN", "StockIn")).toBe("入库");
    expect(stockMovementTypeLabel("STOCK_OUT", "StockOut")).toBe("出库");
    expect(stockMovementTypeLabel("CHECK_ADJUST", "StockCheck")).toBe("盘点调整");
    expect(stockMovementTypeLabel("TRANSFER_IN", "StockTransfer")).toBe("调拨入");
    expect(stockMovementTypeLabel("TRANSFER_OUT", "StockTransfer")).toBe("调拨出");
    expect(stockMovementTypeLabel("STOCK_OUT", "StockInVoid")).toBe("入库作废");
  });

  it("未知类型原样返回，不伪装成已知类型", () => {
    expect(stockMovementTypeLabel("UNKNOWN", "Other")).toBe("UNKNOWN");
  });
});

describe("Asia/Shanghai 日期边界", () => {
  it("start 为当日 00:00:00.000+08:00，end 为当日 23:59:59.999+08:00", () => {
    expect(parseShanghaiDate("2026-12-01", "start")?.toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(parseShanghaiDate("2026-12-01", "end")?.toISOString()).toBe("2026-12-01T15:59:59.999Z");
  });

  it("非法格式与不存在的日期返回 null", () => {
    for (const value of ["", "2026-1-1", "2026/12/01", "20261201", "2026-13-01", "2026-02-30", "2026-00-10", "abc"]) {
      expect(parseShanghaiDate(value, "start"), value).toBeNull();
      expect(parseShanghaiDate(value, "end"), value).toBeNull();
    }
  });

  it("时间按上海时区展示，跨日边界正确", () => {
    expect(formatShanghaiDateTime("2026-12-14T16:30:05.000Z")).toBe("2026-12-15 00:30:05");
    expect(formatShanghaiDateTime("2026-12-15T15:59:59.000Z")).toBe("2026-12-15 23:59:59");
    expect(formatShanghaiDateTime(null)).toBe("—");
    expect(formatShanghaiDateTime("not-a-date")).toBe("—");
  });

  it("日期快捷筛选：近30天含今天、本月从1号起、全部为空、自定义透传", () => {
    const now = new Date("2026-12-15T06:00:00.000Z"); // 上海 2026-12-15 14:00
    expect(shanghaiDateString(now)).toBe("2026-12-15");
    expect(resolveMovementDateRange("30d", "", "", now)).toEqual({ dateFrom: "2026-11-16", dateTo: "2026-12-15" });
    expect(resolveMovementDateRange("month", "", "", now)).toEqual({ dateFrom: "2026-12-01", dateTo: "2026-12-15" });
    expect(resolveMovementDateRange("all", "", "", now)).toEqual({ dateFrom: null, dateTo: null });
    expect(resolveMovementDateRange("custom", "2026-01-02", "2026-02-03", now)).toEqual({ dateFrom: "2026-01-02", dateTo: "2026-02-03" });
  });

  it("近30天跨月跨年与闰年计算", () => {
    expect(addDaysToDateString("2026-03-01", -1)).toBe("2026-02-28");
    expect(addDaysToDateString("2028-03-01", -1)).toBe("2028-02-29");
    expect(addDaysToDateString("2026-01-01", -1)).toBe("2025-12-31");
    expect(resolveMovementDateRange("30d", "", "", new Date("2026-01-10T02:00:00.000Z"))).toEqual({ dateFrom: "2025-12-12", dateTo: "2026-01-10" });
  });
});

describe("查询参数校验（非法返回业务文案，不抛 500）", () => {
  const parse = (query: string) => parseStockMovementQuery(new URLSearchParams(query));

  it("默认分页为 50，page 从 1 开始", () => {
    const result = parse("");
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.query.page).toBe(1);
      expect(result.query.pageSize).toBe(STOCK_MOVEMENT_DEFAULT_PAGE_SIZE);
      expect(result.query.pageSize).toBe(50);
      expect(result.query.skip).toBe(0);
    }
  });

  it("接受月报物料关键词并限制长度", () => {
    const result = parse("search=铸件");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.query.search).toBe("铸件");
    expect(parse(`search=${"a".repeat(101)}`).ok).toBe(false);
  });

  it("pageSize 上限 100，page 设上限", () => {
    expect(parse("page=3&pageSize=100").ok).toBe(true);
    for (const bad of ["pageSize=101", "pageSize=0", "pageSize=abc", "pageSize=1.5", "page=0", "page=-1", "page=abc", `page=${STOCK_MOVEMENT_MAX_PAGE + 1}`]) {
      const result = parse(bad);
      expect(result.ok, bad).toBe(false);
      if (!result.ok) expect(result.error.length).toBeGreaterThan(0);
    }
  });

  it("非法枚举与日期返回 400 文案", () => {
    expect(parse("type=NOT_A_TYPE").ok).toBe(false);
    expect(parse("allWarehouses=yes").ok).toBe(false);
    expect(parse("allWarehouses=1").ok).toBe(false); // 缺 materialId
    expect(parse("dateFrom=2026-02-30").ok).toBe(false);
    expect(parse("dateTo=2026/12/01").ok).toBe(false);
    expect(parse("dateFrom=2026-12-10&dateTo=2026-12-01").ok).toBe(false);
    expect(parse("materialId=m1&dateFrom=2026-12-01&dateTo=2026-12-01").ok).toBe(true);
  });

  it("解析日期为上海日界并保留兼容参数", () => {
    const result = parse("materialId=m1&warehouseId=w1&type=STOCK_OUT&refType=StockInVoid&refId=r1&dateFrom=2026-12-01&dateTo=2026-12-31&page=2&pageSize=20");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.query.materialId).toBe("m1");
    expect(result.query.warehouseId).toBe("w1");
    expect(result.query.type).toBe("STOCK_OUT");
    expect(result.query.refType).toBe("StockInVoid");
    expect(result.query.refId).toBe("r1");
    expect(result.query.periodStart?.toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(result.query.periodEnd?.toISOString()).toBe("2026-12-31T15:59:59.999Z");
    expect(result.query.skip).toBe(20);
  });

  it("allWarehouses=1 且指定物料时合法", () => {
    const result = parse("allWarehouses=1&materialId=m1");
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.query.allWarehouses).toBe(true);
  });
});

describe("期间汇总与对账计算", () => {
  it("五类流水按 quantity 正负归类，期初取开始前最后一笔 afterQty，对账平衡", () => {
    const movements: MovementFact[] = [
      // 期初：11-20 入库 20 → 20
      movement({ id: "m0", quantity: 20, beforeQty: 0, afterQty: 20, createdAt: "2026-11-20T09:00:00+08:00" }),
      // 期间：入库 +10
      movement({ id: "m1", quantity: 10, beforeQty: 20, afterQty: 30, createdAt: "2026-12-01T00:00:00+08:00" }),
      // 期间：出库 -3
      movement({ id: "m2", type: "STOCK_OUT", refType: "StockOut", quantity: -3, beforeQty: 30, afterQty: 27, createdAt: "2026-12-02T10:00:00+08:00" }),
      // 期间：盘点调增 +2
      movement({ id: "m3", type: "CHECK_ADJUST", refType: "StockCheck", quantity: 2, beforeQty: 27, afterQty: 29, createdAt: "2026-12-03T10:00:00+08:00" }),
      // 期间：盘点调减 -1
      movement({ id: "m4", type: "CHECK_ADJUST", refType: "StockCheck", quantity: -1, beforeQty: 29, afterQty: 28, createdAt: "2026-12-04T10:00:00+08:00" }),
      // 期间：调拨入 +5（其他仓调出另算）
      movement({ id: "m5", type: "TRANSFER_IN", refType: "StockTransfer", quantity: 5, beforeQty: 28, afterQty: 33, createdAt: "2026-12-05T10:00:00+08:00" }),
      // 期间：调拨出 -4
      movement({ id: "m6", type: "TRANSFER_OUT", refType: "StockTransfer", quantity: -4, beforeQty: 33, afterQty: 29, createdAt: "2026-12-06T10:00:00+08:00" }),
      // 期间：入库作废 -2
      movement({ id: "m7", type: "STOCK_OUT", refType: "StockInVoid", quantity: -2, beforeQty: 29, afterQty: 27, createdAt: "2026-12-31T23:59:59.999+08:00" }),
    ];
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
      periodStart: parseShanghaiDate("2026-12-01", "start"),
      periodEnd: parseShanghaiDate("2026-12-31", "end"),
      movements,
      inventories: [{ warehouseId: "wh-1", quantity: 27, totalAmount: 2700 }] as InventoryFact[],
    });

    expect(summary.openingQty).toBe(20);
    expect(summary.openingSource).toBe("MOVEMENT");
    expect(summary.inboundTotal).toBe(17); // 10 + 2 + 5
    expect(summary.outboundTotal).toBe(10); // 3 + 1 + 4 + 2
    expect(summary.netChange).toBe(7);
    expect(summary.currentQty).toBe(27);
    expect(summary.currentAmount).toBe(2700);
    expect(summary.afterPeriodNet).toBe(0);
    expect(summary.expectedQty).toBe(27);
    expect(summary.difference).toBe(0);
    expect(summary.balanced).toBe(true);
    expect(summary.movementCount).toBe(7);
    expect(summary.caliber).toContain("期初结存 + 期间入库 − 期间出库");
  });

  it("期间起点前最后一笔流水才作为期初（更早的流水不参与）", () => {
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-12-01",
      dateTo: null,
      periodStart: parseShanghaiDate("2026-12-01", "start"),
      periodEnd: null,
      movements: [
        movement({ id: "a", quantity: 5, beforeQty: 0, afterQty: 5, createdAt: "2026-11-01T08:00:00+08:00" }),
        movement({ id: "b", quantity: 7, beforeQty: 5, afterQty: 12, createdAt: "2026-11-30T23:59:59.999+08:00" }),
        movement({ id: "c", quantity: 3, beforeQty: 12, afterQty: 15, createdAt: "2026-12-01T00:00:00.000+08:00" }),
      ],
      inventories: [{ warehouseId: "wh-1", quantity: 15 }],
    });
    expect(summary.openingQty).toBe(12);
    expect(summary.inboundTotal).toBe(3);
    expect(summary.outboundTotal).toBe(0);
    expect(summary.currentQty).toBe(15);
    expect(summary.balanced).toBe(true);
  });

  it("无流水的历史库存：当前结存计入期初并标记来源，对账平衡不误报", () => {
    const summary = computeMovementSummary({
      materialId: "mat-legacy",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-11-16",
      dateTo: "2026-12-15",
      periodStart: parseShanghaiDate("2026-11-16", "start"),
      periodEnd: parseShanghaiDate("2026-12-15", "end"),
      movements: [],
      inventories: [{ warehouseId: "wh-1", quantity: 12.5, totalAmount: 500 }],
    });
    expect(summary.openingQty).toBe(12.5);
    expect(summary.openingSource).toBe("HISTORICAL_INVENTORY");
    expect(summary.inboundTotal).toBe(0);
    expect(summary.outboundTotal).toBe(0);
    expect(summary.netChange).toBe(0);
    expect(summary.currentQty).toBe(12.5);
    expect(summary.expectedQty).toBe(12.5);
    expect(summary.difference).toBe(0);
    expect(summary.balanced).toBe(true);
  });

  it("无流水且无库存：期初为 0 来源 NONE，对账平衡", () => {
    const summary = computeMovementSummary({
      materialId: "mat-empty",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: null,
      dateTo: null,
      periodStart: null,
      periodEnd: null,
      movements: [],
      inventories: [],
    });
    expect(summary.openingQty).toBe(0);
    expect(summary.openingSource).toBe("NONE");
    expect(summary.currentQty).toBe(0);
    expect(summary.balanced).toBe(true);
  });

  it("最早流水之前已有建账库存时，用最早一笔的 beforeQty 作为期初", () => {
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-12-01",
      dateTo: null,
      periodStart: parseShanghaiDate("2026-12-01", "start"),
      periodEnd: null,
      movements: [
        movement({ id: "a", quantity: 3, beforeQty: 5, afterQty: 8, createdAt: "2026-12-05T09:00:00+08:00" }),
      ],
      inventories: [{ warehouseId: "wh-1", quantity: 8 }],
    });
    expect(summary.openingQty).toBe(5);
    expect(summary.inboundTotal).toBe(3);
    expect(summary.currentQty).toBe(8);
    expect(summary.balanced).toBe(true);
  });

  it("全部仓库模式按各仓汇总，当前库存为各仓之和", () => {
    const movements: MovementFact[] = [
      movement({ id: "w1-a", warehouseId: "wh-1", quantity: 10, beforeQty: 0, afterQty: 10, createdAt: "2026-12-02T09:00:00+08:00" }),
      movement({ id: "w1-b", warehouseId: "wh-1", type: "TRANSFER_OUT", refType: "StockTransfer", quantity: -4, beforeQty: 10, afterQty: 6, createdAt: "2026-12-03T09:00:00+08:00" }),
      movement({ id: "w2-a", warehouseId: "wh-2", type: "TRANSFER_IN", refType: "StockTransfer", quantity: 4, beforeQty: 0, afterQty: 4, createdAt: "2026-12-03T09:00:00+08:00" }),
      movement({ id: "w2-b", warehouseId: "wh-2", type: "STOCK_OUT", refType: "StockOut", quantity: -1, beforeQty: 4, afterQty: 3, createdAt: "2026-12-04T09:00:00+08:00" }),
    ];
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: null,
      allWarehouses: true,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-31",
      periodStart: parseShanghaiDate("2026-12-01", "start"),
      periodEnd: parseShanghaiDate("2026-12-31", "end"),
      movements,
      inventories: [
        { warehouseId: "wh-1", quantity: 6, totalAmount: 600 },
        { warehouseId: "wh-2", quantity: 3, totalAmount: 300 },
        { warehouseId: "wh-3", quantity: 2, totalAmount: 100 }, // 无流水历史库存仓
      ],
    });
    expect(summary.allWarehouses).toBe(true);
    expect(summary.warehouseId).toBeNull();
    expect(summary.openingQty).toBe(2); // wh-1 0 + wh-2 0 + wh-3 历史库存 2
    expect(summary.openingSource).toBe("MIXED");
    expect(summary.inboundTotal).toBe(14); // 10 + 4
    expect(summary.outboundTotal).toBe(5); // 4 + 1
    expect(summary.netChange).toBe(9);
    expect(summary.currentQty).toBe(11); // 6 + 3 + 2
    expect(summary.currentAmount).toBe(1000);
    expect(summary.balanced).toBe(true);
    expect(summary.warehouses.map((row) => [row.warehouseId, row.currentQty])).toEqual([["wh-1", 6], ["wh-2", 3], ["wh-3", 2]]);
  });

  it("截止日早于当前时，期后变动参与对账，不把正常数据误报为不平", () => {
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-05",
      periodStart: parseShanghaiDate("2026-12-01", "start"),
      periodEnd: parseShanghaiDate("2026-12-05", "end"),
      movements: [
        movement({ id: "a", quantity: 10, beforeQty: 0, afterQty: 10, createdAt: "2026-12-02T09:00:00+08:00" }),
        movement({ id: "b", type: "STOCK_OUT", refType: "StockOut", quantity: -4, beforeQty: 10, afterQty: 6, createdAt: "2026-12-08T09:00:00+08:00" }),
      ],
      inventories: [{ warehouseId: "wh-1", quantity: 6 }],
    });
    expect(summary.inboundTotal).toBe(10);
    expect(summary.outboundTotal).toBe(0);
    expect(summary.afterPeriodNet).toBe(-4);
    expect(summary.expectedQty).toBe(6);
    expect(summary.currentQty).toBe(6);
    expect(summary.difference).toBe(0);
    expect(summary.balanced).toBe(true);
  });

  it("库存与流水不一致时标记不平并给出差额", () => {
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: null,
      dateTo: null,
      periodStart: null,
      periodEnd: null,
      movements: [movement({ id: "a", quantity: 10, beforeQty: 0, afterQty: 10, createdAt: "2026-12-02T09:00:00+08:00" })],
      inventories: [{ warehouseId: "wh-1", quantity: 8 }],
    });
    expect(summary.expectedQty).toBe(10);
    expect(summary.currentQty).toBe(8);
    expect(summary.difference).toBe(-2);
    expect(summary.balanced).toBe(false);
  });

  it("小数数量按分运算，0.1 + 0.2 不产生浮点误差误报不平", () => {
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-12-01",
      dateTo: null,
      periodStart: parseShanghaiDate("2026-12-01", "start"),
      periodEnd: null,
      movements: [
        movement({ id: "a", quantity: "0.1", beforeQty: "0", afterQty: "0.1", createdAt: "2026-12-02T09:00:00+08:00" }),
        movement({ id: "b", quantity: "0.2", beforeQty: "0.1", afterQty: "0.3", createdAt: "2026-12-03T09:00:00+08:00" }),
      ],
      inventories: [{ warehouseId: "wh-1", quantity: "0.3" }],
    });
    expect(summary.inboundTotal).toBe(0.3);
    expect(summary.currentQty).toBe(0.3);
    expect(summary.difference).toBe(0);
    expect(summary.balanced).toBe(true);
  });

  it("同一时间戳多笔流水按 id 排序稳定，期初取最后一条", () => {
    const createdAt = "2026-11-30T10:00:00+08:00";
    const summary = computeMovementSummary({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-12-01",
      dateTo: null,
      periodStart: parseShanghaiDate("2026-12-01", "start"),
      periodEnd: null,
      movements: [
        movement({ id: "z", quantity: 4, beforeQty: 0, afterQty: 4, createdAt }),
        movement({ id: "a", quantity: 6, beforeQty: 0, afterQty: 6, createdAt }),
      ],
      inventories: [{ warehouseId: "wh-1", quantity: 4 }],
    });
    // 同一时间戳按 id 升序兜底：z 排在 a 之后，期初取 z 的 afterQty
    expect(summary.openingQty).toBe(4);
    expect(summary.balanced).toBe(true);
  });
});

describe("数量变化与单据跳转", () => {
  it("数量变化带正负号", () => {
    expect(formatSignedQuantity(10)).toBe("+10");
    expect(formatSignedQuantity(-3.5)).toBe("-3.5");
    expect(formatSignedQuantity(0)).toBe("0");
  });

  it("单据跳转地址按类型定位，无定位能力返回 null", () => {
    expect(stockMovementDocumentHref("StockIn", "si-1")).toBe("/erp/stock-in?detailId=si-1");
    expect(stockMovementDocumentHref("StockInVoid", "si-origin")).toBe("/erp/stock-in?detailId=si-origin");
    expect(stockMovementDocumentHref("StockOut", "so-1")).toBe("/erp/stock-out?detailId=so-1");
    expect(stockMovementDocumentHref("StockCheck", "sc-1")).toBe("/erp/stock-check?detailId=sc-1");
    expect(stockMovementDocumentHref("StockTransfer", "tr-1")).toBe("/erp/stock-transfers?transferId=tr-1");
    expect(stockMovementDocumentHref("StockIn", null)).toBeNull();
    expect(stockMovementDocumentHref("Unknown", "x")).toBeNull();
  });

  it("仅超管与仓库岗位可打开单据页面，采购岗位单号降级为纯文本", () => {
    expect(canOpenStockDocument("SUPER_ADMIN")).toBe(true);
    expect(canOpenStockDocument("WAREHOUSE")).toBe(true);
    expect(canOpenStockDocument("PURCHASE")).toBe(false);
    expect(canOpenStockDocument("SALES")).toBe(false);
    expect(canOpenStockDocument(null)).toBe(false);
  });
});
