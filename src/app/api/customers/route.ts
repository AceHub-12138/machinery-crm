import { NextRequest, NextResponse } from "next/server";
import { createCustomer, isDuplicateCustomerError, listCustomers } from "@/modules/crm/customers/service";
import { isDomainError } from "@/modules/shared/domain-error";
import { getSessionUser, isSuperAdmin } from "@/lib/permissions";
import { activeFilterKeys, logCrmExport, type CrmExportFormat } from "@/modules/crm/export-audit";

/** 兼容 CRM 客户入口；领域规则只保留在 customers service。 */
export async function GET(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
    const searchParams = new URL(request.url).searchParams;
    const exportFormat = searchParams.get("exportFormat");
    if (exportFormat && exportFormat !== "excel" && exportFormat !== "pdf") {
      return NextResponse.json({ error: "导出格式无效" }, { status: 400 });
    }
    if (exportFormat && !isSuperAdmin(user)) {
      return NextResponse.json({ error: "仅超级管理员可以导出客户数据" }, { status: 403 });
    }
    const result = await listCustomers(user, searchParams);
    if (exportFormat) {
      await logCrmExport({
        userId: user.id,
        entity: "Customer",
        format: exportFormat as CrmExportFormat,
        rowCount: result.customers.length,
        filterKeys: activeFilterKeys(searchParams, ["search", "province", "city", "businessLine", "status", "level", "tag", "assignedUserId", "kpiSalesUserId", "createdStart", "createdEnd"]),
      });
    }
    return NextResponse.json(result);
  } catch (error) {
    if (isDomainError(error)) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("[customers.GET]", error);
    return NextResponse.json({ error: "客户列表加载失败" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const user = await getSessionUser();
    if (!user) return NextResponse.json({ error: "未登录" }, { status: 401 });
    return NextResponse.json(await createCustomer(user, await request.json()), { status: 201 });
  } catch (error) {
    console.error("[customers.POST]", error);
    if (isDomainError(error)) {
      if (error.status === 409) return NextResponse.json({ warning: true, message: error.message, ...error.details }, { status: 409 });
      return NextResponse.json({ error: error.message }, { status: error.status });
    }
    if (isDuplicateCustomerError(error)) return NextResponse.json({ error: "客户唯一字段重复，请检查公司名称、电话、邮箱或 WhatsApp" }, { status: 409 });
    return NextResponse.json({ error: "创建客户失败" }, { status: 400 });
  }
}
