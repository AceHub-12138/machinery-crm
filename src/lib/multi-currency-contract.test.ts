import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(resolve(process.cwd(), path), "utf8");

describe("多币种闭环", () => {
  it("合同编辑器提交并锁定币种：报价转合同与编辑不可改", () => {
    const editor = read("src/components/contracts/contract-editor.tsx");
    expect(editor).toMatch(/currency: data\.currency \|\| "CNY"/);
    expect(editor).toMatch(/disabled=\{!!lockedMessage \|\| mode === "edit" \|\| Boolean\(quoteId\)\}/);
    expect(editor).toMatch(/合同币种创建后不可修改/);
    expect(editor).toMatch(/报价转合同锁定报价币种/);
    expect(editor).toMatch(/formatMoney\(subtotal, form\.currency\)/);
  });

  it("客户页报价币种跟随所选产品并拦截混币种", () => {
    const page = read("src/app/(app)/customers/[id]/page.tsx");
    expect(page).toMatch(/const quoteCurrency = selectedCurrencies\[0\] \|\| "CNY"/);
    expect(page).toMatch(/mixedQuoteCurrency/);
    expect(page).toMatch(/同一份报价只能包含同一币种的产品/);
    expect(page).toMatch(/currency: quoteCurrency/);
    expect(page).toMatch(/formatMoney\(quoteTotal, quoteCurrency\)/);
  });
});
