import { prisma } from "@/lib/db";

export const SELF_APPROVAL_BLOCKED_MESSAGE = "不能审批自己提交的申请";

/** 审批类错误：携带 HTTP 状态码，避免统一按 409 返回 */
export class ApprovalError extends Error {
  readonly status: number;
  constructor(message: string, status = 409) {
    super(message);
    this.name = "ApprovalError";
    this.status = status;
  }
}

/**
 * 自批策略。
 *
 * 默认禁止「自己批自己」，否则审批形同虚设；但系统里只剩一名启用的超级管理员时，
 * 硬性禁止会让申请永远无人可批（单超管卡死），此时放行并在操作日志标记 selfApproved。
 */
export async function evaluateSelfApproval(
  requesterId: string,
  approverId: string,
): Promise<{ allowed: boolean; selfApproved: boolean }> {
  if (requesterId !== approverId) return { allowed: true, selfApproved: false };
  const activeSuperAdmins = await prisma.user.count({
    where: { role: "SUPER_ADMIN", isActive: true },
  });
  if (activeSuperAdmins <= 1) return { allowed: true, selfApproved: true };
  return { allowed: false, selfApproved: false };
}
