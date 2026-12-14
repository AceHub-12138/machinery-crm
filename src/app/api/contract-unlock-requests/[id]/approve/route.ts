import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin } from "@/lib/permissions";
import { writeOperationLog } from "@/lib/sales-items";

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  if (!isSuperAdmin(user)) return NextResponse.json({ error: "无权审批" }, { status: 403 });

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const before = await prisma.contractUnlockRequest.findUnique({ where: { id } });
  if (!before) return NextResponse.json({ error: "审批记录不存在" }, { status: 404 });
  if (before.status !== "PENDING") {
    return NextResponse.json({ error: "该申请已处理" }, { status: 400 });
  }
  // 禁止自批：发起人即审批人等于绕过审批
  if (before.requesterId === user.id) {
    return NextResponse.json({ error: "不能审批自己提交的申请" }, { status: 403 });
  }

  const approved = await prisma.$transaction(async (tx) => {
    // 原子抢占：并发审批时只有一个能把 PENDING 改成 APPROVED
    const claimed = await tx.contractUnlockRequest.updateMany({
      where: { id, status: "PENDING" },
      data: {
        status: "APPROVED",
        approverId: user.id,
        approvalRemark: body.approvalRemark || null,
        approvedAt: new Date(),
      },
    });
    if (claimed.count === 0) return null;
    const after = await tx.contractUnlockRequest.findUnique({ where: { id } });
    if (!after) return null;
    await tx.contract.update({
      where: { id: before.contractId },
      data: {
        editUnlockedUntil: new Date(Date.now() + 24 * 60 * 60 * 1000),
        editUnlockRequestId: id,
      },
    });
    await writeOperationLog(tx, {
      userId: user.id,
      action: "APPROVE_CONTRACT_UNLOCK",
      entityType: "ContractUnlockRequest",
      entityId: id,
      beforeData: before,
      afterData: after,
    });
    return after;
  });

  if (!approved) return NextResponse.json({ error: "该申请已被处理，请刷新后重试" }, { status: 409 });
  return NextResponse.json(approved);
}
