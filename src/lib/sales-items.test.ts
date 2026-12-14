import { describe, expect, it } from "vitest";
import {
  assertAmountCoversPaid,
  canRecordPayment,
  isAllowedContractStatusTransition,
  isContractStatus,
  paymentStatusFor,
} from "@/lib/sales-items";
import type { SessionUser } from "@/lib/permissions";

const salesUser = {
  id: "u-sales",
  role: "SALES",
  region: "华东",
  territories: [{ province: "江苏省", cities: [] }],
  viewScope: "self",
} as SessionUser;

const adminUser = { ...salesUser, id: "u-admin", role: "SUPER_ADMIN" } as SessionUser;

describe("合同状态迁移白名单", () => {
  it("允许草稿→已签订、已签订→已完成、已完成→已归档", () => {
    expect(isAllowedContractStatusTransition("DRAFT", "SIGNED")).toBe(true);
    expect(isAllowedContractStatusTransition("SIGNED", "COMPLETED")).toBe(true);
    expect(isAllowedContractStatusTransition("COMPLETED", "ARCHIVED")).toBe(true);
  });

  it("禁止终态回退为进行中", () => {
    expect(isAllowedContractStatusTransition("COMPLETED", "SIGNED")).toBe(false);
    expect(isAllowedContractStatusTransition("CANCELLED", "SIGNED")).toBe(false);
    expect(isAllowedContractStatusTransition("ARCHIVED", "DRAFT")).toBe(false);
  });

  it("状态枚举校验", () => {
    expect(isContractStatus("SIGNED")).toBe(true);
    expect(isContractStatus("WHATEVER")).toBe(false);
    expect(isContractStatus(null)).toBe(false);
  });
});

describe("回款授权与合同编辑解耦", () => {
  it("发货锁定的合同仍允许普通销售登记回款", () => {
    expect(canRecordPayment(salesUser, { contractStatus: "SIGNED" })).toBe(true);
  });

  it("终态合同需要解锁审批才能回款", () => {
    expect(canRecordPayment(salesUser, { contractStatus: "COMPLETED" })).toBe(false);
    expect(canRecordPayment(salesUser, { contractStatus: "COMPLETED", editUnlockedUntil: new Date(Date.now() + 60_000) })).toBe(true);
  });

  it("超级管理员不受限制", () => {
    expect(canRecordPayment(adminUser, { contractStatus: "CANCELLED" })).toBe(true);
  });
});

describe("金额按分比较", () => {
  it("0.1+0.2 与 0.3 视为相等，不误判为超额/未付清", () => {
    expect(() => assertAmountCoversPaid(0.3, 0.1 + 0.2)).not.toThrow();
    expect(paymentStatusFor(0.3, 0.1 + 0.2)).toBe("PAID");
  });

  it("确实少付一分时判为部分付款", () => {
    expect(paymentStatusFor(0.3, 0.29)).toBe("PARTIAL_PAID");
  });

  it("未收款与已付清边界", () => {
    expect(paymentStatusFor(100, 0)).toBe("UNPAID");
    expect(paymentStatusFor(100, 100)).toBe("PAID");
    expect(paymentStatusFor(100, 100.001)).toBe("PAID");
  });

  it("合同金额低于已收金额时抛错", () => {
    expect(() => assertAmountCoversPaid(99.99, 100)).toThrow();
  });
});
