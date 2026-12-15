/** Small helpers shared by the stops module. No module-level mutable state (location privacy). */
import type { OperatorConfig, RegionConfig } from "../config/types.js";
import { toLocal } from "../core/time.js";
import { operatorOf as sharedOperatorOf } from "../regions/operator-of.js";
import type { RealtimeProvenance } from "../core/types.js";
import type { LocalizedText } from "../realtime/types.js";
import { describeExpired, expiredTimetables } from "../store/index.js";
import type { RouteRow, StaticStore, StopRow } from "../store/types.js";
import type { LocationRefusal, TransitMode } from "./types.js";

/** Delegates to the shared helper (agency_id first when `store` is given, then longest id prefix). */
export function operatorOf(region: RegionConfig, id: string, store?: StaticStore | null): OperatorConfig | null {
  return sharedOperatorOf(region, id, store);
}

/** GTFS route_type (basic + extended) → mode. */
export function modeOf(routeType: number): TransitMode {
  const basic: Record<number, TransitMode> = {
    0: "tram", 1: "metro", 2: "rail", 3: "bus", 4: "ferry", 5: "cable-tram", 6: "aerial-lift", 7: "funicular", 11: "trolleybus", 12: "monorail",
  };
  if (basic[routeType]) return basic[routeType];
  if (routeType >= 100 && routeType < 200) return "rail";
  if (routeType >= 400 && routeType < 500) return "metro";
  if (routeType >= 700 && routeType < 800) return "bus";
  if (routeType >= 900 && routeType < 1000) return "tram";
  if (routeType === 1400) return "funicular";
  return "other";
}

/** "TMB" from "Transports Metropolitans de Barcelona (TMB: metro + bus)", "FGC" from "… (FGC)", "AMB" from "AMB metropolitan buses". */
export const shortOp = (name: string): string => /\(([A-Z][\w]*)[):]/.exec(name)?.[1] ?? name.split(" ")[0]!;

/** Collapse Renfe's space padding in names. */
export const clean = (s: string | null): string | null => (s === null ? null : s.replace(/\s+/g, " ").replace(/ -/g, " - ").trim());

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const r = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(r(lat2 - lat1) / 2) ** 2 + Math.cos(r(lat1)) * Math.cos(r(lat2)) * Math.sin(r(lon2 - lon1) / 2) ** 2;
  return 2 * 6_371_000 * Math.asin(Math.sqrt(a));
}

/** Epoch seconds → ISO-8601 with the region's UTC offset, plus local HH:MM. */
export function localTime(epoch: number, tz: string): { iso: string; hhmm: string } {
  const { date, seconds } = toLocal(epoch, tz);
  const offsetMin = Math.round(
    (Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8)) / 1000 + seconds - epoch) / 60,
  );
  const p = (n: number) => String(Math.floor(n)).padStart(2, "0");
  const hhmm = `${p(seconds / 3600)}:${p((seconds % 3600) / 60)}`;
  const sign = offsetMin < 0 ? "-" : "+";
  const off = `${sign}${p(Math.abs(offsetMin) / 60)}:${p(Math.abs(offsetMin) % 60)}`;
  return { iso: `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${hhmm}:${p(seconds % 60)}${off}`, hhmm };
}

/** Text in the first preferred language present (region.languages), then unspecified (""), then any. */
export function pickText(t: LocalizedText, languages: readonly string[]): { text: string | null; lang: string | null } {
  for (const l of [...languages, ""]) if (t[l]) return { text: t[l]!, lang: l || null };
  const k = Object.keys(t).find((x) => t[x]);
  return k ? { text: t[k]!, lang: k } : { text: null, lang: null };
}

/** A stop plus its children (platforms) if it is a station. */
/**
 * Stops of OTHER publishers with the same stop code this close are the same pole: Catalan publishers
 * share stop-code registries (AMB/TMB, the Generalitat buses and the private operators), so one pole
 * appears once per publisher (e.g. AMB_000286 with N24 and TMB_2.286.693860 with 22, 24, V17).
 * Measured on the 2026-12-15 store: 5 733 same-code pairs within 30 m, every one the same pole.
 */
export const SAME_POLE_M = 30;
const publisher = (stopId: string) => stopId.split("_")[0];

/** The other publishers' records of this pole (same code, ≤ SAME_POLE_M, plain stops only — never stations). */
export function samePole(store: StaticStore, stop: StopRow): StopRow[] {
  if (!stop.stopCode || stop.parentStation || stop.locationType !== 0) return [];
  return store
    .findStopsByCode(stop.stopCode)
    .filter((s) => s.locationType === 0 && !s.parentStation && publisher(s.stopId) !== publisher(stop.stopId) && haversineM(stop.lat, stop.lon, s.lat, s.lon) <= SAME_POLE_M);
}

