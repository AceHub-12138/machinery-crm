import { NextRequest, NextResponse } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getSessionUser, canAccessERP, canManageInventory } from "@/lib/permissions";
import { enqueueKitRechecks } from "@/lib/kit-recheck";
import { buildCheckAdjustRemark, resolveActualQuantities } from "@/lib/stock-check";

/** 盘点提交业务校验错误：返回 400 而不是 500 */
class StockCheckSubmitError extends Error {}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }
  if (!canManageInventory(user)) {
    return NextResponse.json({ error: "无权限访问 ERP" }, { status: 403 });
  }

  const { id } = await params;

  const stockCheck = await prisma.stockCheck.findUnique({
    where: { id },
    include: {
      warehouse: { select: { id: true, name: true, code: true } },
      items: {
        include: {
          material: { select: { id: true, name: true, code: true, spec: true, unit: true, standardPrice: true } },
        },
        orderBy: { sortOrder: "asc" },
      },
    },
  });

  if (!stockCheck) {
    return NextResponse.json({ error: "盘点单不存在" }, { status: 404 });
  }

  return NextResponse.json(stockCheck);
}

// PUT: 提交盘点单（DRAFT → DONE），更新库存并写入流水
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }
  if (!canManageInventory(user)) {
    return NextResponse.json({ error: "无权限提交盘点" }, { status: 403 });
  }

  const { id } = await params;
  const body = await request.json();

  const existing = await prisma.stockCheck.findUnique({
    where: { id },
    include: { items: true },
  });

  if (!existing) {
    return NextResponse.json({ error: "盘点单不存在" }, { status: 404 });
  }

  if (existing.status !== "DRAFT") {
    return NextResponse.json({ error: "只能提交草稿状态的盘点单" }, { status: 400 });
  }

  // 空提交不得完成盘点；提交值优先、已存值兜底，逐项校验非负有限数字
  const submittedItems = Array.isArray(body.items) ? body.items : [];
  const resolved = resolveActualQuantities(existing.items, submittedItems);
  if (!resolved.ok) {
    return NextResponse.json({ error: resolved.error }, { status: resolved.status });
  }
  const actualById = resolved.values;

  try {
    const stockCheck = await prisma.$transaction(
      async (tx) => {
        // 提交时复检仓库与物料状态：创建后到提交前可能已被停用/删除
        const warehouse = await tx.warehouse.findUnique({
          where: { id: existing.warehouseId },
          select: { isActive: true },
        });
        if (!warehouse) throw new StockCheckSubmitError("盘点仓库不存在，无法提交盘点");
        if (warehouse.isActive === false) throw new StockCheckSubmitError("仓库已停用，不能提交盘点");
        const materialIds = [...new Set(existing.items.map((item) => item.materialId))];
        const materials = await tx.material.findMany({
          where: { id: { in: materialIds } },
          select: { id: true, isActive: true, deletedAt: true },
        });
        if (materials.length !== materialIds.length) {
          throw new StockCheckSubmitError("盘点明细包含已删除的物料，无法提交盘点");
        }
        if (materials.some((material) => material.isActive === false || material.deletedAt)) {
          throw new StockCheckSubmitError("盘点明细包含已停用或已删除的物料，无法提交盘点");
        }

        // 按最终生效的实盘数逐项处理（提交值或已存值），避免只处理提交项导致漏调整
        for (const checkItem of existing.items) {
          {
            const actualQty = actualById.get(checkItem.id) as number;
            const submittedItem = submittedItems.find((row: any) => row.id === checkItem.id);
            const bookQty = Number(checkItem.bookQty);
            const diffQty = actualQty !== null ? actualQty - bookQty : null;

            // 计算差异金额：差异量 × 标准价或均价
            let diffAmount: number | null = null;
            if (diffQty !== null && diffQty !== 0) {
              const material = await tx.material.findUnique({
                where: { id: checkItem.materialId },
                select: { standardPrice: true },
              });
              if (material?.standardPrice) {
                diffAmount = diffQty * Number(material.standardPrice);
              }
            }

            await tx.stockCheckItem.update({
              where: { id: checkItem.id },
              data: {
                actualQty,
                diffQty,
                diffAmount,
                reason: submittedItem?.reason !== undefined ? submittedItem.reason : undefined,
              },
            });

            // 以实盘数为目标覆盖库存。旧实现用「当前库存 + 账面差异」，盘点期间一旦发生出入库，
            // 结存就会偏离实盘数；这里改为把结存直接对齐到实盘数，差额即本次调整量。
            {
              const inventory = await tx.inventory.findUnique({
                where: {
                  warehouseId_materialId: {
                    warehouseId: existing.warehouseId,
                    materialId: checkItem.materialId,
                  },
                },
              });

              const beforeQty = inventory ? Number(inventory.quantity) : 0;
              const beforeAmount = inventory ? Number(inventory.totalAmount) : 0;
              const adjustment = actualQty - beforeQty;
              // 单价优先取标准价（diffAmount/diffQty 即标准价），无差异时退回当前均价
              const standardPrice = diffQty !== null && diffQty !== 0 && diffAmount !== null ? Math.abs(diffAmount / diffQty) : 0;
              const unitCost = standardPrice || (beforeQty > 0 ? beforeAmount / beforeQty : 0);
              const newAmount = Math.max(0, beforeAmount + adjustment * unitCost);

              if (adjustment !== 0) {
                await tx.inventory.upsert({
                  where: {
                    warehouseId_materialId: {
                      warehouseId: existing.warehouseId,
                      materialId: checkItem.materialId,
                    },
                  },
                  create: {
                    warehouseId: existing.warehouseId,
                    materialId: checkItem.materialId,
                    quantity: actualQty,
                    totalAmount: Math.max(0, adjustment * unitCost),
                    avgPrice: actualQty > 0 ? Math.max(0, adjustment * unitCost) / actualQty : null,
                  },
                  update: {
                    quantity: actualQty,
                    totalAmount: newAmount,
                    avgPrice: actualQty > 0 ? newAmount / actualQty : null,
                  },
                });

                // 写入流水：变动前后必须与库存连续，quantity 为本次真实调整量
                await tx.stockMovement.create({
                  data: {
                    warehouseId: existing.warehouseId,
                    materialId: checkItem.materialId,
                    type: "CHECK_ADJUST",
                    quantity: adjustment,
                    beforeQty: beforeQty,
                    afterQty: actualQty,
                    refType: "StockCheck",
                    refId: existing.id,
                    remark: buildCheckAdjustRemark({ actualQty, bookQty, beforeQty, reason: submittedItem?.reason ?? null }),
                    createdById: user.id,
                  },
                });
              }
            }
          }
        }

        const changedMaterialIds = existing.items
          .filter((row) => Number(actualById.get(row.id)) !== Number(row.bookQty))
          .map((row) => row.materialId);
        if (changedMaterialIds.length) {
          await enqueueKitRechecks(tx, { warehouseId: existing.warehouseId, materialIds: changedMaterialIds, reason: `盘点单 ${existing.batchNo} 调整库存`, requestedById: user.id });
        }
        // 更新盘点单状态为 DONE
        const updated = await tx.stockCheck.update({
          where: { id },
          data: { status: "DONE" },
          include: {
            warehouse: { select: { id: true, name: true, code: true } },
            items: {
              include: {
                material: { select: { id: true, name: true, code: true, spec: true, unit: true, standardPrice: true } },
              },
              orderBy: { sortOrder: "asc" },
            },
          },
        });

        return updated;
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }
    );

    return NextResponse.json(stockCheck);
  } catch (e: any) {
    if (e instanceof StockCheckSubmitError) {
      return NextResponse.json({ error: e.message }, { status: 400 });
    }
    if (e?.code === "P2034" || /deadlock|serialization/i.test(String(e?.message))) {
      return NextResponse.json({ error: "操作太频繁，请重试" }, { status: 409 });
    }
    throw e;
  }
}

// DELETE: 仅删除尚未提交的盘点草稿，不回滚库存、不删除已完成盘点记录
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }
  if (!canManageInventory(user)) {
    return NextResponse.json({ error: "无权限删除盘点草稿" }, { status: 403 });
  }

  const { id } = await params;

  const existing = await prisma.stockCheck.findUnique({
    where: { id },
    select: { id: true, status: true },
  });

  if (!existing) {
    return NextResponse.json({ error: "盘点单不存在" }, { status: 404 });
  }

  if (existing.status !== "DRAFT") {
    return NextResponse.json({ error: "已完成盘点单不能删除，请重新创建盘点单或走管理员纠错流程" }, { status: 400 });
  }

  await prisma.$transaction(async (tx) => {
    await tx.stockCheckItem.deleteMany({ where: { stockCheckId: id } });
    await tx.stockCheck.delete({ where: { id } });
  });

  return NextResponse.json({ ok: true });
}
