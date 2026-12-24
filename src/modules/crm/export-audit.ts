import { prisma } from "@/lib/db";
import { writeOperationLog } from "@/lib/sales-items";

export type CrmExportFormat = "excel" | "pdf";
export type CrmExportEntity = "Customer" | "Contract";

export async function logCrmExport(input: {
  userId: string;
  entity: CrmExportEntity;
  format: CrmExportFormat;
  rowCount: number;
  filterKeys: string[];
}) {
  await prisma.$transaction((tx) => writeOperationLog(tx, {
    userId: input.userId,
    action: input.entity === "Customer" ? "EXPORT_CUSTOMERS" : "EXPORT_CONTRACTS",
    entityType: input.entity,
    entityId: "filtered-list",
    afterData: {
      format: input.format,
      rowCount: input.rowCount,
      filterKeys: input.filterKeys,
    },
  }));
}

export function activeFilterKeys(searchParams: URLSearchParams, keys: string[]) {
  return keys.filter((key) => Boolean(searchParams.get(key)?.trim()));
}
