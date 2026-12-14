import { describe, expect, it } from "vitest";
import { buildCheckAdjustRemark, parseOptionalActualQty, resolveActualQuantities } from "@/lib/stock-check";

describe("盘点预填校验", () => {
  it("负数、非数字、Infinity 一律拒绝", () => {
    expect(parseOptionalActualQty(-5).ok).toBe(false);
    expect(parseOptionalActualQty("-0.01").ok).toBe(false);
    expect(parseOptionalActualQty("abc").ok).toBe(false);
    expect(parseOptionalActualQty(Number.POSITIVE_INFINITY).ok).toBe(false);
  });

  it("空值表示未填，0 合法", () => {
    expect(parseOptionalActualQty(null)).toEqual({ ok: true, value: null });
    expect(parseOptionalActualQty("")).toEqual({ ok: true, value: null });
    expect(parseOptionalActualQty(0)).toEqual({ ok: true, value: 0 });
    expect(parseOptionalActualQty("12.5")).toEqual({ ok: true, value: 12.5 });
  });
});

describe("盘点提交合并提交值与已存值", () => {
  const stored = [{ id: "a", actualQty: null }, { id: "b", actualQty: 5 }];

  it("空提交直接拒绝（复现：预填后 PUT items: [] 仍能 DONE）", () => {
    const result = resolveActualQuantities(stored, []);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.status).toBe(400);
      expect(result.error).toContain("不能直接完成盘点");
    }
  });

  it("预填负数无法通过空提交蒙混：已存值非法时拒绝", () => {
    const result = resolveActualQuantities([{ id: "a", actualQty: -5 }], []);
    expect(result.ok).toBe(false);
  });

  it("提交值优先于已存值，未提交项沿用已存值", () => {
    const result = resolveActualQuantities(stored, [{ id: "a", actualQty: 3 }]);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.values.get("a")).toBe(3);
      expect(result.values.get("b")).toBe(5);
    }
  });

  it("仍有明细没有实盘数时拒绝", () => {
    const result = resolveActualQuantities(stored, [{ id: "a", actualQty: 3 }].map((row) => row));
    expect(result.ok).toBe(true);
    const missing = resolveActualQuantities([{ id: "c", actualQty: null }], [{ id: "a", actualQty: 3 }]);
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.error).toContain("未填写实盘数量");
  });

  it("提交负值或非数字被拒绝", () => {
    expect(resolveActualQuantities(stored, [{ id: "a", actualQty: -1 }]).ok).toBe(false);
    expect(resolveActualQuantities(stored, [{ id: "a", actualQty: "x" }]).ok).toBe(false);
  });

  it("明细 id 缺失时拒绝", () => {
    expect(resolveActualQuantities(stored, [{ id: "", actualQty: 1 }]).ok).toBe(false);
  });
});

describe("盘点调整备注可追溯期间变动", () => {
  it("账面与盘点时结存不一致时标注期间发生出入库", () => {
    const remark = buildCheckAdjustRemark({ actualQty: 10, bookQty: 12, beforeQty: 9, reason: "盘亏" });
    expect(remark).toContain("实盘 10");
    expect(remark).toContain("账面 12");
    expect(remark).toContain("盘点期间发生出入库");
  });

  it("无期间变动时不加多余说明", () => {
    const remark = buildCheckAdjustRemark({ actualQty: 10, bookQty: 12, beforeQty: 12 });
    expect(remark).not.toContain("盘点期间发生出入库");
  });
});
