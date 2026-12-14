import { describe, expect, it } from "vitest";
import { scopeTasksForView } from "@/lib/task-scope";

const me = "u-me";
const other = "u-other";

const tasks = [
  { id: "demand", sourceType: "PurchaseDemand", status: "SUBMITTED", initiatorId: me },
  { id: "demand-draft", sourceType: "PurchaseDemand", status: "DRAFT", initiatorId: other },
  { id: "unlock-pending", sourceType: "ContractUnlockRequest", status: "PENDING", initiatorId: other },
  { id: "unlock-done", sourceType: "ContractUnlockRequest", status: "APPROVED", initiatorId: other },
  { id: "unlock-mine", sourceType: "ContractUnlockRequest", status: "PENDING", initiatorId: me },
  { id: "follow", sourceType: "CustomerFollowUp", status: "PENDING", initiatorId: other },
];

describe("任务四视图过滤", () => {
  it("收件箱包含 DRAFT/SUBMITTED 的采购需求（回归：曾整体消失）", () => {
    const ids = scopeTasksForView(tasks, "inbox", me).map((task) => task.id);
    expect(ids).toContain("demand");
    expect(ids).toContain("demand-draft");
  });

  it("收件箱只保留未处理的审批", () => {
    const ids = scopeTasksForView(tasks, "inbox", me).map((task) => task.id);
    expect(ids).toContain("unlock-pending");
    expect(ids).not.toContain("unlock-done");
  });

  it("我发起的只含本人事项", () => {
    const ids = scopeTasksForView(tasks, "initiated", me).map((task) => task.id);
    expect(ids).toEqual(["demand", "unlock-mine"]);
  });

  it("待我审批排除自己发起与已处理，且不含采购需求", () => {
    const ids = scopeTasksForView(tasks, "approval", me).map((task) => task.id);
    expect(ids).toEqual(["unlock-pending"]);
  });

  it("已处理视图不做额外过滤", () => {
    expect(scopeTasksForView(tasks, "handled", me)).toHaveLength(tasks.length);
  });
});
