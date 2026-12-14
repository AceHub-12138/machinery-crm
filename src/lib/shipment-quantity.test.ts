import { describe, expect, it } from "vitest";
import { exceedsContractQuantity, isShippedStatus, totalContractQuantity } from "@/lib/shipment-quantity";

describe("合同明细数量合计", () => {
  it("按明细累加，忽略空值", () => {
    expect(totalContractQuantity([{ quantity: 1 }, { quantity: "2" }, { quantity: null }])).toBe(3);
    expect(totalContractQuantity(null)).toBe(0);
  });
});

describe("发货累计超发判断", () => {
  it("复现：合同 1 台，已发货 1 台后再把另一条 1 台改已发货 → 超发", () => {
    expect(exceedsContractQuantity({ contractTotal: 1, otherShipped: 1, currentQuantity: 1 })).toBe(true);
  });

  it("累计等于合同数量时不拦截", () => {
    expect(exceedsContractQuantity({ contractTotal: 1, otherShipped: 0, currentQuantity: 1 })).toBe(false);
  });

  it("合同没有明细数量时不做限制（历史数据）", () => {
    expect(exceedsContractQuantity({ contractTotal: 0, otherShipped: 100, currentQuantity: 100 })).toBe(false);
  });

  it("非数字一律按超发处理", () => {
    expect(exceedsContractQuantity({ contractTotal: 5, otherShipped: Number.NaN, currentQuantity: 1 })).toBe(true);
  });

  it("状态判定只认已发货与部分发货", () => {
    expect(isShippedStatus("SHIPPED")).toBe(true);
    expect(isShippedStatus("PARTIAL_SHIPPED")).toBe(true);
    expect(isShippedStatus("NOT_SHIPPED")).toBe(false);
  });
});
