import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin } from "@/lib/permissions";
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
    const row = await prisma.$transaction(async (tx) => {
      const request = await tx.purchaseOrderDeleteRequest.findFirst({ where: { id } });
      if (!request) throw new ApprovalError("删除申请不存在", 404);
      if (request.status !== "PENDING") throw new ApprovalError("该申请已处理", 400);

      const selfApproval = await evaluateSelfApproval(request.requesterId, user.id);
      if (!selfApproval.allowed) throw new ApprovalError(SELF_APPROVAL_BLOCKED_MESSAGE, 403);

      const claimed = await tx.purchaseOrderDeleteRequest.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "REJECTED", approverId: user.id, rejectedAt: new Date(), approvalRemark: remark },
      });
      if (claimed.count !== 1) throw new ApprovalError("该申请已被其他操作处理，请刷新后重试", 409);

      const rejected = await tx.purchaseOrderDeleteRequest.findUniqueOrThrow({ where: { id } });
      await writeOperationLog(tx, {
        userId: user.id,
        action: "REJECT_DELETE_PURCHASE_ORDER",
        entityType: "PurchaseOrder",
        entityId: request.purchaseOrderId,
        afterData: { requestId: id, remark, selfApproved: selfApproval.selfApproved },
      });
      return rejected;
    });
    return NextResponse.json(row);
  } catch (error) {
    if (error instanceof ApprovalError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "审批失败" }, { status: 409 });
  }
}
