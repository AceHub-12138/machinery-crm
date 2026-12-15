import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin, canAccessCustomer } from "@/lib/permissions";
import { buildItemsFromInputs, sumItems, writeOperationLog } from "@/lib/sales-items";
import { canonicalCurrency, normalizeCurrency } from "@/lib/currency-code";

export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "请求数据格式错误，请刷新页面后重试" }, { status: 400 });
    }

    const rawItems = Array.isArray(body.items) && body.items.length
      ? body.items
      : body.productId
        ? [{ productId: body.productId, itemType: "MAIN", quotedPrice: body.quotedPrice, quantity: 1, sortOrder: 0 }]
        : [];

    if (!body.customerId || rawItems.length === 0) {
      return NextResponse.json({ error: "客户和报价产品为必填项" }, { status: 400 });
    }
    const mainInputs = rawItems.filter((item: any) => item.itemType === "MAIN" && item.productId);
    if (mainInputs.length === 0) {
      return NextResponse.json({ error: "报价至少需要一个主产品" }, { status: 400 });
    }
    if (mainInputs.some((item: any) => item.quotedPrice === undefined || item.quotedPrice === null || item.quotedPrice === "")) {
      return NextResponse.json({ error: "每条主产品都必须填写报价金额" }, { status: 400 });
    }

    // 币种服务端白名单：拒绝小写/中文/未支持代码原样落库
    const quoteCurrency = normalizeCurrency(body.currency);
    if (!quoteCurrency) {
      return NextResponse.json({ error: "币种无效，仅支持 CNY / USD / EUR" }, { status: 400 });
    }
    // 混币种拦截：报价内所有产品币种必须与报价币种一致
    const productIds: string[] = [...new Set<string>(rawItems.map((item: any) => String(item.productId || "")).filter(Boolean))];
    const pickedProducts = await prisma.product.findMany({
      where: { id: { in: productIds } },
      select: { id: true, currency: true },
    });
    const productCurrencyById = new Map(pickedProducts.map((product) => [product.id, canonicalCurrency(product.currency)]));
    for (const item of rawItems) {
      const productCurrency = productCurrencyById.get(String(item.productId));
      if (!productCurrency) {
        return NextResponse.json({ error: "所选产品不存在或币种无效，请检查产品币种" }, { status: 400 });
      }
      if (productCurrency !== quoteCurrency) {
        return NextResponse.json(
          { error: `同一份报价只能包含同一币种的产品（报价币种 ${quoteCurrency}，产品币种 ${productCurrency}）` },
          { status: 400 }
        );
      }
    }

    const customer = await prisma.customer.findFirst({
      where: { id: body.customerId, deletedAt: null },
    });
    if (!customer) return NextResponse.json({ error: "客户不存在" }, { status: 404 });
    if (!canAccessCustomer(user, customer)) {
      return NextResponse.json({ error: "无权为该客户创建报价" }, { status: 403 });
    }

    const quote = await prisma.$transaction(async (tx) => {
      const itemData = await buildItemsFromInputs(tx, rawItems, "quotedPrice");
      const mainItem = itemData.find((item) => item.itemType === "MAIN");
      if (!mainItem) throw new Error("必须选择主产品");

      const totalAmount = sumItems(itemData);
      const created = await tx.customerQuote.create({
        data: {
          customerId: body.customerId,
          productId: mainItem.productId,
          quotedPrice: totalAmount,
          factoryPriceSnapshot: mainItem.factoryPriceSnapshot,
          currency: quoteCurrency,
          remark: body.remark || null,
          createdById: user.id,
          items: {
            create: itemData.map((item) => ({
              productId: item.productId,
              itemType: item.itemType,
              productNameSnapshot: item.productNameSnapshot,
              productModelSnapshot: item.productModelSnapshot,
              factoryPriceSnapshot: item.factoryPriceSnapshot,
              quotedPrice: item.quotedPrice,
              quantity: item.quantity,
              sortOrder: item.sortOrder,
            })),
          },
        },
        include: {
          product: { select: { model: true, category: true, factoryPrice: true } },
          items: { orderBy: { sortOrder: "asc" } },
          createdBy: { select: { name: true } },
        },
      });

      // 只有处于早期阶段的客户才推进到「已报价」；已成交/已流失/暂停跟进/谈判中不能被报价打回
      const currentCustomer = await tx.customer.findUnique({
        where: { id: body.customerId },
        select: { status: true },
      });
      if (currentCustomer && ["NEW_LEAD", "CONTACTED"].includes(currentCustomer.status)) {
        await tx.customer.update({
          where: { id: body.customerId },
          data: { status: "QUOTED" },
        });
      }

      await writeOperationLog(tx, {
        userId: user.id,
        action: "CREATE_CUSTOMER_QUOTE",
        entityType: "CustomerQuote",
        entityId: created.id,
        afterData: created,
      });

      return created;
    });

    return NextResponse.json(quote, { status: 201 });
  } catch (error: any) {
    console.error("[customer-quotes.POST]", error);
    return NextResponse.json({ error: error.message || "创建报价失败" }, { status: 400 });
  }
}
