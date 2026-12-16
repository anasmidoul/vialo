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
import { remindersFromEnv } from "./reminders/config.js";

async function main(): Promise<void> {
  let config;
  let runtime;
  let reminders;
  try {
    config = httpConfigFromEnv();
    runtime = runtimeFromEnv();
    reminders = remindersFromEnv(process.env, { mode: config.stateless ? "http-stateless" : "http", timezone: runtime.ctx.region.timezone, authToken: config.authToken });
  } catch (e) {
    if (e instanceof ConfigError) {
      console.error(`[transit-mcp] configuration error: ${e.message}`);
      process.exit(2);
    }
    throw e;
  }
  logStartupNotes(runtime);
  if (reminders.note) console.error(`[transit-mcp] ${reminders.note}`);
  const { ctx, dataDir, replayDir } = runtime;
  const realtimeMode = replayDir ? "replay" : process.env.TRANSIT_MCP_OFFLINE === "1" ? "offline" : "online";

  const refresh =
    config.refreshIntervalHours > 0 || config.ingestOnStart
      ? new RefreshScheduler({ intervalMs: config.refreshIntervalHours * 3_600_000, dataDir, regionId: ctx.region.id })
      : null;
  const app = createHttpServer(ctx, config, { realtimeMode, refresh, reminders: reminders.runtime });
  const addr = await app.listen();
  console.error(
    `[transit-mcp] ready: Streamable HTTP on ${addr.address}:${addr.port}${MCP_PATH} (region ${ctx.region.id}, real-time ${realtimeMode}` +
      `${config.authToken ? ", bearer token required" : ", anonymous"}, rate limit ${config.rateLimitPerMinute}/min per client)`,
  );
  refresh?.start({ runNow: config.ingestOnStart && !ctx.hasStore() });
  reminders.runtime?.dispatcher.start();

  let stopping = false;
  const shutdown = (signal: string) => {
    if (stopping) return;
    stopping = true;
    console.error(`[transit-mcp] ${signal}: shutting down`);
    const hard = setTimeout(() => process.exit(1), 20_000);
    hard.unref();
    Promise.all([refresh?.stop(), app.close(), reminders.runtime?.dispatcher.stop()])
      .then(() => reminders.runtime?.store.close())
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
