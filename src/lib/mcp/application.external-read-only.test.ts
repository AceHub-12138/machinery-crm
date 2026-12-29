import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  createMcpRequestHandler,
  type McpApplicationConfig,
  type McpApplicationDependencies,
  type McpUser,
} from "@/lib/mcp/application";

const BOSS_USER_ID = "11111111-1111-4111-8111-111111111111";
const EXTERNAL_SECRET = "external-secret";
const SERVICE_SECRET = "service-secret";

function sha256(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

const bossUser: McpUser = {
  id: BOSS_USER_ID,
  isActive: true,
  name: "DachuanBOSS",
  role: "SUPER_ADMIN",
  region: "其他",
  territories: [],
  viewScope: "ALL",
};

type Harness = {
  deps: McpApplicationDependencies;
  users: Map<string, McpUser>;
  clock: { current: Date };
  handler: ReturnType<typeof createMcpRequestHandler>;
};

function createHarness(options: {
  allowedTools?: string[];
  expiresAt?: string;
  disabled?: boolean;
  rateLimitPerMinute?: number;
} = {}): Harness {
  const users = new Map<string, McpUser>([[bossUser.id, { ...bossUser }]]);
  const clock = { current: new Date("2026-12-28T09:00:00.000Z") };
  const config: McpApplicationConfig = {
    apiKeys: [{ name: "fastgpt-production", keyHash: sha256(SERVICE_SECRET) }],
    externalApiKeys: [{
      name: "boss-claude-readonly",
      keyHash: sha256(EXTERNAL_SECRET),
      userId: BOSS_USER_ID,
      expiresAt: options.expiresAt ?? "2027-06-30T15:59:59.000Z",
      disabled: options.disabled ?? false,
      allowedTools: options.allowedTools ?? [
        "crm_customers_list",
        "crm_contracts_list",
        "crm_shipments_list",
        "erp_inventory_list",
      ],
      rateLimitPerMinute: options.rateLimitPerMinute ?? 60,
    }],
    rejectedAuditUserId: "audit-user",
    allowedHosts: ["mcp.example.com"],
    allowedOrigins: [],
    legacyUserBindingEnabled: false,
    toolMode: "external-read-only",
    queryTimeoutMs: 100,
  };
  const identityVerifier = {
    verify: vi.fn(async () => {
      throw new Error("identity verifier must not be called in external read-only mode");
    }),
  };
  const deps: McpApplicationDependencies = {
    config,
    identityVerifier,
    dataSource: {
      findUser: vi.fn(async (userId: string) => users.get(userId) ?? null),
      execute: vi.fn().mockResolvedValue({ items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 0 } }),
      executeCommand: vi.fn(),
      writeAudit: vi.fn().mockResolvedValue(undefined),
    },
    now: () => clock.current,
  };
  return {
    deps,
    users,
    clock,
    handler: createMcpRequestHandler(deps),
  };
}

function request(
  body: unknown,
  options: {
    requestId?: string | null;
    key?: string;
    assertion?: string;
  } = {},
) {
  const headers = new Headers({
    accept: "application/json, text/event-stream",
    authorization: `Bearer ${options.key ?? EXTERNAL_SECRET}`,
    "content-type": "application/json",
    host: "mcp.example.com",
  });
  if (options.requestId !== null) headers.set("x-dachuan-request-id", options.requestId ?? "external-request-1");
  if (options.assertion) headers.set("x-dachuan-user-assertion", options.assertion);
  return new Request("https://mcp.example.com/api/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function toolCall(toolName: string, args: Record<string, unknown> = {}) {
  return {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: toolName, arguments: args },
  };
}

