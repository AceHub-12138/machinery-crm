import { describe, expect, it } from "vitest";
import { collectCrmExportRows } from "./crm-export";

describe("CRM 导出分页收集", () => {
  it("按筛选后的总数逐页收集完整记录", async () => {
    const requests: Array<{ page: number; pageSize: number }> = [];
    const result = await collectCrmExportRows({
      initialRows: Array.from({ length: 20 }, (_, index) => index),
      total: 155,
      fetchPage: async (page, pageSize) => {
        requests.push({ page, pageSize });
        const start = (page - 1) * pageSize;
        return { rows: Array.from({ length: Math.min(pageSize, 155 - start) }, (_, offset) => start + offset), total: 155 };
      },
    });

    expect(result.rows).toHaveLength(155);
    expect(result.rows[0]).toBe(0);
    expect(result.rows[154]).toBe(154);
    expect(result.truncated).toBe(false);
    expect(requests).toEqual([{ page: 1, pageSize: 100 }, { page: 2, pageSize: 100 }]);
  });

  it("标记超过导出上限的结果", async () => {
    const result = await collectCrmExportRows({
      initialRows: [],
      total: 10001,
      fetchPage: async (page, pageSize) => ({ rows: Array.from({ length: pageSize }, (_, offset) => (page - 1) * pageSize + offset) }),
    });

    expect(result.rows).toHaveLength(10000);
    expect(result.truncated).toBe(true);
  });
});
