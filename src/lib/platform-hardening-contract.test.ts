import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const contractCreate = read("src/app/api/contracts/route.ts");
const contractEditor = read("src/components/contracts/contract-editor.tsx");
const productUpdate = read("src/app/api/products/[id]/route.ts");
const shipmentCreate = read("src/app/api/shipments/route.ts");
const shipmentUpdate = read("src/app/api/shipments/[id]/route.ts");

describe("平台端小修契约", () => {
  it("软删合同提示不再指向不存在的「合同回收站」", () => {
    expect(contractCreate).not.toContain("合同回收站");
    expect(contractCreate).toContain("请联系管理员处理");
  });

  it("合同编辑器签订日期兜底使用本地日期", () => {
    expect(contractEditor).toContain("toDateInput(data.signedDate) || localDateString()");
    expect(contractEditor).not.toContain('toDateInput(data.signedDate) || new Date().toISOString()');
  });

  it("产品更新币种统一大写并兼容空串，出厂价做数值校验", () => {
    expect(productUpdate).toContain("const nextCurrency = rawCurrency ? rawCurrency.toUpperCase() : undefined");
    expect(productUpdate).toContain("出厂价必须是不小于 0 的数字");
    expect(productUpdate).toContain("currency: nextCurrency");
  });

  it("发货附件限本人上传目录（新建与修改）", () => {
    expect(shipmentCreate).toContain("/uploads/shipments/crm/${user.id}/");
    expect(shipmentUpdate).toContain("/uploads/shipments/crm/${user.id}/");
    expect(shipmentUpdate).toContain("发货附件地址无效");
  });
});
