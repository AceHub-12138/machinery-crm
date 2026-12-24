import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  canAccessERP: vi.fn(),
  getSessionUser: vi.fn(),
  stockMovementFindMany: vi.fn(),
  stockMovementCount: vi.fn(),
  stockMovementGroupBy: vi.fn(),
  stockMovementAggregate: vi.fn(),
  stockInFindMany: vi.fn(),
  stockOutFindMany: vi.fn(),
  stockCheckFindMany: vi.fn(),
  stockTransferFindMany: vi.fn(),
  stockInVoidFindMany: vi.fn(),
  userFindMany: vi.fn(),
  inventoryFindMany: vi.fn(),
  materialFindUnique: vi.fn(),
  warehouseFindUnique: vi.fn(),
}));

vi.mock("@/lib/db", () => ({
  prisma: {
    stockMovement: { findMany: mocks.stockMovementFindMany, count: mocks.stockMovementCount, groupBy: mocks.stockMovementGroupBy, aggregate: mocks.stockMovementAggregate },
    stockIn: { findMany: mocks.stockInFindMany },
    stockOut: { findMany: mocks.stockOutFindMany },
    stockCheck: { findMany: mocks.stockCheckFindMany },
    stockTransfer: { findMany: mocks.stockTransferFindMany },
    stockInVoid: { findMany: mocks.stockInVoidFindMany },
    user: { findMany: mocks.userFindMany },
    inventory: { findMany: mocks.inventoryFindMany },
    material: { findUnique: mocks.materialFindUnique },
    warehouse: { findUnique: mocks.warehouseFindUnique },
  },
}));

vi.mock("@/lib/permissions", () => ({
  canAccessERP: mocks.canAccessERP,
  getSessionUser: mocks.getSessionUser,
}));

import { GET } from "./route";

function request(query = "") {
  return new Request(`http://localhost/api/erp/stock-movements${query ? `?${query}` : ""}`) as never;
}

