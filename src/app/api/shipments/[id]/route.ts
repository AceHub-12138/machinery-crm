import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser, isSuperAdmin, canAccessCustomer } from "@/lib/permissions";
import { writeOperationLog } from "@/lib/sales-items";
import { exceedsContractQuantity, totalContractQuantity } from "@/lib/shipment-quantity";
import { isOwnedUploadUrl } from "@/lib/upload-url";
import { Prisma } from "@prisma/client";

const SHIPMENT_STATUS = ["NOT_SHIPPED", "PARTIAL_SHIPPED", "SHIPPED"];

/** 超发时抛出，外层映射为 400 而不是 500 */
class ShipmentQuantityError extends Error {}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

    let body: any;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "请求数据格式错误，请刷新页面后重试" }, { status: 400 });
    }

    if (body.contractId !== undefined) {
      return NextResponse.json({ error: "发货记录不允许修改关联合同" }, { status: 400 });
    }

    const { id } = await params;
    const shipment = await prisma.shipment.findUnique({
      where: { id },
      include: {
        contract: {
          include: {
            customer: { select: { businessLine: true, province: true, city: true } },
            items: { select: { quantity: true } },
          },
        },
      },
    });
    if (!shipment) return NextResponse.json({ error: "发货记录不存在" }, { status: 404 });
    if (!canAccessCustomer(user, shipment.contract.customer)) {
      return NextResponse.json({ error: "无权限编辑该发货记录" }, { status: 403 });
    }

    // 已发货记录是合同锁定（isContractLocked）的依据，普通销售改动数量/日期/地址/状态
    // 等于变相改写已发货事实，必须由超级管理员操作。
    const shipped = shipment.shipmentStatus === "SHIPPED" || shipment.shipmentStatus === "PARTIAL_SHIPPED";
    const lockedFields = ["shipmentStatus", "shipmentDate", "quantity", "receivingAddress", "driverPhone", "equipmentName"];
    if (shipped && !isSuperAdmin(user) && lockedFields.some((field) => body[field] !== undefined)) {
      return NextResponse.json({ error: "该发货记录已发货，修改数量、日期、地址或状态需联系超级管理员" }, { status: 423 });
    }

    const updateData: any = {};
    if (body.shipmentStatus !== undefined) {
      if (!SHIPMENT_STATUS.includes(body.shipmentStatus)) {
        return NextResponse.json({ error: "发货状态无效" }, { status: 400 });
      }
      if (!isSuperAdmin(user) && shipment.shipmentStatus !== "NOT_SHIPPED" && body.shipmentStatus === "NOT_SHIPPED") {
        return NextResponse.json({ error: "普通销售不能将部分发货或已发货记录回退为未发货" }, { status: 403 });
      }
      updateData.shipmentStatus = body.shipmentStatus;
    }

    if (body.shipmentDate !== undefined) {
      const shipmentDate = new Date(body.shipmentDate);
      if (Number.isNaN(shipmentDate.getTime())) {
        return NextResponse.json({ error: "发货日期格式错误" }, { status: 400 });
      }
      updateData.shipmentDate = shipmentDate;
    }
    for (const field of ["receivingAddress", "driverPhone", "equipmentName"] as const) {
      if (body[field] !== undefined) {
        const value = String(body[field]).trim();
        if (!value) return NextResponse.json({ error: "收货地址、司机电话和发货设备不能为空" }, { status: 400 });
        updateData[field] = value;
      }
    }
    if (body.quantity !== undefined) {
      const quantity = parseInt(String(body.quantity), 10);
      if (!Number.isFinite(quantity) || quantity <= 0) {
        return NextResponse.json({ error: "发货数量必须大于 0" }, { status: 400 });
      }
      updateData.quantity = quantity;
    }
    if (!isSuperAdmin(user)) {
      const current = { deliveryNoteUrl: shipment.deliveryNoteUrl, shipmentPhotoUrl: shipment.shipmentPhotoUrl } as Record<string, string | null>;
      for (const field of ["deliveryNoteUrl", "shipmentPhotoUrl"] as const) {
        const value = body[field];
        if (value && value !== current[field] && !isOwnedUploadUrl(value, `/uploads/shipments/crm/${user.id}/`)) {
          return NextResponse.json({ error: "发货附件地址无效，请重新上传附件" }, { status: 400 });
        }
      }
    }
    if (body.deliveryNoteUrl !== undefined) updateData.deliveryNoteUrl = body.deliveryNoteUrl || null;
    if (body.shipmentPhotoUrl !== undefined) updateData.shipmentPhotoUrl = body.shipmentPhotoUrl || null;
    if (body.remark !== undefined) updateData.remark = body.remark || null;

    if (Object.keys(updateData).length === 0) {
      return NextResponse.json({ error: "没有可保存的修改内容" }, { status: 400 });
    }

    const updated = await prisma.$transaction(async (tx) => {
      // 累计超发校验必须在事务内做：两条未发货记录并发改成已发货时，
      // 只有串行化 + 事务内求和才能拦住「合同 1 台、累计 2 台」的绕过路径。
      const nextQuantity = Number(updateData.quantity ?? shipment.quantity);
      // 只要改了数量或状态就要校验：未发货记录改成 5 台同样会超发，不能等状态变已发货才拦
      if (updateData.quantity !== undefined || updateData.shipmentStatus !== undefined) {
        const shippedAgg = await tx.shipment.aggregate({
          where: {
            contractId: shipment.contractId,
            id: { not: id },
            shipmentStatus: { in: ["SHIPPED", "PARTIAL_SHIPPED"] },
          },
          _sum: { quantity: true },
        });
        const otherShipped = Number(shippedAgg._sum.quantity || 0);
        const contractTotal = totalContractQuantity(shipment.contract.items);
        if (exceedsContractQuantity({ contractTotal, otherShipped, currentQuantity: nextQuantity })) {
          throw new ShipmentQuantityError(
            `累计发货数量 ${otherShipped + nextQuantity} 超过合同数量 ${contractTotal}，请核对后重试`
          );
        }
      }
      const after = await tx.shipment.update({
        where: { id },
        data: updateData,
      });
      await writeOperationLog(tx, {
        userId: user.id,
        action: "UPDATE_SHIPMENT",
        entityType: "Shipment",
        entityId: id,
        beforeData: shipment,
        afterData: after,
      });
      return after;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });

    return NextResponse.json(updated);
  } catch (error: any) {
    if (error instanceof ShipmentQuantityError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("[shipments.id.PUT]", error);
    return NextResponse.json({ error: error.message || "修改发货记录失败" }, { status: 400 });
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });

    const { id } = await params;
    const shipment = await prisma.shipment.findUnique({
      where: { id },
      include: {
        contract: {
          include: { customer: { select: { businessLine: true, province: true, city: true } } },
        },
      },
    });
    if (!shipment) return NextResponse.json({ error: "发货记录不存在" }, { status: 404 });
    // 权限与“修改”一致：超级管理员，或与该合同同区域的人
    if (!canAccessCustomer(user, shipment.contract.customer)) {
      return NextResponse.json({ error: "无权限删除该发货记录" }, { status: 403 });
    }
    // 已发货记录承载合同锁定，物理删除会让合同立即解锁、解锁审批形同虚设。
    // 普通销售禁止删除，需超级管理员操作；操作日志仍完整保留删除前快照。
    if ((shipment.shipmentStatus === "SHIPPED" || shipment.shipmentStatus === "PARTIAL_SHIPPED") && !isSuperAdmin(user)) {
      return NextResponse.json({ error: "已发货记录不允许普通销售删除，请联系超级管理员" }, { status: 423 });
    }

    await prisma.$transaction(async (tx) => {
      // 删除前先把整条记录快照写入操作日志，便于追溯/还原
      await writeOperationLog(tx, {
        userId: user.id,
        action: "DELETE_SHIPMENT",
        entityType: "Shipment",
        entityId: id,
        beforeData: shipment,
      });
      await tx.shipment.delete({ where: { id } });
    });

    return NextResponse.json({ success: true });
  } catch (error: any) {
    console.error("[shipments.id.DELETE]", error);
    return NextResponse.json({ error: error.message || "删除发货记录失败" }, { status: 400 });
  }
}
