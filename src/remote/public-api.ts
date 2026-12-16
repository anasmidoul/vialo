/**
 * Public read-only JSON for the website (national map, train search, station search), served only by
 * regions with numbered trains (RegionConfig.trains). Every response is built from the same cached
 * feeds as the MCP tools and carries CDN cache headers (s-maxage), so viewers poll the CDN, not the
 * function: one upstream fetch per feed TTL whatever the audience. No cookies, no credentials,
 * no personal data: `Access-Control-Allow-Origin: *` is safe here.
 *
 *   GET /trains/live.json                  running trains (compact), feed status, credits
 *   GET /trains/network.json               stations and timetable segments (map background)
 *   GET /trains/status.json?number=&date=&lang=   one train (train_status)
 *   GET /stations.json?q=                  station search (resolve_stop)
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { RegionConfig } from "../config/types.js";
import type { AppContext } from "../mcp/context.js";
import { resolveStop } from "../stops/resolve.js";
import { sameStationIds } from "../stops/places.js";
import { stopsDeps } from "../mcp/tools/stops.js";
import { TrainService } from "../trains/service.js";
import type { TrainSnapshot, TrainView } from "../trains/types.js";
import type { StaticStore } from "../store/types.js";

export const PUBLIC_PATHS = ["/trains/live.json", "/trains/network.json", "/trains/status.json", "/stations.json"] as const;

const LIVE_MAX_AGE_S = 20;

function json(res: ServerResponse, status: number, body: unknown, maxAgeS: number): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*",
    // Browsers revalidate; the CDN serves one copy for maxAge and a stale one while it refreshes.
    "Cache-Control": status === 200 ? `public, max-age=0, s-maxage=${maxAgeS}, stale-while-revalidate=${maxAgeS * 2}` : "no-store",
  });
  res.end(JSON.stringify(body));
}

/** Compact map row of a train (no stops). */
export function mapRow(t: TrainView) {
  return {
    key: t.key,
    op: t.operatorId,
    n: t.trainNumber,
    product: t.product,
    cat: t.category,
    line: t.line,
    from: t.origin.name,
    to: t.destination.name,
    state: t.state,
    delay: t.delaySeconds,
    delayLabel: t.delayLabel,
    next: t.nextStop ? { name: t.nextStop.name, sched: t.nextStop.scheduledArrival, est: t.nextStop.estimatedArrival, label: t.nextStop.label } : null,
    pos: t.position
      ? {
          lat: Math.round(t.position.lat * 1e5) / 1e5,
          lon: Math.round(t.position.lon * 1e5) / 1e5,
          cls: t.position.class,
          label: t.position.label,
          src: t.position.source,
          at: t.position.reportedAt,
          age: t.position.ageSeconds,
          others: t.position.otherReports.length,
        }
      : null,
  };
}

/** The map payload: running trains only (with a position or not), plus counts and feed status. */
export function livePayload(snap: TrainSnapshot, credits: Array<{ text: string; url: string | null }>) {
  return {
    generatedAt: snap.generatedAt,
    region: snap.regionId,
    counts: snap.counts,
    disclaimer: snap.disclaimer,
    credits,
    feeds: snap.feeds.map((f) => ({
      operatorId: f.operatorId,
      tripUpdates: { coverage: f.tripUpdates.coverage, reason: f.tripUpdates.reason },
      vehiclePositions: { coverage: f.vehiclePositions.coverage, reason: f.vehiclePositions.reason },
      feedTimes: f.provenance.map((p) => ({ feedId: p.feedId, feedTimestamp: p.feedTimestamp, ageSeconds: p.ageSeconds })),
      corrections: f.corrections,
      unmatchedTripUpdates: f.unmatchedTripUpdates,
      unmatchedVehiclePositions: f.unmatchedVehiclePositions,
      leftoverEntries: f.leftoverEntries,
    })),
    trains: snap.trains.filter((t) => t.state === "running").map(mapRow),
  };
}

const networks = new WeakMap<object, unknown>();

