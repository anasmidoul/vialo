/**
 * Reads, from an ingested store, the per-stop facts the geographic inventory needs (./geography.ts):
 * the routes serving each boarding point in a service window, how many of its timetable hops have a
 * believable speed (a mis-geocoded stop has none), and whether it is in an integrated fare zone.
 * Also derives each operator's capability from the region config and its measured real-time baseline.
 */
import type Database from "better-sqlite3";
import type { RegionConfig } from "../config/types.js";
import { addDays } from "../core/time.js";
import { compilePattern } from "../fares/engine.js";
import { operatorOf } from "../regions/operator-of.js";
import { haversineM } from "../store/text.js";
import type { StaticStore } from "../store/types.js";
import { MIN_HOP_SECONDS, PLAUSIBLE_ANY_SPEED_M, maxSpeedKmh, type AlertLevel, type OperatorCapability, type StopFacts } from "./geography.js";

export interface StoreFactsInput {
  db: Database.Database;
  activeServices: (serviceDate: string) => Set<number>;
  region: RegionConfig;
  /** First service date of the window (YYYYMMDD) and its length in days. */
  windowStart: string;
  windowDays: number;
}

/** Evidence-based alert quality per configured operator that has an alerts feed (see the region docs). */
export type AlertQuality = Record<string, { level: AlertLevel; note: string }>;

/** A fare area holding more than this share of all stops is a catch-all, not a zone. */
export const CATCH_ALL_AREA_SHARE = 0.9;

const configuredKey = (id: string) => `op:${id}`;
const agencyKey = (agencyId: string) => `agency:${agencyId}`;

export function readStoreFacts(input: StoreFactsInput, alertQuality: AlertQuality): { stops: StopFacts[]; capabilities: OperatorCapability[] } {
  const { db, region } = input;
  const stopRows = db.prepare("SELECT stop_idx, stop_id, lat, lon FROM stops WHERE location_type = 0").all() as Array<{ stop_idx: number; stop_id: string; lat: number | null; lon: number | null }>;
  const maxStop = Math.max(0, ...(db.prepare("SELECT MAX(stop_idx) AS m FROM stops").all() as Array<{ m: number }>).map((r) => r.m)) + 1;
  const lat = new Float64Array(maxStop).fill(NaN);
  const lon = new Float64Array(maxStop).fill(NaN);
  for (const r of db.prepare("SELECT stop_idx, lat, lon FROM stops").iterate() as Iterable<{ stop_idx: number; lat: number | null; lon: number | null }>) {
    lat[r.stop_idx] = r.lat ?? NaN;
    lon[r.stop_idx] = r.lon ?? NaN;
  }

  const routes = db.prepare("SELECT route_idx, route_id, agency_id, route_type FROM routes").all() as Array<{ route_idx: number; route_id: string; agency_id: string; route_type: number }>;
  const routeByIdx = new Map(routes.map((r) => [r.route_idx, r]));
  const routeOperator = new Map<number, string>();
  const capabilities = new Map<string, OperatorCapability>();
  const agencyOfRoute = new Map(routes.map((r) => [r.route_id, r.agency_id]));
  const routeAgency = { getRoute: (id: string) => (agencyOfRoute.has(id) ? { agencyId: agencyOfRoute.get(id)! } : undefined) };
  for (const r of routes) {
    // Same attribution as the planner and the stops module (agency first, then id prefix).
    const op = operatorOf(region, r.route_id, routeAgency as unknown as Pick<StaticStore, "getRoute">);
    const key = op ? configuredKey(op.id) : agencyKey(r.agency_id);
    routeOperator.set(r.route_idx, key);
    if (!capabilities.has(key)) capabilities.set(key, op ? configuredCapability(region, op.id, alertQuality) : unconfiguredCapability(key, r.agency_id));
  }
  const tripRoute = new Map<number, number>();
  for (const t of db.prepare("SELECT trip_idx, route_idx FROM trips").iterate() as Iterable<{ trip_idx: number; route_idx: number }>) tripRoute.set(t.trip_idx, t.route_idx);

  const active = new Set<number>();
  for (let i = 0; i < input.windowDays; i++) for (const s of input.activeServices(addDays(input.windowStart, i))) active.add(s);

  const hops = new Uint32Array(maxStop);
  const plausible = new Uint32Array(maxStop);
  const served = new Map<number, Set<number>>();
  const conn = db.prepare("SELECT service_idx, dep_time, arr_time, dep_stop_idx, arr_stop_idx, trip_idx FROM connections").raw(true);
  for (const row of conn.iterate() as Iterable<[number, number, number, number, number, number]>) {
    const [svc, dep, arr, a, b, trip] = row;
    if (!active.has(svc)) continue;
    const routeIdx = tripRoute.get(trip);
    if (routeIdx === undefined) continue;
    const rt = routeByIdx.get(routeIdx)!.route_type;
    const d = haversineM(lat[a]!, lon[a]!, lat[b]!, lon[b]!);
    // A zero-length time (several stops at the same minute, common on rural routes) is no evidence either way.
    const ok = Number.isFinite(d) && (arr <= dep || d <= PLAUSIBLE_ANY_SPEED_M || (d / Math.max(arr - dep, MIN_HOP_SECONDS)) * 3.6 <= maxSpeedKmh(rt));
    for (const s of [a, b]) {
      hops[s]!++;
      if (ok) plausible[s]!++;
      const set = served.get(s) ?? new Set<number>();
      set.add(routeIdx);
      served.set(s, set);
    }
  }

  // Integrated fares: a fare-zone area used by the fare rules, and a route of a fare network (or a configured
  // fallback). An area holding most of the store's stops is a catch-all ("TJOVE (totes les zones)" holds every
  // ATM stop, Lleida's included), not a zone: it says nothing about where zone fares apply.
  const totalStops = (db.prepare("SELECT COUNT(*) AS n FROM stops").get() as { n: number }).n;
  const zoned = new Set(
    (
      db
        .prepare(
          `SELECT DISTINCT sa.stop_id AS s FROM stop_areas sa
           WHERE sa.area_id IN (SELECT from_area_id FROM fare_leg_rules UNION SELECT to_area_id FROM fare_leg_rules)
             AND sa.area_id IN (SELECT area_id FROM stop_areas GROUP BY area_id HAVING COUNT(*) <= ? * ?)`,
        )
        .all(totalStops, CATCH_ALL_AREA_SHARE) as Array<{ s: string }>
    ).map((r) => r.s),
  );
  const networked = new Set((db.prepare("SELECT route_id FROM route_networks").all() as Array<{ route_id: string }>).map((r) => r.route_id));
  const fallbacks = (region.fares?.matching?.routeNetworkFallbacks ?? []).map((f) => compilePattern(f.routeIdPattern));
  const inNetwork = (routeId: string) => networked.has(routeId) || fallbacks.some((t) => t(routeId));

  const stops: StopFacts[] = stopRows.map((s) => {
    const rs = [...(served.get(s.stop_idx) ?? [])].map((ri) => routeByIdx.get(ri)!).sort((x, y) => (x.route_id < y.route_id ? -1 : 1));
    return {
      stopId: s.stop_id,
      lat: s.lat ?? NaN,
      lon: s.lon ?? NaN,
      routes: rs.map((r) => ({ routeId: r.route_id, routeType: r.route_type, operator: routeOperator.get(r.route_idx)! })),
      hops: hops[s.stop_idx]!,
      plausibleHops: plausible[s.stop_idx]!,
      fareZone: zoned.has(s.stop_id) && rs.some((r) => inNetwork(r.route_id)),
    };
  });
  return { stops, capabilities: [...capabilities.values()] };
}