describe("GET /api/erp/stock-movements", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSessionUser.mockResolvedValue({ id: "u-1", role: "WAREHOUSE" });
    mocks.canAccessERP.mockReturnValue(true);
    mocks.stockMovementFindMany.mockResolvedValue([]);
    mocks.stockMovementCount.mockResolvedValue(0);
    mocks.stockMovementGroupBy.mockResolvedValue([]);
    mocks.stockMovementAggregate.mockResolvedValue({ _sum: { quantity: 0 } });
    mocks.stockInFindMany.mockResolvedValue([]);
    mocks.stockOutFindMany.mockResolvedValue([]);
    mocks.stockCheckFindMany.mockResolvedValue([]);
    mocks.stockTransferFindMany.mockResolvedValue([]);
    mocks.stockInVoidFindMany.mockResolvedValue([]);
    mocks.userFindMany.mockResolvedValue([]);
    mocks.inventoryFindMany.mockResolvedValue([]);
    mocks.materialFindUnique.mockResolvedValue({ id: "mat-1", code: "M-001", name: "底座铸件", spec: "HT250", unit: "件" });
    mocks.warehouseFindUnique.mockResolvedValue({ id: "wh-1", name: "成品仓", code: "CP" });
  });

  it("未登录返回 401，无 ERP 权限返回 403，且不查询数据库", async () => {
    mocks.getSessionUser.mockResolvedValueOnce(null);
    const unauthorized = await GET(request());
    expect(unauthorized.status).toBe(401);
    await expect(unauthorized.json()).resolves.toEqual({ error: "未登录" });

    mocks.getSessionUser.mockResolvedValueOnce({ id: "u-2", role: "SALES" });
    mocks.canAccessERP.mockReturnValueOnce(false);
    const forbidden = await GET(request("materialId=mat-1"));
    expect(forbidden.status).toBe(403);
    await expect(forbidden.json()).resolves.toEqual({ error: "无权限访问 ERP" });
    expect(mocks.stockMovementFindMany).not.toHaveBeenCalled();
  });

  it("非法日期 / 类型 / 分页返回 400 业务文案，不查库也不抛 500", async () => {
    for (const [query, error] of [
      ["dateFrom=2026-02-30", "开始日期格式无效，应为 YYYY-MM-DD"],
      ["dateTo=2026/12/01", "结束日期格式无效，应为 YYYY-MM-DD"],
      ["dateFrom=2026-12-10&dateTo=2026-12-01", "开始日期不能晚于结束日期"],
      ["type=BAD", "流水类型参数无效"],
      ["allWarehouses=1", "查看全部仓库明细时必须指定物料"],
      ["allWarehouses=yes&materialId=mat-1", "全部仓库参数无效"],
      ["page=0", "页码必须大于等于 1"],
      ["page=abc", "页码必须为正整数"],
      ["page=10001", "页码不能超过 10000"],
      ["pageSize=101", "每页条数必须在 1-100 之间"],
      ["pageSize=0", "每页条数必须在 1-100 之间"],
    ] as const) {
      const response = await GET(request(query));
      expect(response.status, query).toBe(400);
      await expect(response.json()).resolves.toEqual({ error });
    }
    expect(mocks.stockMovementFindMany).not.toHaveBeenCalled();
  });

  it("默认分页 50、createdAt desc + id desc 排序，日期按上海日界过滤并返回补全字段与汇总", async () => {
    const createdAt = "2026-12-10T02:00:00.000Z"; // 上海 2026-12-10 10:00
    mocks.stockMovementCount.mockResolvedValue(3);
    mocks.stockMovementFindMany.mockResolvedValue([
      {
        id: "mv-in",
        warehouseId: "wh-1",
        materialId: "mat-1",
        type: "STOCK_IN",
        quantity: "10",
        beforeQty: "5",
        afterQty: "15",
        refType: "StockIn",
        refId: "si-1",
        remark: null,
        createdById: "u-1",
        createdAt: new Date(createdAt),
        warehouse: { id: "wh-1", name: "成品仓", code: "CP" },
        material: { id: "mat-1", name: "底座铸件", code: "M-001", spec: "HT250", unit: "件" },
      },
      {
        id: "mv-void",
        warehouseId: "wh-1",
        materialId: "mat-1",
        type: "STOCK_OUT",
        quantity: "-2",
        beforeQty: "15",
        afterQty: "13",
        refType: "StockInVoid",
        refId: "void-1",
        remark: "入库单 SI-OLD 作废冲减：录错",
        createdById: "u-2",
        createdAt: new Date("2026-12-10T03:00:00.000Z"),
        warehouse: { id: "wh-1", name: "成品仓", code: "CP" },
        material: { id: "mat-1", name: "底座铸件", code: "M-001", spec: "HT250", unit: "件" },
      },
      {
        id: "mv-ghost",
        warehouseId: "wh-1",
        materialId: "mat-1",
        type: "STOCK_OUT",
        quantity: "-1",
        beforeQty: "13",
        afterQty: "12",
        refType: "StockOut",
        refId: "missing-doc",
        remark: null,
        createdById: "u-ghost",
        createdAt: new Date("2026-12-10T04:00:00.000Z"),
        warehouse: { id: "wh-1", name: "成品仓", code: "CP" },
        material: { id: "mat-1", name: "底座铸件", code: "M-001", spec: "HT250", unit: "件" },
      },
    ]);
    mocks.stockInFindMany.mockResolvedValue([{ id: "si-1", batchNo: "RK2026121001" }]);
    mocks.stockInVoidFindMany.mockResolvedValue([{ id: "void-1", stockIn: { id: "si-origin", batchNo: "SI-OLD" } }]);
    mocks.userFindMany.mockResolvedValue([{ id: "u-1", name: "张三" }, { id: "u-2", name: "李四" }]);
    mocks.inventoryFindMany.mockResolvedValue([{ warehouseId: "wh-1", quantity: "12", totalAmount: "1440" }]);

    const response = await GET(request("materialId=mat-1&warehouseId=wh-1&dateFrom=2026-12-01&dateTo=2026-12-15"));
    expect(response.status).toBe(200);
    const body = await response.json();

    // 排序与分页
    expect(mocks.stockMovementFindMany).toHaveBeenCalledWith(expect.objectContaining({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      skip: 0,
      take: 50,
    }));
    const movementQuery = mocks.stockMovementFindMany.mock.calls[0][0];
    expect(movementQuery.where.createdAt.gte.toISOString()).toBe("2026-11-30T16:00:00.000Z");
    expect(movementQuery.where.createdAt.lte.toISOString()).toBe("2026-12-15T15:59:59.999Z");
    expect(body.pagination).toEqual({ page: 1, pageSize: 50, total: 3, totalPages: 1 });

    // 行补全：单据编号、操作人、仓库名、类型中文
    const [inRow, voidRow, ghostRow] = body.items;
    expect(inRow).toMatchObject({ documentNo: "RK2026121001", documentId: "si-1", operatorName: "张三", warehouseName: "成品仓", typeLabel: "入库" });
    expect(voidRow).toMatchObject({ documentNo: "SI-OLD", documentId: "si-origin", operatorName: "李四", typeLabel: "入库作废" });
    expect(ghostRow).toMatchObject({ documentNo: null, documentId: null, operatorName: null, typeLabel: "出库" });

    // 汇总：期初取开始前最后一笔（mock 未返回开始前流水 → 最早一笔 beforeQty 5），入库 10，出库 3，当前 12
    expect(body.summary).toMatchObject({
      materialId: "mat-1",
      warehouseId: "wh-1",
      allWarehouses: false,
      dateFrom: "2026-12-01",
      dateTo: "2026-12-15",
      openingQty: 5,
      inboundTotal: 10,
      outboundTotal: 3,
      netChange: 7,
      currentQty: 12,
      currentAmount: 1440,
      expectedQty: 12,
      difference: 0,
      balanced: true,
      material: { id: "mat-1", code: "M-001", name: "底座铸件" },
      warehouse: { id: "wh-1", name: "成品仓" },
    });
    expect(body.summary.caliber).toContain("期间入库合计");
    expect(body.filters).toMatchObject({ warehouseId: "wh-1", materialId: "mat-1", allWarehouses: false, dateFrom: "2026-12-01", dateTo: "2026-12-15" });
  });

  it("全部仓库模式按 materialId 查全部仓库并汇总各仓库存", async () => {
    mocks.stockMovementCount.mockResolvedValue(1);
    mocks.stockTransferFindMany.mockResolvedValue([{ id: "tr-1", transferNo: "DB20261205001" }]);
    mocks.userFindMany.mockResolvedValue([{ id: "u-1", name: "张三" }]);
    mocks.inventoryFindMany.mockResolvedValue([
      { warehouseId: "wh-1", quantity: "4", totalAmount: "400" },
      { warehouseId: "wh-2", quantity: "6", totalAmount: "600" },
    ]);
    mocks.stockMovementFindMany.mockImplementationOnce(async () => [
      {
        id: "mv-1", warehouseId: "wh-1", materialId: "mat-1", type: "TRANSFER_IN", quantity: "4", beforeQty: "0", afterQty: "4",
        refType: "StockTransfer", refId: "tr-1", remark: null, createdById: "u-1", createdAt: new Date("2026-12-05T02:00:00.000Z"),
        warehouse: { id: "wh-1", name: "成品仓", code: "CP" },
        material: { id: "mat-1", name: "底座铸件", code: "M-001", spec: "HT250", unit: "件" },
      },
    ]);
    mocks.stockMovementFindMany.mockImplementationOnce(async () => [
      { id: "mv-1", warehouseId: "wh-1", type: "TRANSFER_IN", refType: "StockTransfer", quantity: "4", beforeQty: "0", afterQty: "4", createdAt: new Date("2026-12-05T02:00:00.000Z") },
    ]);

    const response = await GET(request("allWarehouses=1&materialId=mat-1"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(mocks.stockMovementFindMany.mock.calls[0][0].where).toMatchObject({ materialId: "mat-1" });
    expect(mocks.stockMovementFindMany.mock.calls[0][0].where.warehouseId).toBeUndefined();
    expect(body.items[0]).toMatchObject({ documentNo: "DB20261205001", documentId: "tr-1", warehouseName: "成品仓", typeLabel: "调拨入" });
    expect(body.summary).toMatchObject({ allWarehouses: true, warehouseId: null, openingQty: 6, openingSource: "MIXED", inboundTotal: 4, outboundTotal: 0, currentQty: 10, currentAmount: 1000, balanced: true });
    expect(body.summary.warehouse).toBeNull();
  });

  it("五类单据各一笔：类型中文、单据编号、操作人、仓库名正确", async () => {
    const base = { warehouseId: "wh-1", materialId: "mat-1", remark: null, createdById: "u-1", createdAt: new Date("2026-12-10T02:00:00.000Z"), warehouse: { id: "wh-1", name: "成品仓", code: "CP" }, material: { id: "mat-1", name: "底座铸件", code: "M-001", spec: "HT250", unit: "件" } };
    mocks.stockMovementCount.mockResolvedValue(6);
    mocks.stockMovementFindMany.mockResolvedValueOnce([
      { ...base, id: "r6", type: "STOCK_OUT", quantity: "-2", beforeQty: "12", afterQty: "10", refType: "StockInVoid", refId: "void-1" },
      { ...base, id: "r5", type: "TRANSFER_OUT", quantity: "-3", beforeQty: "15", afterQty: "12", refType: "StockTransfer", refId: "tr-1" },
      { ...base, id: "r4", type: "TRANSFER_IN", quantity: "3", beforeQty: "0", afterQty: "3", refType: "StockTransfer", refId: "tr-1" },
      { ...base, id: "r3", type: "CHECK_ADJUST", quantity: "-1", beforeQty: "16", afterQty: "15", refType: "StockCheck", refId: "sc-1" },
      { ...base, id: "r2", type: "STOCK_OUT", quantity: "-4", beforeQty: "20", afterQty: "16", refType: "StockOut", refId: "so-1" },
      { ...base, id: "r1", type: "STOCK_IN", quantity: "20", beforeQty: "0", afterQty: "20", refType: "StockIn", refId: "si-1" },
    ]);
    mocks.stockMovementFindMany.mockResolvedValueOnce([
      { id: "r1", warehouseId: "wh-1", type: "STOCK_IN", refType: "StockIn", quantity: "20", beforeQty: "0", afterQty: "20", createdAt: new Date("2026-12-01T02:00:00.000Z") },
      { id: "r2", warehouseId: "wh-1", type: "STOCK_OUT", refType: "StockOut", quantity: "-4", beforeQty: "20", afterQty: "16", createdAt: new Date("2026-12-02T02:00:00.000Z") },
      { id: "r3", warehouseId: "wh-1", type: "CHECK_ADJUST", refType: "StockCheck", quantity: "-1", beforeQty: "16", afterQty: "15", createdAt: new Date("2026-12-03T02:00:00.000Z") },
      { id: "r4", warehouseId: "wh-1", type: "TRANSFER_IN", refType: "StockTransfer", quantity: "3", beforeQty: "12", afterQty: "15", createdAt: new Date("2026-12-04T02:00:00.000Z") },
      { id: "r5", warehouseId: "wh-1", type: "TRANSFER_OUT", refType: "StockTransfer", quantity: "-3", beforeQty: "15", afterQty: "12", createdAt: new Date("2026-12-05T02:00:00.000Z") },
      { id: "r6", warehouseId: "wh-1", type: "STOCK_OUT", refType: "StockInVoid", quantity: "-2", beforeQty: "12", afterQty: "10", createdAt: new Date("2026-12-06T02:00:00.000Z") },
    ]);
    mocks.stockInFindMany.mockResolvedValue([{ id: "si-1", batchNo: "RK2026120101" }]);
    mocks.stockOutFindMany.mockResolvedValue([{ id: "so-1", batchNo: "CK2026120201" }]);
    mocks.stockCheckFindMany.mockResolvedValue([{ id: "sc-1", batchNo: "PD2026120301" }]);
    mocks.stockTransferFindMany.mockResolvedValue([{ id: "tr-1", transferNo: "DB2026120401" }]);
    mocks.stockInVoidFindMany.mockResolvedValue([{ id: "void-1", stockIn: { id: "si-origin", batchNo: "RK2026113001" } }]);
    mocks.userFindMany.mockResolvedValue([{ id: "u-1", name: "张三" }]);
    mocks.inventoryFindMany.mockResolvedValue([{ warehouseId: "wh-1", quantity: "10", totalAmount: "1000" }]);

    const response = await GET(request("materialId=mat-1&warehouseId=wh-1"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.items.map((row: any) => [row.typeLabel, row.documentNo, row.operatorName, row.warehouseName])).toEqual([
      ["入库作废", "RK2026113001", "张三", "成品仓"],
      ["调拨出", "DB2026120401", "张三", "成品仓"],
      ["调拨入", "DB2026120401", "张三", "成品仓"],
      ["盘点调整", "PD2026120301", "张三", "成品仓"],
      ["出库", "CK2026120201", "张三", "成品仓"],
      ["入库", "RK2026120101", "张三", "成品仓"],
    ]);
    expect(body.items[0].documentId).toBe("si-origin");
    // 入库合计含调拨入与盘点调增；出库合计含调拨出、盘点调减与入库作废
    expect(body.summary).toMatchObject({ openingQty: 0, inboundTotal: 23, outboundTotal: 10, netChange: 13, currentQty: 10, balanced: false, difference: -3 });
  });

  it("未指定物料时保持兼容：返回流水与分页，summary 为 null", async () => {
    const response = await GET(request("refType=StockIn&refId=si-1"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.summary).toBeNull();
    expect(body.pagination).toEqual({ page: 1, pageSize: 50, total: 0, totalPages: 0 });
    expect(mocks.materialFindUnique).not.toHaveBeenCalled();
  });

  it("数据库异常返回 500 文案，不泄露内部错误", async () => {
    mocks.stockMovementFindMany.mockRejectedValue(new Error("connection lost"));
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const response = await GET(request("materialId=mat-1"));
    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toEqual({ error: "库存流水加载失败" });
    spy.mockRestore();
  });
});
