/**
 * The Vialo core both transports share: one AppContext (region, hot-swappable static store, real-time
 * service, fare engine) built from the environment. The stdio entry (src/index.ts) and the Streamable
 * HTTP entry (src/http.ts) differ only in the transport they connect createServer() to.
 *
 * Env: TRANSIT_MCP_REGION (default "catalonia"), or TRANSIT_MCP_REGIONS (comma-separated, default region first:
 *      several regions in one process, docs/multi-region.md), TRANSIT_MCP_DATA_DIR (default "./data"),
 *      TRANSIT_MCP_OFFLINE=1 (never fetch real-time), TRANSIT_MCP_REALTIME_DISABLED_OPERATORS (operator ids
 *      whose live feeds are never fetched, e.g. "fgc,amb"; with several regions an id may be written
 *      "<region>:<operator>"), TMB_APP_ID/TMB_APP_KEY, ATM_OPEN_DATA_TOKEN.
 * Verification-only: TRANSIT_MCP_RT_REPLAY_DIR (serve recorded GTFS-RT snapshots, labelled REPLAY),
 *      TRANSIT_MCP_NOW_EPOCH_MS (fixed clock, used with replay).
 */
import { resolve } from "node:path";
import { DEFAULT_REGION_ID, getRegion, listRegions } from "../regions/index.js";
import type { RegionConfig } from "../config/types.js";
import { readPointer } from "../store/layout.js";
import { AppContext, type ToolContext } from "./context.js";
import { replayFetch, replayRegion } from "./replay.js";
import { RegionRouter } from "./router.js";

export interface Runtime {
  /** The one region's AppContext, or a RegionRouter over several. */
  ctx: ToolContext;
  /** Every region's context, default first (one entry with a single region). */
  contexts: AppContext[];
  dataDir: string;
  replayDir: string | null;
}

/** Region ids this process serves, default first: TRANSIT_MCP_REGIONS, else TRANSIT_MCP_REGION, else Catalonia. */
export function regionIdsFromEnv(env: NodeJS.ProcessEnv): string[] {
  const list = (env.TRANSIT_MCP_REGIONS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (list.length && env.TRANSIT_MCP_REGION && env.TRANSIT_MCP_REGION !== list[0]) {
    throw new Error(`TRANSIT_MCP_REGION '${env.TRANSIT_MCP_REGION}' disagrees with TRANSIT_MCP_REGIONS '${env.TRANSIT_MCP_REGIONS}' (its first entry is the default region): set one of them.`);
  }
  const dup = list.find((id, i) => list.indexOf(id) !== i);
  if (dup) throw new Error(`TRANSIT_MCP_REGIONS '${env.TRANSIT_MCP_REGIONS}' lists '${dup}' twice.`);
  return list.length ? list : [env.TRANSIT_MCP_REGION ?? DEFAULT_REGION_ID];
}

/**
 * TRANSIT_MCP_REALTIME_DISABLED_OPERATORS split per region: "<region>:<operator>" applies to that region; a bare
 * operator id applies to every region that has it. An entry for a known region this process does not serve is
 * skipped, so one value can be shared by deployments serving different regions. Fails closed otherwise: an id no
 * served region has (a typo would leave that operator's live data on) stops startup.
 */
export function disabledOperatorsByRegion(regions: RegionConfig[], value: string | undefined): Map<string, string[]> {
  const out = new Map(regions.map((r) => [r.id, [] as string[]]));
  for (const entry of (value ?? "").split(",").map((s) => s.trim()).filter(Boolean)) {
    const [regionId, opId] = entry.includes(":") ? entry.split(":", 2).map((s) => s.trim()) : [null, entry];
    if (regionId && !out.has(regionId) && listRegions().some((r) => r.id === regionId)) continue;
    const targets = regions.filter((r) => (regionId === null || r.id === regionId) && r.operators.some((o) => o.id === opId));
    if (targets.length === 0) {
      throw new Error(`TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: no served region has operator '${entry}'. Regions: ${regions.map((r) => `${r.id} (${r.operators.map((o) => o.id).join(", ")})`).join("; ")}`);
    }
    for (const r of targets) out.get(r.id)!.push(opId!);
  }
  return out;
}

export function runtimeFromEnv(env: NodeJS.ProcessEnv = process.env): Runtime {
  const replayDir = env.TRANSIT_MCP_RT_REPLAY_DIR ? resolve(env.TRANSIT_MCP_RT_REPLAY_DIR) : null;
  const dataDir = resolve(env.TRANSIT_MCP_DATA_DIR ?? "data");
  const nowOverride = env.TRANSIT_MCP_NOW_EPOCH_MS;
  const ids = regionIdsFromEnv(env);
  const regions = ids.map((id) => (replayDir ? replayRegion(getRegion(id)) : getRegion(id)));
  const disabled = disabledOperatorsByRegion(regions, env.TRANSIT_MCP_REALTIME_DISABLED_OPERATORS);
  const contexts = regions.map(
    (region) =>
      new AppContext({
        region,
        dataDir,
        ...(nowOverride ? { now: () => Number(nowOverride) } : {}),
        realtime: {
          env,
          disabledOperators: disabled.get(region.id)!,
          ...(replayDir ? { fetch: replayFetch(replayDir), offline: false } : {}),
        },
      }),
  );
  const ctx = contexts.length > 1 ? new RegionRouter(contexts) : contexts[0]!;
  return { ctx, contexts, dataDir, replayDir };
}

/** The startup notes both entries print to stderr (never stdout: on stdio that is the MCP channel). */
export function logStartupNotes({ contexts, dataDir, replayDir }: Runtime): void {
  if (replayDir) console.error(`[transit-mcp] REAL-TIME REPLAY MODE from ${replayDir} — answers are labelled as replayed snapshots.`);
  for (const [i, ctx] of contexts.entries()) {
    // Only the default region's store is opened here; the others open on their first call (pointer check only).
    if (i === 0 ? !ctx.hasStore() : !readPointer(dataDir, ctx.region.id)) {
      console.error(`[transit-mcp] No static store for '${ctx.region.id}' in ${dataDir}. Tools will answer 'no static data' until \`npm run ingest\` is run.`);
    }
  }
}
