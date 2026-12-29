#!/usr/bin/env node
import { createHash, randomBytes } from "node:crypto";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const EXTERNAL_KEY_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const EXTERNAL_KEY_EXPIRES_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/;

function usage(message) {
  if (message) console.error(`ERROR: ${message}`);
  console.error([
    "Usage:",
    "  node scripts/generate-mcp-external-key.mjs \\",
    "    --name boss-claude-readonly \\",
    "    --userId <existing-super-admin-user-uuid> \\",
    "    --expires-at 2027-06-30T15:59:59.000Z \\",
    "    --tools crm_customers_list,crm_customer_get,crm_contracts_list,crm_contracts_get,crm_shipments_list,crm_shipment_get,erp_inventory_list \\",
    "    --key-out <secure-path-outside-repo/boss-claude-readonly.key> \\",
    "    [--entry-out <secure-path-outside-repo/boss-claude-readonly.entry.json>] \\",
    "    [--rate-limit 60]",
    "",
    "The plaintext key is written only to --key-out (mode 0600) and is never printed.",
    "The server entry contains only the SHA-256 hash and non-secret policy fields.",
  ].join("\n"));
  process.exit(1);
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) usage(`Unexpected argument: ${token}`);
    const key = token.slice(2);
    const value = argv[index + 1];
    if (!value || value.startsWith("--")) usage(`Missing value for --${key}`);
    args[key] = value;
    index += 1;
  }
  return args;
}

function readOnlyToolNames() {
  const source = readFileSync(new URL("../src/lib/mcp/tools.ts", import.meta.url), "utf8");
  const names = [...source.matchAll(/\bname:\s*"([a-z0-9_]+)"/g)].map((match) => match[1]);
  return new Set(names);
}

const args = parseArgs(process.argv.slice(2));
const name = String(args.name || "").trim();
const userId = String(args.userId || "").trim();
const expiresAt = String(args["expires-at"] || "").trim();
const keyOut = String(args["key-out"] || "").trim();
const entryOut = String(args["entry-out"] || "").trim();
const rateLimit = args["rate-limit"] === undefined ? 60 : Number(args["rate-limit"]);
const tools = String(args.tools || "")
  .split(",")
  .map((tool) => tool.trim())
  .filter(Boolean);

if (!EXTERNAL_KEY_NAME_PATTERN.test(name)) usage("--name must be 3-64 chars: letters, digits, . _ -");
if (!userId) usage("--userId is required");
if (!EXTERNAL_KEY_EXPIRES_AT_PATTERN.test(expiresAt) || !Number.isFinite(Date.parse(expiresAt))) {
  usage("--expires-at must be an ISO-8601 timestamp with timezone, e.g. 2027-06-30T15:59:59.000Z");
}
if (tools.length === 0) usage("--tools requires a non-empty comma-separated read-only tool allowlist");
if (new Set(tools).size !== tools.length) usage("--tools must not contain duplicates");
const knownTools = readOnlyToolNames();
const unknownTools = tools.filter((tool) => !knownTools.has(tool));
if (unknownTools.length > 0) usage(`--tools contains unknown or non-read-only tools: ${unknownTools.join(", ")}`);
if (!keyOut) usage("--key-out is required (plaintext key destination outside the repository)");
if (!Number.isInteger(rateLimit) || rateLimit < 1 || rateLimit > 6000) usage("--rate-limit must be an integer between 1 and 6000");

const resolvedKeyOut = resolve(keyOut);
const resolvedEntryOut = entryOut ? resolve(entryOut) : "";
for (const target of [resolvedKeyOut, resolvedEntryOut].filter(Boolean)) {
  if (target.toLowerCase().startsWith(resolve(new URL("..", import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")).toLowerCase())) {
    usage("Output paths must be outside the repository so secrets are never committed");
  }
}

const secret = `dcp_mcp_${randomBytes(32).toString("base64url")}`;
const keyHash = createHash("sha256").update(secret).digest("hex");
const entry = {
  name,
  keyHash,
  userId,
  expiresAt,
  disabled: false,
  allowedTools: tools,
  rateLimitPerMinute: rateLimit,
};

try {
  writeFileSync(resolvedKeyOut, `${secret}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
} catch (error) {
  if (error && error.code === "EEXIST") usage(`Refusing to overwrite existing key file: ${resolvedKeyOut}`);
  throw error;
}
try {
  chmodSync(resolvedKeyOut, 0o600);
} catch {
  // Windows ACL must be restricted separately (icacls); the file is never printed.
}
if (resolvedEntryOut) {
  try {
    writeFileSync(resolvedEntryOut, `${JSON.stringify([entry], null, 2)}\n`, { encoding: "utf8", flag: "wx", mode: 0o600 });
  } catch (error) {
    if (error && error.code === "EEXIST") usage(`Refusing to overwrite existing entry file: ${resolvedEntryOut}`);
    throw error;
  }
}

console.log(`EXTERNAL_KEY_NAME=${name}`);
console.log(`EXTERNAL_KEY_USER_ID=${userId}`);
console.log(`EXTERNAL_KEY_EXPIRES_AT=${expiresAt}`);
console.log(`KEY_HASH=${keyHash}`);
console.log(`PLAINTEXT_KEY_FILE=${resolvedKeyOut}`);
if (resolvedEntryOut) console.log(`SERVER_ENTRY_FILE=${resolvedEntryOut}`);
console.log(`MCP_EXTERNAL_KEYS_JSON_ENTRY=${JSON.stringify([entry])}`);
console.log("明文 Key 只写入受保护的 PLAINTEXT_KEY_FILE，请通过安全通道交付，不要粘贴到聊天或提交 Git。");
