import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin } from "@/lib/permissions";
import { releaseShortageSource } from "@/lib/purchase-order-shortage-source";
import { releasePurchaseDemandAllocations } from "@/lib/purchase-demand-links";
import { writeOperationLog } from "@/lib/sales-items";
import { ApprovalError, SELF_APPROVAL_BLOCKED_MESSAGE, evaluateSelfApproval } from "@/lib/approval-guard";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  if (!isSuperAdmin(user)) return NextResponse.json({ error: "仅超级管理员可审批" }, { status: 403 });

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const remark = String(body?.remark || "").trim() || null;

  try {
    const result = await prisma.$transaction(async (tx) => {
      const request = await tx.purchaseOrderDeleteRequest.findFirst({ where: { id }, include: { purchaseOrder: true } });
      if (!request) throw new ApprovalError("删除申请不存在", 404);
      if (request.status !== "PENDING") throw new ApprovalError("该申请已处理", 400);
      if (request.purchaseOrder.deletedAt) throw new ApprovalError("采购订单已删除，无需重复审批", 409);

      const selfApproval = await evaluateSelfApproval(request.requesterId, user.id);
      if (!selfApproval.allowed) throw new ApprovalError(SELF_APPROVAL_BLOCKED_MESSAGE, 403);

      const received = await tx.purchaseOrderItem.count({
        where: { purchaseOrderId: request.purchaseOrderId, receivedQuantity: { gt: 0 } },
      });
      if (received) throw new ApprovalError("已有有效入库记录的采购订单不能删除", 409);

      // 原子抢占：并发审批只有一个能继续执行后续删除
      const claimed = await tx.purchaseOrderDeleteRequest.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "APPROVED", approverId: user.id, approvedAt: new Date(), approvalRemark: remark },
      });
      if (claimed.count !== 1) throw new ApprovalError("该申请已被其他操作处理，请刷新后重试", 409);

      const deletedAt = new Date();
      await tx.purchaseOrder.update({ where: { id: request.purchaseOrderId }, data: { deletedAt } });
      const releasedDemandAllocations = await releasePurchaseDemandAllocations(tx, request.purchaseOrderId);
      const releasedSources = await tx.purchaseOrderShortageSource.updateMany({
        where: { purchaseOrderId: request.purchaseOrderId, isActive: true },
        data: releaseShortageSource(deletedAt),
      });
      const approved = await tx.purchaseOrderDeleteRequest.findUniqueOrThrow({ where: { id } });
      await writeOperationLog(tx, {
        userId: user.id,
        action: "APPROVE_DELETE_PURCHASE_ORDER",
        entityType: "PurchaseOrder",
        entityId: request.purchaseOrderId,
        beforeData: request.purchaseOrder,
        afterData: {
          deletedAt,
          releasedDemandAllocations,
          releasedShortageSourceCount: releasedSources.count,
          selfApproved: selfApproval.selfApproved,
        },
      });
      return approved;
    });
    return NextResponse.json(result);
  } catch (error) {
    if (error instanceof ApprovalError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "审批失败" }, { status: 409 });
  }
}
