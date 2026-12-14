import { prisma } from "@/lib/db";
import { isSuperAdmin, type SessionUser } from "@/lib/permissions";

const ASSIGNABLE_ROLES = ["SALES", "FOREIGN_TRADE"] as const;

type AssigneeResult =
  | { ok: true; userId: string | null }
  | { ok: false; status: number; message: string };

/**
 * 合同业务员归属校验。
 * 原实现直接 `salesUserId: body.salesUserId` 落库，普通销售可把合同改到任意账号（含停用账号、
 * 仓库/采购等非销售角色），或把同事的合同转到自己名下。规则：
 * - 不传：保持原值/默认本人；
 * - 传自己：允许；
 * - 传他人：仅超级管理员，且目标必须是启用中的销售/外贸账号。
 */
export async function resolveContractAssignee(
  user: SessionUser,
  targetId: string | null | undefined,
): Promise<AssigneeResult> {
  if (!targetId) return { ok: true, userId: null };
  if (targetId === user.id) return { ok: true, userId: targetId };
  if (!isSuperAdmin(user)) {
    return { ok: false, status: 403, message: "普通销售只能将合同归属自己，转交他人需超级管理员操作" };
  }
  const target = await prisma.user.findUnique({
    where: { id: targetId },
    select: { id: true, role: true, isActive: true, region: true },
  });
  if (!target || !target.isActive) {
    return { ok: false, status: 400, message: "目标业务员不存在或已停用" };
  }
  if (!(ASSIGNABLE_ROLES as readonly string[]).includes(target.role)) {
    return { ok: false, status: 400, message: "合同只能归属销售或外贸角色" };
  }
  // 区域一致性由客户可见范围保证：普通销售只能归属自己，跨区域改派只有超管能做，
  // 因此不再对超管额外限制目标区域，避免无法纠正历史错派。
  return { ok: true, userId: target.id };
}
