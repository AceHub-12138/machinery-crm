import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getSessionUser, canManageProducts } from "@/lib/permissions";

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }

  const { id } = await params;

  const product = await prisma.product.findUnique({
    where: { id },
    include: { translations: true },
  });

  if (!product) {
    return NextResponse.json({ error: "产品不存在" }, { status: 404 });
  }

  return NextResponse.json(product);
}

export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }

  if (!canManageProducts(user)) {
    return NextResponse.json({ error: "无权限编辑产品" }, { status: 403 });
  }

  const { id } = await params;
  const body = await request.json();
  if (body.productType !== undefined && !["MAIN", "OPTIONAL"].includes(body.productType)) {
    return NextResponse.json({ error: "产品类型无效" }, { status: 400 });
  }
  if (body.currency !== undefined && !/^[A-Z]{3}$/.test(String(body.currency).trim().toUpperCase())) {
    return NextResponse.json({ error: "币种无效，请使用 3 位币种代码" }, { status: 400 });
  }

  const updated = await prisma.$transaction(async (tx) => {
    await tx.product.update({
      where: { id },
      data: {
        model: body.model,
        category: body.category,
        productType: body.productType || undefined,
        imageUrl: body.imageUrl || null,
        videoUrl: body.videoUrl || null,
        factoryPrice: body.factoryPrice !== undefined ? (body.factoryPrice ? parseFloat(body.factoryPrice) : null) : undefined,
        currency: body.currency || undefined,
        remark: body.remark !== undefined ? (body.remark || null) : undefined,
        // 未传 isActive 时保持原状态：原实现缺省视为 true，编辑一次就把停用产品重新启用
        isActive: body.isActive === undefined ? undefined : body.isActive !== false,
      },
    });

    // 更新翻译（先删后建策略）
    if (body.translations) {
      await tx.productTranslation.deleteMany({ where: { productId: id } });
      await tx.productTranslation.createMany({
        data: body.translations.map((t: any) => ({
          productId: id,
          language: t.language,
          name: t.name,
          description: t.description || null,
          specs: t.specs || null,
          pdfUrl: t.pdfUrl || null,
        })),
      });
    }

    return tx.product.findUnique({
      where: { id },
      include: { translations: true },
    });
  });

  return NextResponse.json(updated);
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }

  if (!canManageProducts(user)) {
    return NextResponse.json({ error: "无权限删除产品" }, { status: 403 });
  }

  const { id } = await params;

  await prisma.product.delete({ where: { id } });

  return NextResponse.json({ success: true });
}
