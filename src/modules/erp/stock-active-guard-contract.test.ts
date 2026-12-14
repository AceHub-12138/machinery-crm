import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const stockIn = read("src/app/api/erp/stock-in/route.ts");
const stockOut = read("src/app/api/erp/stock-out/route.ts");
const stockChecks = read("src/app/api/erp/stock-checks/route.ts");
const stockTransfers = read("src/app/api/erp/stock-transfers/route.ts");

describe("停用仓库与物料的出入库拦截契约", () => {
  it("普通入库同时拦截停用仓库与停用物料", () => {
    expect(stockIn).toContain('if (warehouseSnapshot.isActive === false) throw new Error("仓库已停用，不能入库")');
    expect(stockIn).toMatch(/material\.isActive === false[\s\S]{0,60}不能入库/);
  });

  it("出库拦截停用仓库与停用物料", () => {
    expect(stockOut).toContain('if (warehouseSnapshot.isActive === false) throw new Error("仓库已停用，不能出库")');
    expect(stockOut).toMatch(/material\.isActive === false[\s\S]{0,60}不能出库/);
  });

  it("创建盘点单校验仓库与物料启用状态，并映射为 400", () => {
    expect(stockChecks).toContain('if (warehouse.isActive === false) throw new Error("仓库已停用，不能盘点")');
    expect(stockChecks).toContain("isActive: true");
    expect(stockChecks).toContain("停用|不存在|物料");
    expect(stockChecks).toContain("error.message }, { status: 400 }");
  });

  it("库存调拨只接受启用仓库与启用物料", () => {
    expect(stockTransfers).toContain("isActive: true");
    expect(stockTransfers).toContain("仓库不存在或已停用");
    expect(stockTransfers).toContain("调拨明细存在停用物料");
  });
});
