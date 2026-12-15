import { NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { canAccessCustomer, getSessionUser } from "@/lib/permissions";
import {
  assertAmountCoversPaid,
  canEditContract,
  lockedContractMessage,
  paymentStatusFor,
  sumItems,
  writeOperationLog,
} from "@/lib/sales-items";

/** 报价更新合同业务错误：携带状态码 */
class UpdateContractError extends Error {
  readonly status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

function contractItemsFromQuoteItems(items: any[]) {
  return items.map((item: any) => ({
    productId: item.productId,
    itemType: item.itemType,
    productNameSnapshot: item.productNameSnapshot,
    productModelSnapshot: item.productModelSnapshot,
    factoryPriceSnapshot: item.factoryPriceSnapshot === null || item.factoryPriceSnapshot === undefined ? null : Number(item.factoryPriceSnapshot),
    contractPrice: item.quotedPrice === null || item.quotedPrice === undefined ? 0 : Number(item.quotedPrice),
    quantity: item.quantity || 1,
    sortOrder: item.sortOrder || 0,
  }));
}

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

  const { id } = await params;
  const quote = await prisma.customerQuote.findFirst({
    where: { id },
    include: {
      customer: { select: { id: true, region: true, businessLine: true, province: true, city: true } },
      items: { orderBy: { sortOrder: "asc" } },
    },
  });

  if (!quote) return NextResponse.json({ error: "报价不存在" }, { status: 404 });
  if (!canAccessCustomer(user, quote.customer)) {
    return NextResponse.json({ error: "无权更新该报价关联合同" }, { status: 403 });
  }

  const contract = await prisma.contract.findFirst({
    where: { sourceQuoteId: id, deletedAt: null },
    include: {
      customer: { select: { region: true, businessLine: true, province: true, city: true } },
      shipments: { select: { shipmentStatus: true } },
      items: { orderBy: { sortOrder: "asc" } },
    },
  });

  if (!contract) return NextResponse.json({ error: "该报价尚未生成合同" }, { status: 404 });
  if (!canEditContract(user, contract)) {
    return NextResponse.json({ error: lockedContractMessage() }, { status: 423 });
  }

  const mainItem = quote.items.find((item) => item.itemType === "MAIN");
  if (!mainItem) return NextResponse.json({ error: "报价缺少主产品明细" }, { status: 400 });

  const contractItems = contractItemsFromQuoteItems(quote.items);
  const amount = sumItems(contractItems);

  const updated = await prisma.$transaction(async (tx) => {
    // 事务内重新读取合同与有效回款：外层合同是事务前快照，并发回款会覆盖已收金额
    const current = await tx.contract.findUnique({
      where: { id: contract.id },
      include: { shipments: { select: { shipmentStatus: true } } },
    });
    if (!current || current.deletedAt) throw new UpdateContractError("该报价尚未生成合同", 404);
    if (!canEditContract(user, current)) throw new UpdateContractError(lockedContractMessage(), 423);
    const activePayments = await tx.contractPayment.findMany({
      where: { contractId: contract.id, status: "ACTIVE" },
      select: { amount: true },
    });
    const paidAmount = Math.round(activePayments.reduce((sum, payment) => sum + Number(payment.amount), 0) * 100) / 100;
    try {
      assertAmountCoversPaid(amount, paidAmount);
    } catch {
      throw new UpdateContractError("新合同金额低于当前已收款金额，无法自动更新，请先处理回款记录或手动修改合同。", 400);
    }

    const beforeData = await tx.contract.findUnique({
      where: { id: contract.id },
      include: { items: { orderBy: { sortOrder: "asc" } } },
    });

    await tx.contractItem.deleteMany({ where: { contractId: contract.id } });
    await tx.contractItem.createMany({
      data: contractItems.map((item) => ({ ...item, contractId: contract.id })),
    });

    const after = await tx.contract.update({
      where: { id: contract.id },
      data: {
        customerId: quote.customerId,
        productId: mainItem.productId,
        equipmentName: mainItem.productNameSnapshot,
        equipmentModel: mainItem.productModelSnapshot,
        amount,
        paidAmount,
        unpaidAmount: amount - paidAmount,
        paymentStatus: paymentStatusFor(amount, paidAmount),
      },
      include: {
        items: { orderBy: { sortOrder: "asc" } },
        customer: { select: { id: true, companyName: true, contactName: true, region: true, businessLine: true, province: true, city: true } },
      },
    });

    await writeOperationLog(tx, {
      userId: user.id,
      action: "QUOTE_UPDATE_CONTRACT",
      entityType: "Contract",
      entityId: contract.id,
      beforeData,
      afterData: after,
    });

    return after;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

  return NextResponse.json(updated);
  } catch (error: any) {
    if (error instanceof UpdateContractError) {
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (error?.code === "P2034" || /deadlock|serialization/i.test(String(error?.message))) {
      return NextResponse.json({ error: "并发提交冲突，请刷新后重试" }, { status: 409 });
    }
    console.error("[customer-quotes.update-contract.POST]", error);
    return NextResponse.json({ error: error.message || "报价更新合同失败" }, { status: 400 });
  }
}
