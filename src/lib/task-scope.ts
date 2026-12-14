/**
 * 任务四视图的过滤口径。
 *
 * 背景：把采购需求误并入「审批类」后，收件箱用 status === "PENDING" 过滤，
 * 而采购需求状态是 DRAFT/SUBMITTED，导致需求整体从收件箱消失；
 * 「我发起的 / 待我审批」也只按类型过滤，没有区分发起人。
 */

export const APPROVAL_SOURCE_TYPES = new Set([
  "ContractUnlockRequest",
  "ContractDeleteRequest",
  "ProductionOrderChangeRequest",
  "PurchaseOrderDeleteRequest",
  "KitCheckDeleteRequest",
]);

export type ScopedTask = {
  sourceType: string;
  status: string;
  initiatorId?: string;
};

export function scopeTasksForView<T extends ScopedTask>(tasks: T[], view: string, userId: string): T[] {
  if (view === "initiated") {
    return tasks.filter((task) => task.initiatorId === userId);
  }
  if (view === "approval") {
    // 待我审批：只看未处理审批，且不把自己发起的算进来（自批另有接口级拦截）
    return tasks.filter(
      (task) =>
        APPROVAL_SOURCE_TYPES.has(task.sourceType) &&
        task.status === "PENDING" &&
        task.initiatorId !== userId,
    );
  }
  if (view === "inbox") {
    // 收件箱：业务待办全收（含 DRAFT/SUBMITTED 的采购需求），审批只收未处理的
    return tasks.filter(
      (task) => !APPROVAL_SOURCE_TYPES.has(task.sourceType) || task.status === "PENDING",
    );
  }
  return tasks;
}
