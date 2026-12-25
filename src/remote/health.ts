/**
 * GET /health: operational status for load balancers and operators, separate from the MCP endpoint.
 * Public by design, so it carries no secrets, paths or client data: store version and ages, the
 * timetable horizon per static feed, the refresh schedule's outcome and the session count. It never
 * fetches a real-time feed (per-operator live status is what the coverage_report tool is for).
 *
 * status: "ok"; "degraded" (store older than the max age, a timetable past its last service date, or
 * the last refresh failed); "unavailable" (no store ingested yet: HTTP 503).
 * warnings: timetables ending within TIMETABLE_WARNING_DAYS. They change neither the status nor the HTTP code: the
 * monitor workflow reads them in a step of its own.
 */
import type { ToolContext } from "../mcp/context.js";
import { RegionRouter } from "../mcp/router.js";
import { PACKAGE_VERSION } from "../mcp/server.js";
import type { RefreshStatus } from "./refresh.js";

/** A feed whose last service date is this many days away or fewer is a warning (one week to publish a new file). */
export const TIMETABLE_WARNING_DAYS = 7;

export interface HealthInputs {
  ctx: ToolContext;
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
        feeds: Array<{ feedId: string; sourceLastModified: string | null; lastServiceDate: string | null; expired: boolean; daysLeft: number | null }>;
      };
  refresh: RefreshStatus | null;
  sessions: { active: number; max: number };
  problems: string[];
  /** Timetables ending within TIMETABLE_WARNING_DAYS (status unchanged). */
  warnings: string[];
  /** Several regions in one process: each region's own status (the top level is the default region's, worst status overall). */
  regions?: Array<Pick<Health, "region" | "status" | "store" | "problems" | "warnings">>;
}

/** YYYYMMDD of `ms` in `timeZone`. */
function localDate(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms).replaceAll("-", "");
}

export function health(inp: HealthInputs): Health {
  if (!(inp.ctx instanceof RegionRouter)) return regionHealth(inp);
  const per = inp.ctx.contexts.map((ctx) => regionHealth({ ...inp, ctx }));
  const first = per[0]!;
  // The default region decides "unavailable" (503); another region without a store is a problem, not an outage.
  const status = first.status === "unavailable" ? "unavailable" : per.some((h) => h.status !== "ok") ? "degraded" : "ok";
  return {
    ...first,
    status,
    problems: per.flatMap((h) => h.problems.map((p) => `${h.region}: ${p}`)),
    warnings: per.flatMap((h) => h.warnings.map((w) => `${h.region}: ${w}`)),
    regions: per.map(({ region, status, store, problems, warnings }) => ({ region, status, store, problems, warnings })),
  };
}

function regionHealth(inp: HealthInputs): Health {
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
    return { ...base, status: "unavailable", store: { available: false }, problems: ["no static store has been ingested yet"], warnings: [] };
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
    return { feedId: f.feedId, sourceLastModified: f.sourceLastModified, lastServiceDate: last, expired: last !== null && last < today, daysLeft: last === null ? null : daysBetween(today, last) };
  });
  const ageHours = Math.max(0, Math.round(((now - Date.parse(prov.ingestedAt)) / 3_600_000) * 10) / 10);
  const problems: string[] = [];
  if (ageHours > inp.storeMaxAgeHours) problems.push(`static store is ${ageHours} h old (limit ${inp.storeMaxAgeHours} h)`);
  for (const f of feeds) if (f.expired) problems.push(`timetable of feed '${f.feedId}' ended on ${f.lastServiceDate}`);
  const warnings = feeds
    .filter((f) => f.daysLeft !== null && f.daysLeft >= 0 && f.daysLeft <= TIMETABLE_WARNING_DAYS)
    .map((f) => `timetable of feed '${f.feedId}' ends on ${f.lastServiceDate} (${f.daysLeft} day(s) left)`);
  const last = inp.refresh?.lastRun;
  if (last && last.outcome !== "ok" && last.outcome !== "busy") problems.push(`last scheduled refresh: ${last.outcome}`);
  return {
    ...base,
    status: problems.length ? "degraded" : "ok",
    store: { available: true, version: prov.storeVersion, ingestedAt: prov.ingestedAt, ageHours, feeds },
    problems,
    warnings,
  };
}

/** Whole days from YYYYMMDD `from` to `to` (negative when `to` is earlier). */
function daysBetween(from: string, to: string): number {
  const utc = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}
