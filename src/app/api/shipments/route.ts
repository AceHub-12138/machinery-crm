import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin, canSeeAllData, customerIsolationWhere, canAccessCustomer } from "@/lib/permissions";
import { writeOperationLog } from "@/lib/sales-items";
import { exceedsContractQuantity, totalContractQuantity } from "@/lib/shipment-quantity";
import { contractStatusWhere, localStartOfDay, parseLocalDate } from "@/modules/crm/dashboard/kpi-linkage";
import { paginationMeta, parsePagination } from "@/lib/pagination";
import { isOwnedUploadUrl } from "@/lib/upload-url";

const SHIPMENT_STATUS = ["NOT_SHIPPED", "PARTIAL_SHIPPED", "SHIPPED"];
const SHIPMENT_FILTER_STATUS = [...SHIPMENT_STATUS, "OVERDUE"];

/** 并发超发错误：映射为 400 而不是 500 */
class ShipmentOverflowError extends Error {}

function startOfDay(value: string) {
  return parseLocalDate(value)!;
}

function endExclusive(value: string) {
  const date = startOfDay(value);
  date.setDate(date.getDate() + 1);
  return date;
}

function validDate(value: string) {
  return Boolean(parseLocalDate(value));
}

export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

    const { searchParams } = new URL(request.url);
    const paging = parsePagination(searchParams);
    if (!paging.ok) return NextResponse.json({ error: paging.error }, { status: 400 });
    const search = searchParams.get("search")?.trim() || "";
    const status = searchParams.get("status") || "";
    const contractId = searchParams.get("contractId") || "";
    const customerId = searchParams.get("customerId") || "";
    const region = searchParams.get("region") || "";
    const salesUserId = searchParams.get("salesUserId") || "";
    const kpiSalesUserId = searchParams.get("kpiSalesUserId") || "";
    const contractStatus = searchParams.get("contractStatus") || "";
    const createdById = searchParams.get("createdById") || "";
    const dateStart = searchParams.get("dateStart") || "";
    const dateEnd = searchParams.get("dateEnd") || "";

    if (status && !SHIPMENT_FILTER_STATUS.includes(status)) {
      return NextResponse.json({ error: "发货状态筛选值无效" }, { status: 400 });
    }
    if ((dateStart && !validDate(dateStart)) || (dateEnd && !validDate(dateEnd))) {
      return NextResponse.json({ error: "发货日期筛选格式错误" }, { status: 400 });
    }

    const customerConds: any[] = [];
    if (!canSeeAllData(user)) customerConds.push(customerIsolationWhere(user));
    else if (region) customerConds.push({ region });
    if (customerId) customerConds.push({ id: customerId });
    const province = searchParams.get("province") || "";
    const businessLine = searchParams.get("businessLine") || "";
    if (province) customerConds.push({ province });
    if (businessLine && canSeeAllData(user)) customerConds.push({ businessLine });
    if (kpiSalesUserId) {
      if (canSeeAllData(user) || kpiSalesUserId === user.id) customerConds.push({ assignedUserId: kpiSalesUserId });
      else customerConds.push({ id: "__NO_ACCESS__" });
    }
    const customerWhere: any = customerConds.length ? { AND: customerConds } : {};
    if (dateStart || dateEnd || status === "OVERDUE") customerWhere.deletedAt = null;

    const contractWhere: any = { deletedAt: null };
    if (Object.keys(customerWhere).length) contractWhere.customer = customerWhere;
    if (kpiSalesUserId && (canSeeAllData(user) || kpiSalesUserId === user.id)) contractWhere.salesUserId = kpiSalesUserId;
    else if (!kpiSalesUserId && salesUserId) contractWhere.salesUserId = salesUserId;
    Object.assign(contractWhere, contractStatusWhere(contractStatus));

    const where: any = { contract: contractWhere };
    if (contractId) where.contractId = contractId;
    if (status && status !== "OVERDUE") where.shipmentStatus = status;
    if (createdById) where.createdById = createdById;
    if (dateStart || dateEnd) {
      where.shipmentDate = {};
      if (dateStart) where.shipmentDate.gte = startOfDay(dateStart);
      if (dateEnd) where.shipmentDate.lt = endExclusive(dateEnd);
    }
    if (status === "OVERDUE") {
      where.shipmentDate = { lt: localStartOfDay(new Date()) };
      where.shipmentStatus = { not: "SHIPPED" };
    }

    if (search) {
      where.OR = [
        { equipmentName: { contains: search } },
        { driverPhone: { contains: search } },
        { receivingAddress: { contains: search } },
        { contract: { contractNo: { contains: search } } },
        { contract: { customer: { companyName: { contains: search } } } },
        { contract: { customer: { contactName: { contains: search } } } },
      ];
    }

    const include = {
      contract: {
        select: {
          id: true,
          contractNo: true,
          equipmentName: true,
          equipmentModel: true,
          salesUserId: true,
          salesUser: { select: { id: true, name: true } },
          items: { orderBy: { sortOrder: "asc" as const } },
          customer: {
            select: {
              id: true,
              companyName: true,
              contactName: true,
              region: true,
              deletedAt: true,
            },
          },
        },
      },
      createdBy: { select: { id: true, name: true } },
    };
    if (paging.enabled) {
      const [shipments, total] = await Promise.all([
        prisma.shipment.findMany({ where, include, orderBy: [{ shipmentDate: "desc" }, { createdAt: "desc" }, { id: "desc" }], skip: paging.skip, take: paging.pageSize }),
        prisma.shipment.count({ where }),
      ]);
      return NextResponse.json({ items: shipments, pagination: paginationMeta(paging.page, paging.pageSize, total) });
    }
    const shipments = await prisma.shipment.findMany({ where, include, orderBy: [{ shipmentDate: "desc" }, { createdAt: "desc" }, { id: "desc" }] });
    return NextResponse.json(shipments);
  } catch (error) {
    console.error("[shipments.GET]", error);
    return NextResponse.json({ error: "发货记录加载失败" }, { status: 500 });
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

    if (!body.contractId || !body.shipmentDate || !body.receivingAddress || !body.driverPhone || !body.equipmentName || !body.quantity) {
      return NextResponse.json({ error: "合同、发货日期、收货地址、司机电话、发货设备和数量为必填" }, { status: 400 });
    }
    if (!validDate(body.shipmentDate)) {
      return NextResponse.json({ error: "发货日期格式错误" }, { status: 400 });
    }
    if (body.shipmentStatus && !SHIPMENT_STATUS.includes(body.shipmentStatus)) {
      return NextResponse.json({ error: "发货状态无效" }, { status: 400 });
    }

    const contract = await prisma.contract.findFirst({
      where: { id: body.contractId, deletedAt: null },
      include: {
        customer: { select: { businessLine: true, province: true, city: true } },
        items: { select: { quantity: true } },
      },
    });
    if (!contract) return NextResponse.json({ error: "合同不存在" }, { status: 404 });
    if (!canAccessCustomer(user, contract.customer)) {
      return NextResponse.json({ error: "无权限为该合同创建发货记录" }, { status: 403 });
    }

    const quantity = parseInt(String(body.quantity), 10);
    if (!Number.isFinite(quantity) || quantity <= 0) {
      return NextResponse.json({ error: "发货数量必须大于 0" }, { status: 400 });
    }

    // 只有「已签订」合同可以发货；草稿、已取消、已归档合同不允许产生发货记录。
    if (contract.contractStatus !== "SIGNED") {
      return NextResponse.json({ error: "只有已签订的合同可以登记发货" }, { status: 400 });
    }

    // 累计发货数量不得超过合同明细数量合计（与 PUT 共用同一套判断口径）
    // 发货附件必须来自本人上传目录，避免挂他人附件 URL 越权读取
    if (!isSuperAdmin(user)) {
      for (const field of ["deliveryNoteUrl", "shipmentPhotoUrl"] as const) {
        const value = body[field];
        if (value && !isOwnedUploadUrl(value, `/uploads/shipments/crm/${user.id}/`)) {
          return NextResponse.json({ error: "发货附件地址无效，请重新上传附件" }, { status: 400 });
        }
      }
    }

    const contractTotal = totalContractQuantity(contract.items);
    if (!String(body.receivingAddress).trim() || !String(body.driverPhone).trim() || !String(body.equipmentName).trim()) {
      return NextResponse.json({ error: "收货地址、司机电话和发货设备不能为空" }, { status: 400 });
    }

    // 累计超发校验必须与写入同处串行化事务：并发两笔未发货记录同时创建会各自读到旧合计而超发
    const shipment = await prisma.$transaction(async (tx) => {
      const shippedAgg = await tx.shipment.aggregate({
        where: { contractId: body.contractId, shipmentStatus: { in: ["SHIPPED", "PARTIAL_SHIPPED"] } },
        _sum: { quantity: true },
      });
      const alreadyShipped = Number(shippedAgg._sum.quantity || 0);
      if (exceedsContractQuantity({ contractTotal, otherShipped: alreadyShipped, currentQuantity: quantity })) {
        throw new ShipmentOverflowError(
          `累计发货数量 ${alreadyShipped + quantity} 超过合同数量 ${contractTotal}，请核对后重填`
        );
      }
      const created = await tx.shipment.create({
        data: {
          contractId: body.contractId,
          shipmentDate: new Date(body.shipmentDate),
          receivingAddress: String(body.receivingAddress).trim(),
          driverPhone: String(body.driverPhone).trim(),
          equipmentName: String(body.equipmentName).trim(),
          quantity,
          shipmentStatus: body.shipmentStatus || "NOT_SHIPPED",
          deliveryNoteUrl: body.deliveryNoteUrl || null,
          shipmentPhotoUrl: body.shipmentPhotoUrl || null,
          remark: body.remark || null,
          createdById: user.id,
        },
      });
      await writeOperationLog(tx, {
        userId: user.id,
        action: "CREATE_SHIPMENT",
        entityType: "Shipment",
        entityId: created.id,
        afterData: created,
      });
      return created;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return NextResponse.json(shipment, { status: 201 });
  } catch (error: any) {
    if (error instanceof ShipmentOverflowError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    if (error?.code === "P2034" || /deadlock|serialization/i.test(String(error?.message))) {
      return NextResponse.json({ error: "并发提交冲突，请刷新后重试" }, { status: 409 });
    }
    console.error("[shipments.POST]", error);
    return NextResponse.json({ error: error.message || "创建发货记录失败" }, { status: 400 });
  }
}