/** Stations (one per register code where known) and distinct timetable segments, per feed; memoized per store. */
export function networkPayload(region: RegionConfig, store: StaticStore, credits: Array<{ text: string; url: string | null }>) {
  const hit = networks.get(store);
  if (hit) return hit;
  const segs = store.distinctSegments?.() ?? [];
  const stopIds = new Set(segs.flatMap(([a, b]) => [a, b]));
  const index = new Map<string, number>();
  const stations: Array<{ id: string; name: string; lat: number; lon: number }> = [];
  const canonical = new Map<string, string>();
  for (const id of [...stopIds].sort()) {
    if (canonical.has(id)) continue;
    const s = store.getStop(id);
    if (!s || !Number.isFinite(s.lat) || !Number.isFinite(s.lon)) continue;
    for (const twin of sameStationIds(region, store, id)) canonical.set(twin, id);
    canonical.set(id, id);
    index.set(id, stations.length);
    stations.push({ id, name: s.name, lat: Math.round(s.lat * 1e5) / 1e5, lon: Math.round(s.lon * 1e5) / 1e5 });
  }
  const feeds = new Map<string, Set<string>>();
  for (const [a, b, feed] of segs) {
    const i = index.get(canonical.get(a) ?? a);
    const j = index.get(canonical.get(b) ?? b);
    if (i === undefined || j === undefined || i === j) continue;
    const set = feeds.get(feed) ?? new Set<string>();
    set.add(i < j ? `${i},${j}` : `${j},${i}`);
    feeds.set(feed, set);
  }
  const body = {
    region: store.regionId,
    storeVersion: store.provenance().storeVersion,
    credits,
    stations,
    segments: Object.fromEntries([...feeds].map(([f, set]) => [f, [...set].map((k) => k.split(",").map(Number))])),
  };
  networks.set(store, body);
  return body;
}

/** Serve a public path; false when the path is not one of them (or the region has no trains). */
export async function handlePublic(ctx: AppContext, req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://x");
  if (!(PUBLIC_PATHS as readonly string[]).includes(url.pathname) || !ctx.region.trains) return false;
  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" });
    res.end();
    return true;
  }
  if (req.method !== "GET" && req.method !== "HEAD") {
    json(res, 405, { error: "method-not-allowed" }, 0);
    return true;
  }
  if (!ctx.hasStore()) {
    json(res, 503, { error: "no-store", message: "The timetable has not been ingested." }, 0);
    return true;
  }
  await ctx.runLeased(async () => {
    const s = ctx.get();
    const credits = (s.region.attribution ?? []).map((a) => ({ text: a.text, url: a.url }));
    const svc = new TrainService(s.region, s.store, s.realtime, s.now);
    if (url.pathname === "/trains/live.json") return json(res, 200, livePayload(await svc.snapshot(), credits), LIVE_MAX_AGE_S);
    if (url.pathname === "/trains/network.json") return json(res, 200, networkPayload(s.region, s.store, credits), 6 * 3600);
    if (url.pathname === "/trains/status.json") {
      const number = (url.searchParams.get("number") ?? "").trim();
      const date = (url.searchParams.get("date") ?? "").replace(/-/g, "");
      if (!/^[A-Za-z0-9]{1,12}$/.test(number) || (date && !/^\d{8}$/.test(date))) return json(res, 400, { error: "bad-input", message: "number: 1–12 letters/digits; date: YYYY-MM-DD" }, 0);
      const lang = (url.searchParams.get("lang") ?? "").slice(0, 8);
      const r = await svc.status({ trainNumber: number, ...(date ? { date } : {}), ...(lang ? { language: lang } : {}) });
      return json(res, 200, { ...r, credits }, LIVE_MAX_AGE_S);
    }
    const q = (url.searchParams.get("q") ?? "").trim().slice(0, 120);
    if (!q) return json(res, 400, { error: "bad-input", message: "q is required" }, 0);
    const r = resolveStop(stopsDeps(ctx), { query: q });
    return json(
      res,
      200,
      {
        status: r.status,
        message: r.message,
        searchedAs: r.searchedAs ?? null,
        candidates: [...r.candidates, ...r.suggestions].slice(0, 10).map((c) => ({
          stopId: c.stopId,
          name: c.name,
          lat: c.lat,
          lon: c.lon,
          suggestion: !r.candidates.includes(c),
          operators: c.operatorStops.map((o) => ({ stopId: o.stopId, operator: o.operatorName, lines: o.lines })),
        })),
        placeGroups: r.placeGroups ?? [],
        credits,
      },
      3600,
    );
  });
  return true;
}
