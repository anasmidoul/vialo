/**
 * GET /health: operational status for load balancers and operators, separate from the MCP endpoint.
 * Public by design, so it carries no secrets, paths or client data: store version and ages, the
 * timetable horizon per static feed, the refresh schedule's outcome and the session count. It never
 * fetches a real-time feed (per-operator live status is what the coverage_report tool is for).
 *
 * status: "ok"; "degraded" (store older than the max age, a timetable past its last service date, or
 * the last refresh failed); "unavailable" (no store ingested yet: HTTP 503).
 */
import type { AppContext } from "../mcp/context.js";
import { PACKAGE_VERSION } from "../mcp/server.js";
import type { RefreshStatus } from "./refresh.js";

export interface HealthInputs {
  ctx: AppContext;
  realtimeMode: "online" | "offline" | "replay";
  refresh: RefreshStatus | null;
  sessions: { active: number; max: number };
  storeMaxAgeHours: number;
}

export interface Health {
  status: "ok" | "degraded" | "unavailable";
  service: "vialo";
  version: string;
  transport: "streamable-http";
  region: string;
  realtime: "online" | "offline" | "replay";
  store:
    | { available: false }
    | {
        available: true;
        version: string;
        ingestedAt: string;
        ageHours: number;
        feeds: Array<{ feedId: string; sourceLastModified: string | null; lastServiceDate: string | null; expired: boolean }>;
      };
  refresh: RefreshStatus | null;
  sessions: { active: number; max: number };
  problems: string[];
}

/** YYYYMMDD of `ms` in `timeZone`. */
function localDate(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms).replaceAll("-", "");
}

export function health(inp: HealthInputs): Health {
  const { ctx } = inp;
  const now = ctx.now();
  const base = {
    service: "vialo" as const,
    version: PACKAGE_VERSION,
    transport: "streamable-http" as const,
    region: ctx.region.id,
    realtime: inp.realtimeMode,
    refresh: inp.refresh,
    sessions: inp.sessions,
  };
  let services;
  try {
    services = ctx.get();
  } catch {
    return { ...base, status: "unavailable", store: { available: false }, problems: ["no static store has been ingested yet"] };
  }
  const prov = services.store.provenance();
  let ranges: Array<{ feedId: string; lastServiceDate: string | null }> = [];
  try {
    ranges = services.store.feedServiceRanges?.() ?? [];
  } catch {
    ranges = [];
  }
  const today = localDate(now, ctx.region.timezone);
  const feeds = prov.feeds.map((f) => {
    const last = ranges.find((r) => r.feedId === f.feedId)?.lastServiceDate ?? null;
    return { feedId: f.feedId, sourceLastModified: f.sourceLastModified, lastServiceDate: last, expired: last !== null && last < today };
  });
  const ageHours = Math.max(0, Math.round(((now - Date.parse(prov.ingestedAt)) / 3_600_000) * 10) / 10);
  const problems: string[] = [];
  if (ageHours > inp.storeMaxAgeHours) problems.push(`static store is ${ageHours} h old (limit ${inp.storeMaxAgeHours} h)`);
  for (const f of feeds) if (f.expired) problems.push(`timetable of feed '${f.feedId}' ended on ${f.lastServiceDate}`);
  const last = inp.refresh?.lastRun;
  if (last && last.outcome !== "ok" && last.outcome !== "busy") problems.push(`last scheduled refresh: ${last.outcome}`);
  return {
    ...base,
    status: problems.length ? "degraded" : "ok",
    store: { available: true, version: prov.storeVersion, ingestedAt: prov.ingestedAt, ageHours, feeds },
    problems,
  };
}
