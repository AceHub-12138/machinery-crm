import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { createMcpRequestHandler } from "@/lib/mcp/application";
import { loadMcpConfig } from "@/lib/mcp/config";
import { createPrismaMcpDataSource } from "@/lib/mcp/prisma-data-source";

const envFile = process.argv[2];
if (!envFile) {
  console.error("Usage: tsx scripts/mcp-external-verify-server.ts <env-file> [port]");
  process.exit(1);
}

const env: Record<string, string> = {};
for (const line of readFileSync(envFile, "utf8").split(/\r?\n/)) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#")) continue;
  const separator = trimmed.indexOf("=");
  if (separator < 1) continue;
  env[trimmed.slice(0, separator)] = trimmed.slice(separator + 1);
}

const port = Number(process.argv[3] || 3199);
const config = loadMcpConfig(env);
if (config.toolMode !== "external-read-only") throw new Error("Expected external-read-only MCP config");
if (!config.queryDatabaseUrl || !config.auditDatabaseUrl) throw new Error("Separated query and audit database URLs are required");

const queryClient = new PrismaClient({ datasources: { db: { url: config.queryDatabaseUrl } } });
const auditClient = new PrismaClient({ datasources: { db: { url: config.auditDatabaseUrl } } });
const handler = createMcpRequestHandler({
  config,
  dataSource: createPrismaMcpDataSource(queryClient, auditClient),
});

const server = createServer(async (req, res) => {
  try {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    const headers = new Headers();
    for (const [key, value] of Object.entries(req.headers)) {
      if (typeof value === "string") headers.set(key, value);
      else if (Array.isArray(value)) headers.set(key, value.join(", "));
    }
    const request = new Request(`http://${req.headers.host || `127.0.0.1:${port}`}${req.url || "/"}`, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks),
    });
    const response = await handler(request);
    res.statusCode = response.status;
    response.headers.forEach((value, key) => res.setHeader(key, value));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.error("VERIFY_SERVER_ERROR", error instanceof Error ? error.message : "unknown");
    res.statusCode = 500;
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.end(JSON.stringify({ error: "verify server error" }));
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`MCP_EXTERNAL_VERIFY_READY port=${port} mode=${config.toolMode}`);
});
