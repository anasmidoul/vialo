#!/usr/bin/env node
/**
 * Vialo — stdio entry point (local MCP clients). The remote Streamable HTTP entry is src/http.ts;
 * both serve the same tools from the same core (src/mcp/runtime.ts). Environment: see runtime.ts.
 * Logs go to stderr only (stdout is the MCP channel).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./mcp/server.js";
import { logStartupNotes, runtimeFromEnv } from "./mcp/runtime.js";

async function main(): Promise<void> {
  const runtime = runtimeFromEnv();
  logStartupNotes(runtime);
  const server = createServer(runtime.ctx);
  await server.connect(new StdioServerTransport());
  console.error(`[transit-mcp] ready (region ${runtime.ctx.region.id})`);
}

main().catch((e) => {
  console.error("[transit-mcp] fatal:", e);
  process.exit(1);
});
