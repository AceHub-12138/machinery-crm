# EXTERNAL_READ_ONLY 外部只读直连模式

`MCP_TOOL_MODE=EXTERNAL_READ_ONLY` 用于给老板的个人 Agent 客户端（Muse / Claude 等）开通 MCP 外部只读直连：每个外部凭证都是一把独立的 Bearer Key，凭证本身绑定一个真实 ERP `User.id`，服务器只保存 SHA-256 哈希。它不改变现有 `FULL_READ_ONLY`、`IDENTITY_POC`、`LEAD_WRITE_INTERNAL` 的任何行为，也不依赖、不允许开启 `MCP_LEGACY_USER_BOUND_AUTH`。

## 与旧路径的区别

| 项目 | FULL_READ_ONLY | EXTERNAL_READ_ONLY |
| --- | --- | --- |
| 业务身份来源 | 每次请求的 Ed25519 用户断言 `sub` | 外部凭证条目中绑定的 `userId` |
| 凭证位置 | `MCP_API_KEYS_JSON`（服务 Key，禁止 `userId`） | `MCP_EXTERNAL_KEYS_JSON`（个人只读 Key，必须 `userId`） |
| 工具范围 | 全局 `MCP_TOOL_ALLOWLIST` | 每把凭证独立的 `allowedTools` 白名单 |
| 过期 | 由短期断言控制 | 凭证必须配置 `expiresAt`，每次请求校验 |
| 停用 | 禁用用户或移除服务 Key | 条目 `disabled: true`、移除条目或禁用绑定用户 |
| 限流 | 由上游 Gateway / FastGPT 负责 | 每把凭证独立的每分钟固定窗口限流 |
| 写工具 | 不注册 | 不注册，且调用前按白名单拒绝 |

`MCP_API_KEYS_JSON` 在 `EXTERNAL_READ_ONLY` 下仍然必须是**不含 `userId` 的服务 Key 哈希清单**，并且不得与 `MCP_EXTERNAL_KEYS_JSON` 复用同一个哈希。开启 `MCP_LEGACY_USER_BOUND_AUTH=true` 时配置加载直接失败。

## 配置

```dotenv
MCP_TOOL_MODE=EXTERNAL_READ_ONLY

# 服务 Key：只保存哈希，不写 userId（与 FULL_READ_ONLY 相同的约束）
MCP_API_KEYS_JSON=[{"name":"fastgpt-production","keyHash":"<64-char-sha256>"}]

# 外部只读凭证：只保存哈希；每个条目绑定一个真实 User.id
MCP_EXTERNAL_KEYS_JSON=[{"name":"boss-claude-readonly","keyHash":"<64-char-sha256>","userId":"<existing-super-admin-user-uuid>","expiresAt":"2027-06-30T15:59:59.000Z","disabled":false,"allowedTools":["crm_customers_list","crm_customer_get","crm_contracts_list","crm_contract_get","crm_shipments_list","crm_shipment_get","erp_inventory_list"],"rateLimitPerMinute":60}]

MCP_QUERY_DATABASE_URL=mysql://dachuan_mcp_read:<password>@mysql:3306/machinery_crm
MCP_AUDIT_DATABASE_URL=mysql://dachuan_mcp_audit:<password>@mysql:3306/machinery_crm
MCP_AUDIT_USER_ID=<existing-user-uuid>
MCP_ALLOWED_HOSTS=mcp.dachuan.pro
# 外部客户端若发送 Origin，必须显式列入；无 Origin 的桌面/CLI 客户端不需要
MCP_ALLOWED_ORIGINS=
MCP_LEGACY_USER_BOUND_AUTH=false
```

### 字段校验

- `name`：3～64 位字母、数字、`.`、`_`、`-`，同一份配置内唯一；审计日志用它标识凭证。
- `keyHash`：64 位十六进制 SHA-256（兼容 `sha256:` 前缀），同一份配置内唯一，且不得与服务 Key 哈希重复。
- `userId`：必填，绑定真实 `User.id`；不能通过 `role`、`region`、`territories`、`viewScope`、`scopes`、`principalType` 等字段自报权限（出现即拒绝启动）。
- `expiresAt`：必填，带时区的 ISO-8601 时间戳（如 `2027-06-30T15:59:59.000Z`）；请求时刻 `now >= expiresAt` 即拒绝（边界为过期）。
- `disabled`：可选布尔值，默认 `false`；为 `true` 时立即拒绝。
- `allowedTools`：必填且非空，只能填写 `src/lib/mcp/tools.ts` 中 24 个只读业务工具名；写工具（如 `lead_upsert`）和身份工具 `dachuan_identity_who_am_i` 不得写入（身份工具由服务端始终注册）。
- `rateLimitPerMinute`：可选整数 1～6000，默认 60。

`MCP_QUERY_DATABASE_URL` 与 `MCP_AUDIT_DATABASE_URL` 推荐同时提供且数据库用户名必须不同，沿用 `FULL_READ_ONLY` 的查询/审计账号分离；若现有部署环境没有这两个变量，外部模式会回退复用现有 `DATABASE_URL`（只提供其中一个会拒绝启动）。

## 鉴权与执行顺序

每个 MCP 请求按以下顺序处理，任一步失败都会写入 `OperationLog` 审计：

