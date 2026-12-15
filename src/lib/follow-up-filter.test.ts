import { describe, expect, it } from "vitest";
import { buildFollowUpWhere, parseFollowUpFilter } from "@/lib/follow-up-filter";

const NOW = new Date(2026, 11, 15, 10, 30, 0); // 本地时间 2026-12-15 10:30

function bounds(where: any) {
  const range = where.nextFollowDate;
  return {
    gte: range.gte instanceof Date ? range.gte.toISOString() : undefined,
    lt: range.lt instanceof Date ? range.lt.toISOString() : undefined,
    lte: range.lte instanceof Date ? range.lte.toISOString() : undefined,
  };
}

describe("parseFollowUpFilter", () => {
  it("只接受约定枚举，非法值忽略", () => {
    expect(parseFollowUpFilter("today")).toBe("today");
    expect(parseFollowUpFilter(" DUE ")).toBe("due");
    expect(parseFollowUpFilter("abc")).toBeNull();
    expect(parseFollowUpFilter("")).toBeNull();
  });
});

describe("buildFollowUpWhere", () => {
  it("today 为 [今日0点, 明日0点)", () => {
    const { gte, lt } = bounds(buildFollowUpWhere("today", NOW));
    expect(new Date(gte!).getTime()).toBe(new Date(2026, 11, 15, 0, 0, 0).getTime());
    expect(new Date(lt!).getTime()).toBe(new Date(2026, 11, 16, 0, 0, 0).getTime());
  });

  it("upcoming 为 [明日0点, 今日+7天0点) 开区间，与工作台统计一致", () => {
    const { gte, lt } = bounds(buildFollowUpWhere("upcoming", NOW));
    expect(new Date(gte!).getTime()).toBe(new Date(2026, 11, 16, 0, 0, 0).getTime());
    expect(new Date(lt!).getTime()).toBe(new Date(2026, 11, 22, 0, 0, 0).getTime());
  });

  it("overdue 为早于今日0点", () => {
    const { lt } = bounds(buildFollowUpWhere("overdue", NOW));
    expect(new Date(lt!).getTime()).toBe(new Date(2026, 11, 15, 0, 0, 0).getTime());
  });

  it("due 覆盖三组并集（< 今日+7天0点）", () => {
    const { lt } = bounds(buildFollowUpWhere("due", NOW));
    expect(new Date(lt!).getTime()).toBe(new Date(2026, 11, 22, 0, 0, 0).getTime());
  });
});
