#!/usr/bin/env node
/**
 * Vialo — stdio entry point.
 * Verification-only env: TRANSIT_MCP_RT_REPLAY_DIR (serve recorded GTFS-RT snapshots, labelled REPLAY),
 *      TRANSIT_MCP_NOW_EPOCH_MS (fixed clock, used with replay).
 * Env: TRANSIT_MCP_REGION (default "catalonia"), TRANSIT_MCP_DATA_DIR (default "./data"),
 *      TRANSIT_MCP_OFFLINE=1 (never fetch real-time), TMB_APP_ID/TMB_APP_KEY, ATM_OPEN_DATA_TOKEN.
 * Logs go to stderr only (stdout is the MCP channel).
 */
import { resolve } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_REGION_ID, getRegion } from "./regions/index.js";
import { AppContext } from "./mcp/context.js";
import { createServer } from "./mcp/server.js";
import { replayFetch, replayRegion } from "./mcp/replay.js";

async function main(): Promise<void> {
  const replayDir = process.env.TRANSIT_MCP_RT_REPLAY_DIR;
  const baseRegion = getRegion(process.env.TRANSIT_MCP_REGION ?? DEFAULT_REGION_ID);
  const region = replayDir ? replayRegion(baseRegion) : baseRegion;
  const dataDir = resolve(process.env.TRANSIT_MCP_DATA_DIR ?? "data");
  const nowOverride = process.env.TRANSIT_MCP_NOW_EPOCH_MS;
  const ctx = new AppContext({
    region,
    dataDir,
    ...(nowOverride ? { now: () => Number(nowOverride) } : {}),
    ...(replayDir ? { realtime: { fetch: replayFetch(resolve(replayDir)), offline: false } } : {}),
  });
  if (replayDir) console.error(`[transit-mcp] REAL-TIME REPLAY MODE from ${replayDir} — answers are labelled as replayed snapshots.`);
  if (!ctx.hasStore()) {
    console.error(`[transit-mcp] No static store for '${region.id}' in ${dataDir}. Tools will answer 'no static data' until \`npm run ingest\` is run.`);
  }
  const server = createServer(ctx);
  await server.connect(new StdioServerTransport());
  console.error(`[transit-mcp] ready (region ${region.id})`);
}

main().catch((e) => {
  console.error("[transit-mcp] fatal:", e);
  process.exit(1);
});
