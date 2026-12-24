import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSessionUser: vi.fn(),
  listCustomers: vi.fn(),
  createCustomer: vi.fn(),
  isDuplicateCustomerError: vi.fn(() => false),
  contractFindMany: vi.fn(),
  logCrmExport: vi.fn(),
}));

vi.mock("@/lib/permissions", () => ({
  getSessionUser: mocks.getSessionUser,
  isSuperAdmin: (user: { role?: string }) => user.role === "SUPER_ADMIN",
  canAccessCustomer: () => true,
  canSeeAllData: () => false,
  customerIsolationWhere: () => ({}),
}));
vi.mock("@/lib/db", () => ({ prisma: { contract: { findMany: mocks.contractFindMany } } }));
vi.mock("@/lib/sales-items", () => ({ buildItemsFromInputs: vi.fn(), sumItems: vi.fn(), writeOperationLog: vi.fn() }));
vi.mock("@/modules/crm/customers/service", () => ({
  listCustomers: mocks.listCustomers,
  createCustomer: mocks.createCustomer,
  isDuplicateCustomerError: mocks.isDuplicateCustomerError,
}));
vi.mock("@/modules/crm/dashboard/kpi-linkage", () => ({
  contractStatusWhere: () => ({}),
  localStartOfDay: (date: Date) => date,
  overdueShipmentWhere: () => ({}),
}));
vi.mock("@/modules/crm/export-audit", () => ({
  activeFilterKeys: () => [],
  logCrmExport: mocks.logCrmExport,
}));

import { GET as getCustomers } from "@/app/api/customers/route";
import { GET as getContracts } from "@/app/api/contracts/route";

const superAdmin = { id: "admin-1", role: "SUPER_ADMIN" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listCustomers.mockResolvedValue({ customers: [], pagination: { page: 1, pageSize: 0, total: 0, totalPages: 0 } });
  mocks.contractFindMany.mockResolvedValue([]);
  mocks.logCrmExport.mockResolvedValue(undefined);
});

describe("CRM export permissions", () => {
  it.each(["SALES", "FOREIGN_TRADE", "WAREHOUSE", "PURCHASE"])(
    "rejects customer and contract exports from %s accounts before reading export rows",
    async (role) => {
      mocks.getSessionUser.mockResolvedValue({ id: `user-${role.toLowerCase()}`, role });

      const customers = await getCustomers(new NextRequest("http://localhost/api/customers?exportFormat=excel"));
      const contracts = await getContracts(new NextRequest("http://localhost/api/contracts?exportFormat=pdf"));

      expect(customers.status).toBe(403);
      expect(contracts.status).toBe(403);
      expect(mocks.listCustomers).not.toHaveBeenCalled();
      expect(mocks.contractFindMany).not.toHaveBeenCalled();
      expect(mocks.logCrmExport).not.toHaveBeenCalled();
    },
  );

  it("allows a SUPER_ADMIN to export both lists and records audit entries", async () => {
    mocks.getSessionUser.mockResolvedValue(superAdmin);

    const customers = await getCustomers(new NextRequest("http://localhost/api/customers?exportFormat=excel&status=WON"));
    const contracts = await getContracts(new NextRequest("http://localhost/api/contracts?exportFormat=pdf&paymentStatus=PAID"));

    expect(customers.status).toBe(200);
    expect(contracts.status).toBe(200);
    expect(mocks.listCustomers).toHaveBeenCalledOnce();
    expect(mocks.contractFindMany).toHaveBeenCalledOnce();
    expect(mocks.logCrmExport).toHaveBeenCalledTimes(2);
  });
});
