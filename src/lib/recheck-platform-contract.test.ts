import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("第三轮复验：平台收尾项契约", () => {
  it("跟进筛选：Web 列表有下拉，非法值 400，按到期日排序，右界与工作台一致", () => {
    const page = read("src/app/(app)/customers/page.tsx");
    expect(page).toMatch(/aria-label="跟进提醒筛选"/);
    expect(page).toMatch(/params\.set\("followUp", followUp\)/);
    const service = read("src/modules/crm/customers/service.ts");
    expect(service).toMatch(/跟进提醒筛选值无效/);
    expect(service).toMatch(/nextFollowDate: "asc"/);
    const filter = read("src/lib/follow-up-filter.ts");
    expect(filter).toMatch(/gte: startOfTomorrow, lt: windowEnd/);
    expect(filter).toMatch(/nextFollowDate: \{ lt: windowEnd \}/);
  });

  it("币种服务端闭环：白名单、混币种拦截、转合同锁定、新建客户页传币种、脏值兼容", () => {
    const quoteRoute = read("src/app/api/customer-quotes/route.ts");
    expect(quoteRoute).toMatch(/normalizeCurrency\(body\.currency\)/);
    expect(quoteRoute).toMatch(/同一份报价只能包含同一币种的产品/);
    const contractRoute = read("src/app/api/contracts/route.ts");
    expect(contractRoute).toMatch(/转合同币种必须与来源报价币种一致/);
    expect(contractRoute).toMatch(/contractCurrency/);
    const contractPut = read("src/app/api/contracts/[id]/route.ts");
    expect(contractPut).toMatch(/canonicalCurrency\(contract\.currency\)/);
    const newCustomer = read("src/app/(app)/customers/new/page.tsx");
    expect(newCustomer).toMatch(/currency: String\(products\.find/);
  });

  it("分页稳定性：排序 id 兜底与末页删空回退", () => {
    for (const path of [
      "src/app/api/contracts/route.ts",
      "src/app/api/shipments/route.ts",
      "src/app/api/contract-unlock-requests/route.ts",
      "src/app/api/contract-delete-requests/route.ts",
      "src/app/api/contracts/[id]/payments/route.ts",
      "src/app/api/customers/[id]/quotes/route.ts",
      "src/app/api/follows/route.ts",
    ]) {
      expect(read(path)).toMatch(/\{ id: "desc" \}/);
    }
    expect(read("src/app/(app)/contracts/page.tsx")).toMatch(/page > data\.pagination\.totalPages/);
    expect(read("src/app/(app)/shipments/page.tsx")).toMatch(/page > data\.pagination\.totalPages/);
    expect(read("src/app/(app)/contract-unlock-requests/page.tsx")).toMatch(/page > data\.pagination\.totalPages/);
    expect(read("src/app/(app)/contract-delete-requests/page.tsx")).toMatch(/page > data\.pagination\.totalPages/);
  });

  it("深色收尾：主按钮反转、焦点环、打印回滚、登录页隔离", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/\.dark \.bg-gray-900/);
    expect(css).toMatch(/\.dark \.focus\\:ring-gray-900:focus/);
    expect(css).toMatch(/@media print/);
    expect(css).toMatch(/\.login-scope/);
    expect(read("src/app/login/page.tsx")).toMatch(/login-scope/);
  });

  it("上轮 5 项遗留：发货并发、盘点复检、报价更新竞态、附件 ../、产品 GET 枚举", () => {
    const shipments = read("src/app/api/shipments/route.ts");
    expect(shipments).toMatch(/TransactionIsolationLevel\.Serializable/);
    expect(shipments).toMatch(/ShipmentOverflowError/);
    const stockCheck = read("src/app/api/erp/stock-checks/[id]/route.ts");
    expect(stockCheck).toMatch(/盘点明细包含已停用或已删除的物料/);
    const updateContract = read("src/app/api/customer-quotes/[id]/update-contract/route.ts");
    expect(updateContract).toMatch(/contractPayment\.findMany/);
    expect(updateContract).toMatch(/TransactionIsolationLevel\.Serializable/);
    const contractRoute = read("src/app/api/contracts/route.ts");
    expect(contractRoute).toMatch(/isOwnedUploadUrl/);
    expect(read("src/app/api/shipments/route.ts")).toMatch(/isOwnedUploadUrl/);
    const products = read("src/app/api/products/route.ts");
    expect(products).toMatch(/产品类型无效/);
  });
});
