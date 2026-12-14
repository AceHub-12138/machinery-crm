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
      const request = await tx.kitCheckDeleteRequest.findFirst({ where: { id }, include: { kitCheckResult: true } });
      if (!request) throw new ApprovalError("删除申请不存在", 404);
      if (request.status !== "PENDING") throw new ApprovalError("该申请已处理", 400);
      if (request.kitCheckResult.deletedAt) throw new ApprovalError("齐套结果已删除，无需重复审批", 409);

      const selfApproval = await evaluateSelfApproval(request.requesterId, user.id);
      if (!selfApproval.allowed) throw new ApprovalError(SELF_APPROVAL_BLOCKED_MESSAGE, 403);

      // 原子抢占：并发审批只有一个能把 PENDING 改掉
      const claimed = await tx.kitCheckDeleteRequest.updateMany({
        where: { id, status: "PENDING" },
        data: { status: "APPROVED", approverId: user.id, approvedAt: new Date(), approvalRemark: remark },
      });
      if (claimed.count !== 1) throw new ApprovalError("该申请已被其他操作处理，请刷新后重试", 409);

      await tx.kitCheckResult.update({
        where: { id: request.kitCheckResultId },
        data: { deletedAt: new Date(), deletedById: user.id, deleteReason: request.reason },
      });
      const approved = await tx.kitCheckDeleteRequest.findUniqueOrThrow({ where: { id } });
      await writeOperationLog(tx, {
        userId: user.id,
        action: "APPROVE_DELETE_KIT_CHECK_RESULT",
        entityType: "KitCheckResult",
        entityId: request.kitCheckResultId,
        afterData: { requestId: id, reason: request.reason, selfApproved: selfApproval.selfApproved },
      });
      return approved;
    });
    return NextResponse.json(row);
  } catch (error) {
    if (error instanceof ApprovalError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    return NextResponse.json({ error: error instanceof Error ? error.message : "审批失败" }, { status: 409 });
  }
}
