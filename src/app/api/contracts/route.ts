import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin, canAccessCustomer, canSeeAllData, customerIsolationWhere } from "@/lib/permissions";
import { resolveContractAssignee } from "@/lib/contract-assignee";
import { buildItemsFromInputs, sumItems, writeOperationLog } from "@/lib/sales-items";
import { contractStatusWhere, localStartOfDay, overdueShipmentWhere, parseLocalDate } from "@/modules/crm/dashboard/kpi-linkage";
import { canonicalCurrency, normalizeCurrency } from "@/lib/currency-code";
import { isOwnedUploadUrl } from "@/lib/upload-url";
import { paginationMeta, parsePagination } from "@/lib/pagination";
import { activeFilterKeys, logCrmExport, type CrmExportFormat } from "@/modules/crm/export-audit";

function endExclusive(value: string) {
  const date = parseLocalDate(value)!;
  date.setDate(date.getDate() + 1);
  return date;
}

function startInclusive(value: string) {
  return parseLocalDate(value)!;
}

function applyDateRange(where: any, field: string, start?: string, end?: string) {
  if (!start && !end) return;
  where[field] = {};
  if (start) where[field].gte = startInclusive(start);
  if (end) where[field].lt = endExclusive(end);
}

export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const paging = parsePagination(searchParams);
    if (!paging.ok) return NextResponse.json({ error: paging.error }, { status: 400 });
    const exportFormat = searchParams.get("exportFormat");
    if (exportFormat && exportFormat !== "excel" && exportFormat !== "pdf") {
      return NextResponse.json({ error: "导出格式无效" }, { status: 400 });
    }
    if (exportFormat && !isSuperAdmin(user)) {
      return NextResponse.json({ error: "仅超级管理员可以导出合同数据" }, { status: 403 });
    }
    const search = searchParams.get("search") || "";
    const tab = searchParams.get("tab") || "all";
    const paymentStatus = searchParams.get("paymentStatus") || "";
    const salesUserId = searchParams.get("salesUserId") || "";
    const kpiSalesUserId = searchParams.get("kpiSalesUserId") || "";
    const region = searchParams.get("region") || "";
    const contractStatus = searchParams.get("contractStatus") || "";
    const createdStart = searchParams.get("createdStart") || "";
    const createdEnd = searchParams.get("createdEnd") || "";
    const signedStart = searchParams.get("signedStart") || "";
    const signedEnd = searchParams.get("signedEnd") || "";
    const overdueShipment = searchParams.get("overdueShipment") || "";
    if ([createdStart, createdEnd, signedStart, signedEnd].some((value) => value && !parseLocalDate(value))) {
      return NextResponse.json({ error: "合同日期筛选格式错误" }, { status: 400 });
    }

    const where: any = { deletedAt: null };
    where.customer = {};

    if (!canSeeAllData(user)) {
      Object.assign(where.customer, customerIsolationWhere(user));
    } else if (region) {
      where.customer.region = region;
    }
    const province = searchParams.get("province") || "";
    const businessLine = searchParams.get("businessLine") || "";
    if (province) where.customer.province = province;
    if (businessLine && canSeeAllData(user)) where.customer.businessLine = businessLine;
    if (kpiSalesUserId) {
      if (canSeeAllData(user) || kpiSalesUserId === user.id) where.customer.assignedUserId = kpiSalesUserId;
      else where.customer.id = "__NO_ACCESS__";
    }
    if (Object.keys(where.customer).length === 0) {
      delete where.customer;
    }

    if (tab === "unpaid") where.paymentStatus = "UNPAID";
    else if (tab === "partial") where.paymentStatus = "PARTIAL_PAID";
    else if (tab === "paid") where.paymentStatus = "PAID";
    else if (tab === "won") where.contractStatus = "SIGNED";

    if (paymentStatus) where.paymentStatus = paymentStatus;
    if (kpiSalesUserId && (canSeeAllData(user) || kpiSalesUserId === user.id)) {
      where.salesUserId = kpiSalesUserId;
    } else if (!kpiSalesUserId && salesUserId) {
      where.salesUserId = salesUserId;
      where.salesUser = { isActive: true };
    }

    Object.assign(where, contractStatusWhere(contractStatus));
    applyDateRange(where, "createdAt", createdStart, createdEnd);
    applyDateRange(where, "signedDate", signedStart, signedEnd);
    if (createdStart || createdEnd || overdueShipment === "1") {
      where.customer = { ...(where.customer || {}), deletedAt: null };
    }
    if (overdueShipment === "1") {
      Object.assign(where, overdueShipmentWhere(localStartOfDay(new Date())));
    }

    if (search) {
      where.OR = [
        { contractNo: { contains: search } },
        { customer: { companyName: { contains: search } } },
        { customer: { contactName: { contains: search } } },
        { equipmentModel: { contains: search } },
        { equipmentName: { contains: search } },
        { items: { some: { productNameSnapshot: { contains: search } } } },
        { items: { some: { productModelSnapshot: { contains: search } } } },
      ];
    }

    const include = {
      customer: { select: { id: true, companyName: true, contactName: true, region: true, businessLine: true, province: true, city: true, deletedAt: true } },
      salesUser: { select: { id: true, name: true, isActive: true } },
      payments: { orderBy: { paymentDate: "desc" as const }, take: 1 },
      shipments: { select: { id: true, shipmentStatus: true, shipmentDate: true } },
      items: { orderBy: { sortOrder: "asc" as const } },
      sourceQuote: { select: { id: true } },
    };
    if (paging.enabled && !exportFormat) {
      const [contracts, total] = await Promise.all([
        prisma.contract.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }], skip: paging.skip, take: paging.pageSize }),
        prisma.contract.count({ where }),
      ]);
      return NextResponse.json({ items: contracts, pagination: paginationMeta(paging.page, paging.pageSize, total) });
    }
    const contracts = await prisma.contract.findMany({ where, include, orderBy: [{ createdAt: "desc" }, { id: "desc" }] });

    if (exportFormat) {
      await logCrmExport({
        userId: user.id,
        entity: "Contract",
        format: exportFormat as CrmExportFormat,
        rowCount: contracts.length,
        filterKeys: activeFilterKeys(searchParams, ["search", "tab", "paymentStatus", "salesUserId", "kpiSalesUserId", "region", "province", "businessLine", "contractStatus", "createdStart", "createdEnd", "signedStart", "signedEnd", "overdueShipment"]),
      });
    }
    return NextResponse.json(contracts);
  } catch (error) {
    console.error("[contracts.GET]", error);
    return NextResponse.json({ error: "合同列表加载失败" }, { status: 500 });
  }
}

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
    if (!body.contractNo || !body.customerId) {
      return NextResponse.json({ error: "合同编号和客户为必填项" }, { status: 400 });
    }

    const customer = await prisma.customer.findFirst({
      where: { id: body.customerId, deletedAt: null },
    });
    if (!customer) return NextResponse.json({ error: "客户不存在" }, { status: 404 });
    if (!canAccessCustomer(user, customer)) {
      return NextResponse.json({ error: "无权为该客户创建合同" }, { status: 403 });
    }

    const assignee = await resolveContractAssignee(user, body.salesUserId);
    if (!assignee.ok) return NextResponse.json({ error: assignee.message }, { status: assignee.status });

    // 附件地址必须来自本人上传目录，避免把他人的附件 URL 挂到自己合同上（越权读取）
    if (body.attachmentUrl && !isSuperAdmin(user) && !isOwnedUploadUrl(body.attachmentUrl, `/uploads/contracts/crm/${user.id}/`)) {
      return NextResponse.json({ error: "合同附件地址无效，请重新上传附件" }, { status: 400 });
    }

    // 币种：显式传入必须在白名单内；未传时沿用来源报价币种，避免 USD 报价转成人民币合同
    const hasRequestedCurrency = body.currency !== undefined && body.currency !== null && String(body.currency).trim() !== "";
    const requestedCurrency = hasRequestedCurrency ? normalizeCurrency(body.currency) : null;
    if (hasRequestedCurrency && !requestedCurrency) {
      return NextResponse.json({ error: "币种无效，仅支持 CNY / USD / EUR" }, { status: 400 });
    }

    let sourceQuoteItems: any[] | null = null;
    let sourceQuoteCurrency: string | null = null;
    if (body.sourceQuoteId) {
      const sourceQuote = await prisma.customerQuote.findFirst({
        where: { id: body.sourceQuoteId },
        select: {
          id: true,
          customerId: true,
          currency: true,
          items: { orderBy: { sortOrder: "asc" } },
        },
      });
      if (!sourceQuote) return NextResponse.json({ error: "来源报价不存在" }, { status: 404 });
      if (sourceQuote.customerId !== body.customerId) {
        return NextResponse.json({ error: "来源报价与合同客户不一致" }, { status: 400 });
      }
      const quoteCurrency = canonicalCurrency(sourceQuote.currency);
      if (!quoteCurrency) {
        return NextResponse.json({ error: "来源报价币种无效，请先修正报价币种后再转合同" }, { status: 400 });
      }
      // 转合同必须锁定报价币种：显式传其它币种直接拒绝，避免 USD 报价被改成 CNY 合同
      if (requestedCurrency && requestedCurrency !== quoteCurrency) {
        return NextResponse.json(
          { error: `转合同币种必须与来源报价币种一致（${quoteCurrency}），不能覆盖报价币种` },
          { status: 400 }
        );
      }
      sourceQuoteCurrency = quoteCurrency;
      sourceQuoteItems = sourceQuote.items.map((item) => ({
        productId: item.productId,
        itemType: item.itemType,
        contractPrice: item.quotedPrice,
        quantity: item.quantity,
        sortOrder: item.sortOrder,
      }));
      // sourceQuoteId 是唯一键：软删除的合同仍占用该报价，必须按「含已删除」查，
      // 否则再次转合同会撞唯一键返回 500，且提示文案会误导为并发冲突。
      const existing = await prisma.contract.findFirst({
        where: { sourceQuoteId: body.sourceQuoteId },
        select: { id: true, deletedAt: true },
      });
      if (existing) {
        return NextResponse.json(
          existing.deletedAt
            ? { error: "该报价关联的合同已被删除，请联系管理员处理或改用其他报价", contractId: existing.id }
            : { error: "该报价已生成合同，不能重复创建", contractId: existing.id },
          { status: 409 }
        );
      }
    }

    const rawItems = sourceQuoteItems?.length
      ? sourceQuoteItems
      : Array.isArray(body.items) && body.items.length
        ? body.items
        : body.productId
          ? [{ productId: body.productId, itemType: "MAIN", contractPrice: body.amount, quantity: 1, sortOrder: 0 }]
          : [];

    if (rawItems.length === 0) {
      return NextResponse.json({ error: "合同至少需要一个主产品明细" }, { status: 400 });
    }

    const contractCurrency = sourceQuoteCurrency || requestedCurrency || "CNY";
    // 产品币种必须与合同币种一致（手工建合同时同样拦截混币种）
    const contractProductIds: string[] = [...new Set<string>(rawItems.map((item: any) => String(item.productId || "")).filter(Boolean))];
    const contractProducts = await prisma.product.findMany({
      where: { id: { in: contractProductIds } },
      select: { id: true, currency: true },
    });
    const contractProductCurrency = new Map(contractProducts.map((product) => [product.id, canonicalCurrency(product.currency)]));
    for (const item of rawItems) {
      const productCurrency = contractProductCurrency.get(String(item.productId));
      if (!productCurrency) {
        return NextResponse.json({ error: "合同明细包含不存在或币种无效的产品，请检查产品币种" }, { status: 400 });
      }
      if (productCurrency !== contractCurrency) {
        return NextResponse.json(
          { error: `合同明细产品币种（${productCurrency}）与合同币种（${contractCurrency}）不一致` },
          { status: 400 }
        );
      }
    }

    // 新建合同只允许「草稿 / 已签订」，禁止直接落成已完成、已取消、已归档等终态，
    // 否则会绕过发货与回款流程直接产生“已完成”合同。
    const initialContractStatus = body.contractStatus || "SIGNED";
    if (initialContractStatus !== "DRAFT" && initialContractStatus !== "SIGNED") {
      return NextResponse.json({ error: "新建合同的初始状态只能是草稿或已签订" }, { status: 400 });
    }

    const contract = await prisma.$transaction(async (tx) => {
      const itemData = await buildItemsFromInputs(tx, rawItems, "contractPrice");
      const mainItem = itemData.find((item) => item.itemType === "MAIN");
      if (!mainItem) throw new Error("必须选择主产品");

      const itemTotal = sumItems(itemData);
      const amount = itemTotal;

      const created = await tx.contract.create({
        data: {
          contractNo: body.contractNo,
          signedDate: new Date(body.signedDate || new Date()),
          estimatedShipmentDate: body.estimatedShipmentDate ? new Date(body.estimatedShipmentDate) : null,
          customerId: body.customerId,
          salesUserId: assignee.userId || user.id,
          productId: mainItem.productId,
          sourceQuoteId: body.sourceQuoteId || null,
          equipmentName: mainItem.productNameSnapshot,
          equipmentModel: mainItem.productModelSnapshot,
          amount,
          paidAmount: 0,
          unpaidAmount: amount,
          currency: contractCurrency,
          attachmentUrl: body.attachmentUrl || null,
          remark: body.remark || null,
          paymentStatus: "UNPAID",
          contractStatus: initialContractStatus,
          createdById: user.id,
          items: {
            create: itemData.map((item) => ({
              productId: item.productId,
              itemType: item.itemType,
              productNameSnapshot: item.productNameSnapshot,
              productModelSnapshot: item.productModelSnapshot,
              factoryPriceSnapshot: item.factoryPriceSnapshot,
              contractPrice: item.contractPrice,
              quantity: item.quantity,
              estimatedShipmentDate: item.estimatedShipmentDate,
              sortOrder: item.sortOrder,
            })),
          },
        },
        include: { items: { orderBy: { sortOrder: "asc" } } },
      });

      if (created.contractStatus === "SIGNED") {
        await tx.customer.update({
          where: { id: body.customerId },
          data: { status: "WON" },
        });
      }

      await writeOperationLog(tx, {
        userId: user.id,
        action: body.sourceQuoteId ? "QUOTE_TO_CONTRACT" : "CREATE_CONTRACT",
        entityType: "Contract",
        entityId: created.id,
        afterData: created,
      });

      return created;
    });

    return NextResponse.json(contract, { status: 201 });
  } catch (error: any) {
    console.error("[contracts.POST]", error);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      return NextResponse.json({ error: "合同编号重复，请更换合同编号" }, { status: 409 });
    }
    return NextResponse.json({ error: error.message || "创建合同失败" }, { status: 400 });
  }
}
