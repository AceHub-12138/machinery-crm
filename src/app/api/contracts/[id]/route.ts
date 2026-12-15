import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { canonicalCurrency, normalizeCurrency } from "@/lib/currency-code";
import { isOwnedUploadUrl } from "@/lib/upload-url";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin, canAccessCustomer } from "@/lib/permissions";
import { resolveContractAssignee } from "@/lib/contract-assignee";
import {
  assertAmountCoversPaid,
  buildItemsFromInputs,
  canEditContract,
  isAllowedContractStatusTransition,
  isContractLocked,
  isContractStatus,
  lockedContractMessage,
  paymentStatusFor,
  sumItems,
  writeOperationLog,
} from "@/lib/sales-items";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

    const { id } = await params;
    const contract = await prisma.contract.findFirst({
    where: { id, deletedAt: null },
    include: {
      customer: { select: { id: true, companyName: true, contactName: true, phone: true, region: true, businessLine: true, province: true, city: true } },
      salesUser: { select: { id: true, name: true } },
      product: { select: { id: true, model: true, category: true, factoryPrice: true } },
      sourceQuote: { select: { id: true } },
      items: {
        orderBy: { sortOrder: "asc" },
        include: { product: { include: { translations: { where: { language: "ZH" } } } } },
      },
      payments: {
        include: { createdBy: { select: { id: true, name: true } } },
        orderBy: { paymentDate: "desc" },
      },
      shipments: {
        include: { createdBy: { select: { id: true, name: true } } },
        orderBy: { shipmentDate: "desc" },
      },
      unlockRequests: {
        orderBy: { createdAt: "desc" },
        take: 5,
        include: {
          requester: { select: { id: true, name: true } },
          approver: { select: { id: true, name: true } },
        },
      },
      createdBy: { select: { id: true, name: true } },
    },
  });

    if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
    if (!canAccessCustomer(user, contract.customer)) {
      return NextResponse.json({ error: "无权查看该合同" }, { status: 403 });
    }

    return NextResponse.json({
      ...contract,
      isLocked: isContractLocked(contract),
      canEdit: canEditContract(user, contract),
    });
  } catch (error) {
    console.error("[contracts.id.GET]", error);
    return NextResponse.json({ error: "合同详情加载失败" }, { status: 500 });
  }
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

  const { id } = await params;
  let body: any;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求数据格式错误，请刷新页面后重试" }, { status: 400 });
  }

  const contract = await prisma.contract.findFirst({
    where: { id, deletedAt: null },
    include: {
      customer: { select: { region: true, businessLine: true, province: true, city: true } },
      shipments: { select: { shipmentStatus: true } },
      items: true,
    },
  });
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (!canAccessCustomer(user, contract.customer)) {
    return NextResponse.json({ error: "无权编辑该合同" }, { status: 403 });
  }
  if (!canEditContract(user, contract)) {
    return NextResponse.json({ error: lockedContractMessage() }, { status: 423 });
  }

  // 状态迁移白名单：禁止把已完成/已归档/已取消回退成进行中（否则解锁后可永久解除锁定），
  // 终态之间的迁移仅超级管理员可操作。
  if (body.contractStatus !== undefined && body.contractStatus !== contract.contractStatus) {
    if (!isContractStatus(body.contractStatus)) {
      return NextResponse.json({ error: "合同状态无效" }, { status: 400 });
    }
    if (!isAllowedContractStatusTransition(contract.contractStatus, body.contractStatus) && !isSuperAdmin(user)) {
      return NextResponse.json(
        { error: `合同状态不允许从「${contract.contractStatus}」变更为「${body.contractStatus}」，请联系超级管理员` },
        { status: 403 }
      );
    }
  }

  const customerId = body.customerId || contract.customerId;
  const customer = await prisma.customer.findFirst({ where: { id: customerId, deletedAt: null } });
  if (!customer) return NextResponse.json({ error: "客户不存在" }, { status: 404 });
  if (!canAccessCustomer(user, customer)) {
    return NextResponse.json({ error: "无权将合同转给该客户" }, { status: 403 });
  }

  // 业务员归属校验：普通销售不得改他人合同，目标账号须为启用中的销售/外贸且区域一致
  const assignee = await resolveContractAssignee(user, body.salesUserId);
  if (!assignee.ok) return NextResponse.json({ error: assignee.message }, { status: assignee.status });

  // 附件地址变更时必须是本人上传目录；保持原值不校验，避免历史附件无法保存
  if (
    body.attachmentUrl
    && body.attachmentUrl !== contract.attachmentUrl
    && !isSuperAdmin(user)
    && !isOwnedUploadUrl(body.attachmentUrl, `/uploads/contracts/crm/${user.id}/`)
  ) {
    return NextResponse.json({ error: "合同附件地址无效，请重新上传附件" }, { status: 400 });
  }

  // 币种创建后不可改：按规范化后的币种比较，兼容历史小写/带空格脏值；
  // 存量脏到无法识别的币种（如中文）不阻断其它字段保存（PUT 不会写 currency）。
  if (body.currency !== undefined && body.currency !== null && String(body.currency).trim() !== "") {
    const requestedCurrency = normalizeCurrency(body.currency);
    if (!requestedCurrency) {
      return NextResponse.json({ error: "币种无效，仅支持 CNY / USD / EUR" }, { status: 400 });
    }
    const storedCurrency = canonicalCurrency(contract.currency);
    if (storedCurrency && requestedCurrency !== storedCurrency) {
      return NextResponse.json({ error: "合同币种创建后不可修改，如需其他币种请新建合同" }, { status: 400 });
    }
  }


  const rawItems = Array.isArray(body.items) && body.items.length
    ? body.items
    : body.productId
      ? [{ productId: body.productId, itemType: "MAIN", contractPrice: body.amount ?? contract.amount, quantity: 1, sortOrder: 0 }]
      : contract.items.map((item) => ({
          productId: item.productId,
          itemType: item.itemType,
          contractPrice: item.contractPrice,
          quantity: item.quantity,
          estimatedShipmentDate: item.estimatedShipmentDate,
          sortOrder: item.sortOrder,
        }));

  try {
    const updated = await prisma.$transaction(async (tx) => {
      const itemData = await buildItemsFromInputs(tx, rawItems, "contractPrice");
      const mainItem = itemData.find((item) => item.itemType === "MAIN");
      if (!mainItem) throw new Error("必须选择主产品");

      const itemTotal = sumItems(itemData);
      const amount = itemTotal;
      // 已收金额必须在本事务内按有效回款重算：外层 contract 是事务前快照，
      // 并发回款时直接沿用会把刚收到的钱覆盖掉。
      const activePayments = await tx.contractPayment.findMany({
        where: { contractId: id, status: "ACTIVE" },
        select: { amount: true },
      });
      const paidAmount = Math.round(activePayments.reduce((sum, payment) => sum + Number(payment.amount), 0) * 100) / 100;
      assertAmountCoversPaid(amount, paidAmount);

      const beforeData = await tx.contract.findUnique({
        where: { id },
        include: { items: { orderBy: { sortOrder: "asc" } } },
      });

      await tx.contractItem.deleteMany({ where: { contractId: id } });
      await tx.contractItem.createMany({
        data: itemData.map((item) => ({ ...item, contractId: id })),
      });

      const after = await tx.contract.update({
        where: { id },
        data: {
          contractNo: body.contractNo ?? contract.contractNo,
          signedDate: body.signedDate ? new Date(body.signedDate) : undefined,
          estimatedShipmentDate: body.estimatedShipmentDate !== undefined
            ? (body.estimatedShipmentDate ? new Date(body.estimatedShipmentDate) : null)
            : undefined,
          customerId,
          salesUserId: assignee.userId || undefined,
          productId: mainItem.productId,
          equipmentName: mainItem.productNameSnapshot,
          equipmentModel: mainItem.productModelSnapshot,
          amount,
          paidAmount,
          unpaidAmount: amount - paidAmount,
          paymentStatus: paymentStatusFor(amount, paidAmount),
          attachmentUrl: body.attachmentUrl !== undefined ? (body.attachmentUrl || null) : undefined,
          remark: body.remark !== undefined ? (body.remark || null) : undefined,
          contractStatus: body.contractStatus || undefined,
        },
        include: {
          items: { orderBy: { sortOrder: "asc" } },
          customer: { select: { id: true, companyName: true, contactName: true, region: true, businessLine: true, province: true, city: true } },
        },
      });

      if (!isSuperAdmin(user) && contract.editUnlockRequestId) {
        await tx.contractUnlockRequest.updateMany({
          where: { id: contract.editUnlockRequestId, status: "APPROVED" },
          data: { status: "USED", usedAt: new Date() },
        });
        await tx.contract.update({
          where: { id },
          data: { editUnlockedUntil: null, editUnlockRequestId: null },
        });
      }

      await writeOperationLog(tx, {
        userId: user.id,
        action: "UPDATE_CONTRACT",
        entityType: "Contract",
        entityId: id,
        beforeData,
        afterData: after,
      });

      return after;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return NextResponse.json(updated);
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "保存合同失败" }, { status: 400 });
  }
  } catch (error: any) {
    console.error("[contracts.id.PUT]", error);
    return NextResponse.json({ error: error.message || "保存合同失败" }, { status: 500 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
  if (!isSuperAdmin(user)) return NextResponse.json({ error: "无权删除合同" }, { status: 403 });

  const { id } = await params;
  const before = await prisma.contract.findUnique({ where: { id } });
  if (!before) return NextResponse.json({ error: "合同不存在" }, { status: 404 });

  await prisma.$transaction(async (tx) => {
    const after = await tx.contract.update({ where: { id }, data: { deletedAt: new Date() } });
    await writeOperationLog(tx, {
      userId: user.id,
      action: "DELETE_CONTRACT",
      entityType: "Contract",
      entityId: id,
      beforeData: before,
      afterData: after,
    });
  });
  return NextResponse.json({ success: true });
}
