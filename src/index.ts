#!/usr/bin/env node
/**
 * Vialo — stdio entry point (local MCP clients). The remote Streamable HTTP entry is src/http.ts;
 * both serve the same tools from the same core (src/mcp/runtime.ts). Environment: see runtime.ts.
 * Logs go to stderr only (stdout is the MCP channel).
 */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createServer } from "./mcp/server.js";
import { logStartupNotes, runtimeFromEnv } from "./mcp/runtime.js";
import { remindersFromEnv } from "./reminders/config.js";
import { ConfigError } from "./remote/config.js";

async function main(): Promise<void> {
  const runtime = runtimeFromEnv();
  logStartupNotes(runtime);
  let reminders;
  try {
    reminders = remindersFromEnv(process.env, { mode: "stdio", timezone: runtime.ctx.region.timezone });
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`[transit-mcp] configuration error: ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  if (reminders.note) console.error(`[transit-mcp] ${reminders.note}`);
  const server = createServer(runtime.ctx, { reminders: reminders.runtime });
  await server.connect(new StdioServerTransport());
  // Due reminders are sent only while this process runs (the MCP client keeps it open).
  reminders.runtime?.dispatcher.start();
  console.error(`[transit-mcp] ready (region ${runtime.ctx.region.id})`);
}

main().catch((e) => {
  console.error("[transit-mcp] fatal:", e);
  process.exit(1);
});
