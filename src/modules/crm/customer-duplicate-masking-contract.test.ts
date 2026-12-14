import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

const createService = read("src/modules/crm/customers/service.ts");
const updateRoute = read("src/app/api/customers/[id]/route.ts");

describe("客户查重跨区域脱敏契约", () => {
  it("创建侧跨区域只返回 id", () => {
    expect(createService).toContain("if (!canAccessCustomer(user, existing))");
    expect(createService).toContain("{ duplicate: { id: existing.id } }");
  });

  it("编辑侧与创建侧一致：跨区域不回显公司名/联系人/电话", () => {
    expect(updateRoute).toContain("if (!canAccessCustomer(user, duplicate))");
    // 脱敏分支只带 id
    expect(updateRoute).toMatch(/不在你负责的范围内[\s\S]{0,120}duplicate: \{ id: duplicate\.id \}/);
  });

  it("编辑侧仅在可访问时才返回公司名与联系人", () => {
    const maskedIndex = updateRoute.indexOf("duplicate: { id: duplicate.id }");
    const detailIndex = updateRoute.indexOf("companyName: duplicate.companyName");
    expect(maskedIndex).toBeGreaterThan(-1);
    expect(detailIndex).toBeGreaterThan(maskedIndex);
  });
});
