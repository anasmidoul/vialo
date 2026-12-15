/**
 * The Vialo core both transports share: one AppContext (region, hot-swappable static store, real-time
 * service, fare engine) built from the environment. The stdio entry (src/index.ts) and the Streamable
 * HTTP entry (src/http.ts) differ only in the transport they connect createServer() to.
 *
 * Env: TRANSIT_MCP_REGION (default "catalonia"), TRANSIT_MCP_DATA_DIR (default "./data"),
 *      TRANSIT_MCP_OFFLINE=1 (never fetch real-time), TRANSIT_MCP_REALTIME_DISABLED_OPERATORS (operator ids
 *      whose live feeds are never fetched, e.g. "fgc,amb"), TMB_APP_ID/TMB_APP_KEY, ATM_OPEN_DATA_TOKEN.
 * Verification-only: TRANSIT_MCP_RT_REPLAY_DIR (serve recorded GTFS-RT snapshots, labelled REPLAY),
 *      TRANSIT_MCP_NOW_EPOCH_MS (fixed clock, used with replay).
 */
import { resolve } from "node:path";
import { DEFAULT_REGION_ID, getRegion } from "../regions/index.js";
import { AppContext } from "./context.js";
import { replayFetch, replayRegion } from "./replay.js";

export interface Runtime {
  ctx: AppContext;
  dataDir: string;
  replayDir: string | null;
}

export function runtimeFromEnv(env: NodeJS.ProcessEnv = process.env): Runtime {
  const replayDir = env.TRANSIT_MCP_RT_REPLAY_DIR ? resolve(env.TRANSIT_MCP_RT_REPLAY_DIR) : null;
  const baseRegion = getRegion(env.TRANSIT_MCP_REGION ?? DEFAULT_REGION_ID);
  const region = replayDir ? replayRegion(baseRegion) : baseRegion;
  const dataDir = resolve(env.TRANSIT_MCP_DATA_DIR ?? "data");
  const nowOverride = env.TRANSIT_MCP_NOW_EPOCH_MS;
  const ctx = new AppContext({
    region,
    dataDir,
    ...(nowOverride ? { now: () => Number(nowOverride) } : {}),
    realtime: { env, ...(replayDir ? { fetch: replayFetch(replayDir), offline: false } : {}) },
  });
  return { ctx, dataDir, replayDir };
}

/** The startup notes both entries print to stderr (never stdout: on stdio that is the MCP channel). */
export function logStartupNotes({ ctx, dataDir, replayDir }: Runtime): void {
  if (replayDir) console.error(`[transit-mcp] REAL-TIME REPLAY MODE from ${replayDir} — answers are labelled as replayed snapshots.`);
  if (!ctx.hasStore()) {
    console.error(`[transit-mcp] No static store for '${ctx.region.id}' in ${dataDir}. Tools will answer 'no static data' until \`npm run ingest\` is run.`);
  }
}
