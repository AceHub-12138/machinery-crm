import { NextRequest, NextResponse } from "next/server";
import { getSessionUser, canAccessERP } from "@/lib/permissions";
import { listStockMovements, parseStockMovementQuery } from "@/modules/erp/inventory/stock-movements";

/**
 * 库存流水查询：路由只做登录/权限校验与参数解析，查询与汇总逻辑在 service 层。
 * 权限后端强制校验（登录 + canAccessERP），不依赖前端隐藏。
 */
export async function GET(request: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }
  if (!canAccessERP(user)) {
    return NextResponse.json({ error: "无权限访问 ERP" }, { status: 403 });
  }

  const parsed = parseStockMovementQuery(new URL(request.url).searchParams);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    return NextResponse.json(await listStockMovements(parsed.query));
  } catch (error) {
    console.error("[erp.stock-movements.GET]", error);
    return NextResponse.json({ error: "库存流水加载失败" }, { status: 500 });
  }
}
