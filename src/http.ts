#!/usr/bin/env node
/**
 * Vialo — remote entry point: MCP over Streamable HTTP at /mcp, status at /health.
 * Same core as the stdio entry (src/index.ts, src/mcp/runtime.ts); HTTP settings in src/remote/config.ts,
 * deployment in docs/remote-mcp.md. Logs go to stderr.
 */
import { httpConfigFromEnv, ConfigError } from "./remote/config.js";
import { createHttpServer, MCP_PATH } from "./remote/http-server.js";
import { RefreshScheduler } from "./remote/refresh.js";
import { logStartupNotes, runtimeFromEnv } from "./mcp/runtime.js";

async function main(): Promise<void> {
  let config;
  try {
    config = httpConfigFromEnv();
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`[transit-mcp] configuration error: ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  const runtime = runtimeFromEnv();
  logStartupNotes(runtime);
  const { ctx, dataDir, replayDir } = runtime;
  const realtimeMode = replayDir ? "replay" : process.env.TRANSIT_MCP_OFFLINE === "1" ? "offline" : "online";

  if (runtime.contexts.length > 1 && (config.refreshIntervalHours > 0 || config.ingestOnStart)) {
    // shortcut: the in-process refresh ingests one region; with several, refresh from outside (one ingest per region, e.g. cron) until it loops over them.
    console.error("[transit-mcp] configuration error: in-process refresh (TRANSIT_MCP_REFRESH_INTERVAL_HOURS, ingest on start) serves one region; with TRANSIT_MCP_REGIONS, run `npm run ingest -- --region <id>` for each region instead.");
    process.exit(2);
  }
  const refresh =
    config.refreshIntervalHours > 0 || config.ingestOnStart
      ? new RefreshScheduler({ intervalMs: config.refreshIntervalHours * 3_600_000, dataDir, regionId: ctx.region.id })
      : null;
  const app = createHttpServer(ctx, config, { realtimeMode, refresh });
  const addr = await app.listen();
  console.error(
    `[transit-mcp] ready: Streamable HTTP on ${addr.address}:${addr.port}${MCP_PATH} (region ${ctx.region.id}, real-time ${realtimeMode}` +
      `${config.authToken ? ", bearer token required" : ", anonymous"}, rate limit ${config.rateLimitPerMinute}/min per client)`,
  );
  refresh?.start({ runNow: config.ingestOnStart && !ctx.hasStore() });

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.error(`[transit-mcp] ${signal}: shutting down`);
    const hard = setTimeout(() => process.exit(1), 20_000);
    hard.unref();
    Promise.all([refresh?.stop(), app.close()])
      .then(() => process.exit(0))
      .catch((e: unknown) => {
        console.error("[transit-mcp] shutdown error:", e);
        process.exit(1);
      });
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main().catch((e) => {
  console.error("[transit-mcp] fatal:", e);
  process.exit(1);
});