/** The stop, its platforms, and the same pole as published by other operators (samePole). */
export function stopFamily(store: StaticStore, stop: StopRow): string[] {
  const own = (s: StopRow) => [s.stopId, ...store.childStops(s.stopId).map((c) => c.stopId)];
  return [...own(stop), ...samePole(store, stop).flatMap(own)];
}

export function sortLines(routes: RouteRow[]): RouteRow[] {
  return [...routes].sort((a, b) => (a.shortName ?? "").localeCompare(b.shortName ?? "", "en", { numeric: true }));
}

export function fmtDelay(s: number): string {
  if (s === 0) return "on time per feed";
  const a = Math.abs(s);
  return `${s > 0 ? "+" : "−"}${a < 60 ? `${a} s` : `${Math.round(a / 60)} min`}`;
}

/**
 * One-shot location gate. Coordinates are used for this call only: never stored, logged or echoed.
 * Returns a refusal (structured, not thrown) or null when the location may be used.
 */
export function checkLocation(
  region: RegionConfig,
  args: { lat?: number; lon?: number; consent?: boolean },
): LocationRefusal | null {
  const alternatives = [
    "Give a place or stop name (resolve_stop with a name).",
    "Give a stop code from the stop sign (resolve_stop, optionally with operator_id).",
  ];
  const refuse = (status: LocationRefusal["status"], message: string): LocationRefusal => ({
    status,
    message,
    alternatives,
    summary: `${message} ${alternatives.join(" Or: ")}`,
  });
  if (args.consent !== true || args.lat === undefined || args.lon === undefined) {
    return refuse(
      "location-permission-required",
      "No user-authorized location was provided. Location is only used when the rider explicitly shares it for this one request (consent: true with lat/lon); it is never stored.",
    );
  }
  if (!Number.isFinite(args.lat) || !Number.isFinite(args.lon) || Math.abs(args.lat) > 90 || Math.abs(args.lon) > 180) {
    return refuse("invalid-location", "The coordinates are not a valid latitude/longitude.");
  }
  const [minLon, minLat, maxLon, maxLat] = region.bbox;
  if (args.lat < minLat || args.lat > maxLat || args.lon < minLon || args.lon > maxLon) {
    return refuse("out-of-region", `The location is outside the area this server covers (${region.name}); no stops or alerts are known there.`);
  }
  return null;
}

/**
 * Operators of a stop: those running a line at it (or its platforms), by route agency when the
 * region configures `agencyIds`; the stop id's prefix only when no line serves it. Works for
 * operators with no or shared (`""`) id prefixes.
 */
export function stopOperatorIds(region: RegionConfig, store: StaticStore, stop: StopRow): Set<string> {
  const ids = new Set<string>();
  for (const r of store.routesServingStops(stopFamily(store, stop))) {
    const op = operatorOf(region, r.routeId, store);
    if (op) ids.add(op.id);
  }
  if (ids.size === 0) {
    const op = operatorOf(region, stop.stopId, store);
    if (op) ids.add(op.id);
  }
  return ids;
}

/** Expired-timetable sentence for these operators on `now`'s local date, or null. */
export function expiredNote(region: RegionConfig, store: StaticStore, opIds: Iterable<string>, now: number): string | null {
  const date = toLocal(now, region.timezone).date;
  const wanted = new Set(opIds);
  return describeExpired(expiredTimetables(store, region, date).filter((e) => wanted.has(e.operatorId)), date);
}

/** True when any real-time feed of this operator is served from recorded snapshots (replay mode). */
export function isReplay(region: RegionConfig, opId: string): boolean {
  const op = region.operators.find((o) => o.id === opId);
  return region.realtimeFeeds.some((f) => f.replayActive && (f.operatorId === opId || op?.realtimeFeedIds.includes(f.id)));
}

export const REPLAY_LABEL = "[REPLAY of recorded snapshot — not current data]";

/** perOperator key for lines whose agency no configured operator owns (e.g. intercity buses). */
export const UNCONFIGURED = "unconfigured";

/** Names of the agencies of `routes` that no configured operator owns. */
export function unconfiguredAgencies(region: RegionConfig, store: StaticStore, routes: RouteRow[]): string[] {
  return [...new Set(routes.filter((r) => !operatorOf(region, r.routeId, store)).map((r) => r.agencyName || r.agencyId))].sort();
}

/** Display name for the group of unconfigured agencies. */
export const unconfiguredName = (agencies: string[]) => `Other operators (${agencies.join(", ") || "unknown agency"}) — timetable only`;

/** Age of a live snapshot for summary text: the source's own age when it is timestamped, else the time since this server fetched it. */
export function freshness(p: RealtimeProvenance | null, now: number): string | null {
  if (!p) return null;
  return p.ageSeconds !== null ? `${p.ageSeconds} s old` : `fetched ${Math.max(0, Math.round(now - Date.parse(p.fetchedAt) / 1000))} s ago`;
}