describe("EXTERNAL_READ_ONLY bound-user credential mode", () => {
  it("publishes only the identity tool and the per-credential read-only allowlist", async () => {
    const { deps, handler } = createHarness();
    const response = await handler(request({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }));
    const payload = await response.json();
    const names = payload.result.tools.map((tool: { name: string }) => tool.name);

    expect(response.status).toBe(200);
    expect(names).toEqual([
      "dachuan_identity_who_am_i",
      "crm_customers_list",
      "crm_contracts_list",
      "crm_shipments_list",
      "erp_inventory_list",
    ]);
    expect(names).not.toContain("lead_upsert");
    expect(names).not.toContain("erp_bom_get");
    expect(deps.dataSource.findUser).toHaveBeenCalledWith(BOSS_USER_ID);
    expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      requestId: "external-request-1",
      userId: BOSS_USER_ID,
      apiKeyName: "boss-claude-readonly",
      method: "tools/list",
      success: true,
    }));
  });

  it("resolves the bound boss identity without any user assertion", async () => {
    const { deps, handler } = createHarness();
    const response = await handler(request(toolCall("dachuan_identity_who_am_i")));
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload.result.structuredContent).toMatchObject({
      ok: true,
      data: {
        userId: BOSS_USER_ID,
        isActive: true,
        role: "SUPER_ADMIN",
        viewScope: "ALL",
      },
    });
    expect(deps.identityVerifier?.verify).not.toHaveBeenCalled();
    expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: BOSS_USER_ID,
      apiKeyName: "boss-claude-readonly",
      toolName: "dachuan_identity_who_am_i",
      success: true,
    }));
  });

  it("ignores any forged user assertion and keeps the credential-bound identity", async () => {
    const { deps, handler } = createHarness();
    const response = await handler(request(toolCall("dachuan_identity_who_am_i"), {
      assertion: "assertion-other-admin",
    }));
    const payload = await response.json();

    expect(payload.result.structuredContent.data.userId).toBe(BOSS_USER_ID);
    expect(deps.identityVerifier?.verify).not.toHaveBeenCalled();
    expect(deps.dataSource.findUser).toHaveBeenCalledWith(BOSS_USER_ID);
  });

  it("executes every allowlisted read query as the bound super admin and audits it", async () => {
    for (const [index, toolName] of ["crm_customers_list", "crm_contracts_list", "crm_shipments_list", "erp_inventory_list"].entries()) {
      const { deps, handler } = createHarness();
      const response = await handler(request(toolCall(toolName), { requestId: `allowed-query-${index}` }));
      const payload = await response.json();

      expect(payload.result.isError, toolName).not.toBe(true);
      expect(deps.dataSource.execute).toHaveBeenCalledWith(toolName, expect.any(Object), expect.objectContaining({
        id: BOSS_USER_ID,
        role: "SUPER_ADMIN",
      }));
      expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
        userId: BOSS_USER_ID,
        apiKeyName: "boss-claude-readonly",
        toolName,
        success: true,
      }));
    }
  });

  it("rejects read tools outside the credential allowlist before execution", async () => {
    const { deps, handler } = createHarness();
    const response = await handler(request(toolCall("crm_customer_get", { id: "customer-1" })));
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toMatchObject({ code: -32003 });
    expect(deps.dataSource.execute).not.toHaveBeenCalled();
    expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: BOSS_USER_ID,
      apiKeyName: "boss-claude-readonly",
      toolName: "crm_customer_get",
      success: false,
      statusCode: 403,
      rejectionReason: "TOOL_NOT_ALLOWED",
    }));
  });

  it("keeps write tools unavailable even when the caller asks for lead_upsert", async () => {
    const { deps, handler } = createHarness();
    const response = await handler(request(toolCall("lead_upsert", { companyName: "forbidden" })));
    const payload = await response.json();

    expect(response.status).toBe(403);
    expect(payload.error).toMatchObject({ code: -32003, message: "MCP tool is not enabled" });
    expect(deps.dataSource.execute).not.toHaveBeenCalled();
    expect(deps.dataSource.executeCommand).not.toHaveBeenCalled();
    expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: BOSS_USER_ID,
      toolName: "lead_upsert",
      success: false,
      rejectionReason: "TOOL_NOT_ALLOWED",
    }));
  });

  it("rejects expired credentials and audits them against the bound user", async () => {
    const { deps, clock, handler } = createHarness({ expiresAt: "2026-12-28T08:59:59.000Z" });
    const response = await handler(request(toolCall("dachuan_identity_who_am_i")));
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.error).toMatchObject({ code: -32001 });
    expect(deps.dataSource.findUser).not.toHaveBeenCalled();
    expect(deps.dataSource.execute).not.toHaveBeenCalled();
    expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: BOSS_USER_ID,
      apiKeyName: "boss-claude-readonly",
      success: false,
      statusCode: 401,
      rejectionReason: "EXTERNAL_KEY_EXPIRED",
    }));

    // The same credential starts working once the clock is before its expiry is not possible;
    // instead prove the boundary is exclusive at expiresAt.
    const boundary = createHarness({ expiresAt: "2026-12-28T09:00:00.000Z" });
    const boundaryResponse = await boundary.handler(request(toolCall("dachuan_identity_who_am_i")));
    expect(boundaryResponse.status).toBe(401);
    boundary.clock.current = new Date("2026-12-28T08:59:59.999Z");
    const beforeExpiry = await boundary.handler(request(toolCall("dachuan_identity_who_am_i"), { requestId: "before-expiry" }));
    expect(beforeExpiry.status).toBe(200);
    expect(clock.current.toISOString()).toBe("2026-12-28T09:00:00.000Z");
  });

  it("rejects disabled credentials without touching user data", async () => {
    const { deps, handler } = createHarness({ disabled: true });
    const response = await handler(request(toolCall("dachuan_identity_who_am_i")));
    const payload = await response.json();

    expect(response.status).toBe(401);
    expect(payload.error).toMatchObject({ code: -32001, message: "MCP external key is disabled" });
    expect(deps.dataSource.findUser).not.toHaveBeenCalled();
    expect(deps.dataSource.execute).not.toHaveBeenCalled();
    expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: BOSS_USER_ID,
      apiKeyName: "boss-claude-readonly",
      rejectionReason: "EXTERNAL_KEY_DISABLED",
    }));
  });

  it("enforces a per-credential per-minute rate limit and resets on the next window", async () => {
    const { deps, clock, handler } = createHarness({ rateLimitPerMinute: 2 });

    const first = await handler(request(toolCall("dachuan_identity_who_am_i"), { requestId: "rate-limit-1" }));
    const second = await handler(request(toolCall("dachuan_identity_who_am_i"), { requestId: "rate-limit-2" }));
    const third = await handler(request(toolCall("dachuan_identity_who_am_i"), { requestId: "rate-limit-3" }));
    const thirdPayload = await third.json();

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(third.status).toBe(429);
    expect(thirdPayload.error).toMatchObject({ code: -32029 });
    expect(deps.dataSource.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({
      requestId: "rate-limit-3",
      userId: BOSS_USER_ID,
      apiKeyName: "boss-claude-readonly",
      success: false,
      statusCode: 429,
      rejectionReason: "EXTERNAL_KEY_RATE_LIMITED",
    }));

    clock.current = new Date("2026-12-28T09:01:00.000Z");
    const nextWindow = await handler(request(toolCall("dachuan_identity_who_am_i"), { requestId: "rate-limit-4" }));
    expect(nextWindow.status).toBe(200);
  });

  it("does not accept service keys or unknown keys in external mode", async () => {
    const { deps, handler } = createHarness();

    for (const [index, key] of [SERVICE_SECRET, "unknown-secret"].entries()) {
      const response = await handler(request(toolCall("dachuan_identity_who_am_i"), {
        key,
        requestId: `invalid-key-${index}`,
      }));
      const payload = await response.json();
      expect(response.status).toBe(401);
      expect(payload.error).toMatchObject({ code: -32001 });
    }
    expect(deps.dataSource.findUser).not.toHaveBeenCalled();
    expect(deps.dataSource.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({
      userId: "audit-user",
      apiKeyName: "[key-rejected]",
      rejectionReason: "EXTERNAL_KEY_INVALID",
    }));
  });

  it("re-reads bound user disablement and role changes on every request", async () => {
    const { deps, users, handler } = createHarness({ allowedTools: ["lead_list"] });

    const allowed = await handler(request(toolCall("lead_list"), { requestId: "role-before" }));
    expect((await allowed.json()).result.isError).not.toBe(true);

    users.set(BOSS_USER_ID, { ...bossUser, role: "SALES" });
    const roleChanged = await handler(request(toolCall("lead_list"), { requestId: "role-after" }));
    expect((await roleChanged.json()).result).toMatchObject({
      isError: true,
      structuredContent: { error: { code: "FORBIDDEN" } },
    });
    expect(deps.dataSource.execute).toHaveBeenCalledTimes(1);

    users.set(BOSS_USER_ID, { ...bossUser, isActive: false });
    const disabled = await handler(request(toolCall("lead_list"), { requestId: "user-disabled" }));
    expect(disabled.status).toBe(403);
    expect(deps.dataSource.writeAudit).toHaveBeenLastCalledWith(expect.objectContaining({
      userId: BOSS_USER_ID,
      rejectionReason: "USER_DISABLED",
    }));
  });

  it("attributes missing request ids to the bound user and rejects them before execution", async () => {
    const { deps, handler } = createHarness();
    const response = await handler(request(toolCall("dachuan_identity_who_am_i"), { requestId: null }));
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toMatchObject({ code: -32600 });
    expect(deps.dataSource.execute).not.toHaveBeenCalled();
    expect(deps.dataSource.writeAudit).toHaveBeenCalledWith(expect.objectContaining({
      userId: BOSS_USER_ID,
      apiKeyName: "boss-claude-readonly",
      rejectionReason: "REQUEST_ID_INVALID",
    }));
  });
});
