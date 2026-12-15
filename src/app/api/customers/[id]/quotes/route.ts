import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser, canAccessCustomer } from "@/lib/permissions";
import { paginationMeta, parsePagination } from "@/lib/pagination";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

  const paging = parsePagination(new URL(request.url).searchParams);
  if (!paging.ok) return NextResponse.json({ error: paging.error }, { status: 400 });
  const { id } = await params;

  const customer = await prisma.customer.findFirst({
    where: { id, deletedAt: null },
  });
  if (!customer) return NextResponse.json({ error: "客户不存在" }, { status: 404 });
  if (!canAccessCustomer(user, customer)) {
    return NextResponse.json({ error: "无权限" }, { status: 403 });
  }

  const include = {
    product: {
      include: { translations: { where: { language: "ZH" as const } } },
    },
    items: {
      orderBy: { sortOrder: "asc" as const },
      include: {
        product: {
          include: { translations: { where: { language: "ZH" as const } } },
        },
      },
    },
    sourceContract: {
      select: { id: true, contractNo: true, contractStatus: true, amount: true },
    },
    createdBy: { select: { name: true } },
  };
  if (paging.enabled) {
    const [quotes, total] = await Promise.all([
      prisma.customerQuote.findMany({ where: { customerId: id }, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: paging.skip, take: paging.pageSize }),
      prisma.customerQuote.count({ where: { customerId: id } }),
    ]);
    return NextResponse.json({ items: quotes, pagination: paginationMeta(paging.page, paging.pageSize, total) });
  }
  const quotes = await prisma.customerQuote.findMany({
    where: { customerId: id },
    include,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  });

  return NextResponse.json(quotes);
}