1. `Host` / `Origin` 允许列表校验（`MCP_ALLOWED_HOSTS` / `MCP_ALLOWED_ORIGINS`）。
2. 只匹配 `MCP_EXTERNAL_KEYS_JSON` 中的外部凭证；`MCP_API_KEYS_JSON` 的服务 Key 在该模式下无效。哈希比较使用 `timingSafeEqual`。
3. 检查 `disabled`、`expiresAt`。
4. 按凭证 `name` 做每分钟固定窗口限流；超限返回 HTTP 429 / JSON-RPC `-32029`。
5. 校验 `X-Dachuan-Request-Id`（8～128 位，沿用既有格式）。
6. `tools/call` 时校验工具是否在凭证 `allowedTools` 内（身份工具始终允许）；不在白名单直接 403 `TOOL_NOT_ALLOWED`，不会进入 SDK 工具注册表。
7. 以绑定 `userId` 实时查询数据库用户：不存在返回 403 `USER_NOT_FOUND`，`isActive=false` 返回 403 `USER_DISABLED`。
8. 注册工具时只注册身份工具与凭证白名单内的只读工具；每次工具执行仍按数据库实时角色走 `MCP_TOOL_ROLE_MATRIX` 权限矩阵与数据范围过滤。
9. 成功或失败结果写入 `OperationLog`（`action=MCP_CALL`、`entityType=McpRequest`），记录 `userId`（绑定用户）、`apiKeyName`（凭证名称）、`method`、`toolName`、`success`、`statusCode`、`durationMs`、`rejectionReason`。

请求中即使带有 `X-Dachuan-User-Assertion` 也会被忽略，不会覆盖凭证绑定的身份；外部模式也不会加载 Ed25519 用户断言校验器。

### 审计拒绝原因

| rejectionReason | HTTP | 说明 |
| --- | --- | --- |
| `EXTERNAL_KEY_INVALID` | 401 | 未匹配到任何外部凭证；审计归属 `MCP_AUDIT_USER_ID` |
| `EXTERNAL_KEY_DISABLED` | 401 | 凭证条目 `disabled=true`；审计归属绑定 `userId` |
| `EXTERNAL_KEY_EXPIRED` | 401 | 凭证已过期；审计归属绑定 `userId` |
| `EXTERNAL_KEY_RATE_LIMITED` | 429 | 超过该凭证每分钟限额；审计归属绑定 `userId` |
| `REQUEST_ID_INVALID` | 400 | 缺少或非法 `X-Dachuan-Request-Id`；审计归属绑定 `userId` |
| `TOOL_NOT_ALLOWED` | 403 | 工具不在该凭证 `allowedTools` 内；审计归属绑定 `userId` |
| `USER_NOT_FOUND` / `USER_DISABLED` | 403 | 绑定用户不存在或已停用 |

审计不记录明文 Key、`keyHash`、断言、工具参数、查询词或返回正文。

## 生成凭证与安全交付

使用仓库脚本生成独立 Key，明文只写入仓库外的受保护文件，终端只输出哈希与服务端条目：

```bash
node scripts/generate-mcp-external-key.mjs \
  --name boss-claude-readonly \
  --userId <existing-super-admin-user-uuid> \
  --expires-at 2027-06-30T15:59:59.000Z \
  --tools crm_customers_list,crm_customer_get,crm_contracts_list,crm_contract_get,crm_shipments_list,crm_shipment_get,erp_inventory_list \
  --key-out /secure/outside-repo/boss-claude-readonly.key \
  --entry-out /secure/outside-repo/boss-claude-readonly.entry.json
```

- 服务器环境只写入 `entry-out` 中的 `keyHash` 与策略字段，不写入明文。
- 明文文件权限收紧到仅部署账号可读（Linux `chmod 600`；Windows 用 `icacls` 仅保留当前用户），通过安全通道交付给 Key 使用方，不要粘贴到聊天、工单、日志或提交 Git。
- 不要把 `.key` 或真实 `MCP_EXTERNAL_KEYS_JSON` 放进仓库、镜像或公开文档。

## 停用、过期与轮换

- **立即停用**：把对应条目改为 `"disabled": true`（或从 `MCP_EXTERNAL_KEYS_JSON` 移除）并重启/重载 MCP 服务；也可在 CRM 中停用绑定用户，下一次请求即返回 `USER_DISABLED`。
- **到期**：`expiresAt` 到达后自动拒绝，无需改代码；如需续期，更新 `expiresAt` 并重启服务。
- **轮换**：新增一把不同 `name`、不同哈希的凭证并给旧凭证保留重叠有效期 → 客户端切换到新明文 Key → 移除旧条目。不要复用旧 Key。
- **角色/权限变化**：每次请求都按绑定 `userId` 实时读取 `users` 表，角色、启用状态变化立即生效。

## 限流说明

限流为每把外部凭证独立的每分钟固定窗口（窗口按 UTC 分钟对齐，`rateLimitPerMinute` 次/分钟）。当前实现为单进程内存计数，适用于当前单实例 MCP 部署；如果未来横向扩展多个 MCP 实例，需要把限流计数迁移到共享存储（如 Redis）后再启用多实例。

## 验证要点

1. `tools/list` 只返回 `dachuan_identity_who_am_i` 与 `allowedTools` 内的只读工具，不含 `lead_upsert` 等写工具。
2. `tools/call` 身份工具返回绑定 `userId`、实时角色（如 `SUPER_ADMIN`）、`isActive`、`viewScope`。
3. 允许的客户、合同、发货、库存查询返回真实业务数据。
4. 调用 `lead_upsert` 或未列入 `allowedTools` 的工具返回 403 `TOOL_NOT_ALLOWED`，且不执行查询/写入。
5. 过期、停用、超限、错误 Key 分别返回对应错误码，并在 `operation_logs` 中可查到 `MCP_CALL` 审计记录。
