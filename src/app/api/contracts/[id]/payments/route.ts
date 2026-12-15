import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin, canAccessCustomer } from "@/lib/permissions";
import { canRecordPayment, lockedContractMessage, recalculateContractPayments, writeOperationLog } from "@/lib/sales-items";
import { paginationMeta, parsePagination } from "@/lib/pagination";

async function getContractForPayment(contractId: string) {
  return prisma.contract.findFirst({
    where: { id: contractId, deletedAt: null },
    include: {
      customer: { select: { region: true, businessLine: true, province: true, city: true } },
      shipments: { select: { shipmentStatus: true } },
    },
  });
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

  const paging = parsePagination(new URL(request.url).searchParams);
  if (!paging.ok) return NextResponse.json({ error: paging.error }, { status: 400 });
  const { id } = await params;
  const contract = await getContractForPayment(id);
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (!canAccessCustomer(user, contract.customer)) {
    return NextResponse.json({ error: "无权访问" }, { status: 403 });
  }

  const include = { createdBy: { select: { id: true, name: true } } };
  if (paging.enabled) {
    const [payments, total] = await Promise.all([
      prisma.contractPayment.findMany({ where: { contractId: id }, include, orderBy: [{ paymentDate: "desc" }, { id: "desc" }], skip: paging.skip, take: paging.pageSize }),
      prisma.contractPayment.count({ where: { contractId: id } }),
    ]);
    return NextResponse.json({ items: payments, pagination: paginationMeta(paging.page, paging.pageSize, total) });
  }
  const payments = await prisma.contractPayment.findMany({
    where: { contractId: id },
    include,
    orderBy: [{ paymentDate: "desc" }, { id: "desc" }],
  });
  return NextResponse.json(payments);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

  const { id } = await params;
  const body = await request.json();
  // 空值与 0 元回款都视为无效：原实现 Number("")=0 可通过校验，产生 0 元回款记录
  if (body.amount === undefined || body.amount === null || String(body.amount).trim() === "") {
    return NextResponse.json({ error: "回款金额为必填项" }, { status: 400 });
  }
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount < 0.01) {
    return NextResponse.json({ error: "回款金额不能小于 0.01" }, { status: 400 });
  }
  if (Number(amount.toFixed(2)) !== amount) {
    return NextResponse.json({ error: "回款金额最多保留两位小数" }, { status: 400 });
  }
  if (!body.paymentDate) {
    return NextResponse.json({ error: "回款日期为必填项" }, { status: 400 });
  }

  const contract = await getContractForPayment(id);
  if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
  if (!canAccessCustomer(user, contract.customer)) {
    return NextResponse.json({ error: "无权访问" }, { status: 403 });
  }
  if (!canRecordPayment(user, contract)) {
    return NextResponse.json({ error: lockedContractMessage() }, { status: 423 });
  }

  try {
    // 串行化隔离：避免两笔并发回款各自读到旧 paidAmount 后双双通过超额校验
    const payment = await prisma.$transaction(async (tx) => {
      const created = await tx.contractPayment.create({
        data: {
          contractId: id,
          amount,
          paymentDate: new Date(body.paymentDate),
          paymentMethod: body.paymentMethod || null,
          remark: body.remark || null,
          status: "ACTIVE",
          createdById: user.id,
        },
      });
      await recalculateContractPayments(tx, id);
      await writeOperationLog(tx, {
        userId: user.id,
        action: "CREATE_PAYMENT",
        entityType: "ContractPayment",
        entityId: created.id,
        afterData: created,
      });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
    return NextResponse.json(payment, { status: 201 });
  } catch (error: any) {
    return NextResponse.json({ error: error.message || "新增回款失败" }, { status: 400 });
  }
}
