import { beforeEach, describe, expect, it, vi } from "vitest";

const countMock = vi.fn();
vi.mock("@/lib/db", () => ({ prisma: { user: { count: (...args: unknown[]) => countMock(...args) } } }));

const { evaluateSelfApproval } = await import("@/lib/approval-guard");

describe("审批自批策略", () => {
  beforeEach(() => countMock.mockReset());

  it("审批他人不查超管数量，直接放行", async () => {
    const result = await evaluateSelfApproval("u-1", "u-2");
    expect(result).toEqual({ allowed: true, selfApproved: false });
    expect(countMock).not.toHaveBeenCalled();
  });

  it("多个超管时禁止自批", async () => {
    countMock.mockResolvedValue(2);
    const result = await evaluateSelfApproval("u-1", "u-1");
    expect(result.allowed).toBe(false);
  });

  it("仅剩一名超管时允许自批并标记审计", async () => {
    countMock.mockResolvedValue(1);
    const result = await evaluateSelfApproval("u-1", "u-1");
    expect(result).toEqual({ allowed: true, selfApproved: true });
  });
});