function configuredCapability(region: RegionConfig, operatorId: string, alertQuality: AlertQuality): OperatorCapability {
  const op = region.operators.find((o) => o.id === operatorId)!;
  const base = region.realtimeCoverageBaseline?.operators.find((b) => b.operatorId === operatorId);
  const feeds = (region.realtimeFeeds ?? []).filter((f) => f.operatorId === operatorId || (op.realtimeFeedIds ?? []).includes(f.id));
  const hasAlerts = feeds.some((f) => f.kind === "alerts");
  const quality = alertQuality[operatorId];
  if (hasAlerts && !quality) throw new Error(`operator '${operatorId}' has an alerts feed but no alert-quality entry: state the evidence`);
  let live: OperatorCapability["live"] = "scheduled-only";
  let liveRouteTypes: OperatorCapability["liveRouteTypes"] = [];
  if ((base?.status === "measured" || base?.status === "verified-trip-level") && feeds.some((f) => f.kind === "trip-updates")) {
    live = "live-trip-updates";
    const byType = (base as { liveShareByRouteType?: Record<string, { rate: number | null }> }).liveShareByRouteType;
    liveRouteTypes = byType ? Object.entries(byType).filter(([, v]) => (v.rate ?? 0) > 0).map(([k]) => Number(k)) : "all";
  } else if (base?.status === "verified-stop-level") {
    live = "live-stop-level-with-user-key";
  }
  return {
    key: configuredKey(operatorId),
    name: op.name,
    operatorId,
    live,
    liveRouteTypes,
    alerts: hasAlerts ? quality!.level : "unavailable",
    note: [
      live === "live-trip-updates"
        ? `Live trip updates (${base!.status === "measured" ? "measured" : "verified"} ${base!.measuredAt?.slice(0, 10) ?? "?"}${Array.isArray(liveRouteTypes) ? `; route types with live data: ${liveRouteTypes.join(", ") || "none"}` : ""}).`
        : live === "live-stop-level-with-user-key"
          ? `Stop-level live arrivals only, with the user's own API key (verified ${base!.measuredAt?.slice(0, 10) ?? "?"}).`
          : `Timetable only: ${op.noRealtimeReason ?? "no verified live source."}`,
      hasAlerts ? `Alerts: ${quality!.note}` : "No alert feed.",
    ].join(" "),
  };
}

/**
 * An agency without a configured operator is named by its agency id, not by the feed's agency name:
 * the inventory is published (docs/coverage/), and some agency names in the ATM feed are the names of
 * private individuals (sole-trader licence holders). The server itself still shows names at runtime.
 */
function unconfiguredCapability(key: string, agencyId: string): OperatorCapability {
  return { key, name: agencyId, operatorId: null, live: "scheduled-only", liveRouteTypes: [], alerts: "unavailable", note: "Timetable only (no live source configured for this agency)." };
}
