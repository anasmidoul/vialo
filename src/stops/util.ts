/** Small helpers shared by the stops module. No module-level mutable state (location privacy). */
import type { OperatorConfig, RegionConfig } from "../config/types.js";
import { toLocal } from "../core/time.js";
import { operatorOf as sharedOperatorOf } from "../regions/operator-of.js";
import type { RealtimeProvenance } from "../core/types.js";
import type { LocalizedText } from "../realtime/types.js";
import { describeExpired, expiredTimetables, type ExpiredTimetable } from "../store/index.js";
import { thinServiceAt, type ThinServiceNote, type TimetableGapNote } from "../store/gaps.js";
import { compileVocabulary, isGenericToken, nameTokens, normalizeName, type CompiledVocabulary } from "../store/text.js";
import type { RouteRow, StaticStore, StopRow } from "../store/types.js";
import type { LocationRefusal, TransitMode } from "./types.js";

/** Delegates to the shared helper (agency_id first when `store` is given, then longest id prefix). */
export function operatorOf(region: RegionConfig, id: string, store?: StaticStore | null): OperatorConfig | null {
  return sharedOperatorOf(region, id, store);
}

/** The operator of a station's entrances when they come from an access-data feed (stopAccess "expose"), e.g. Metro at a bus interchange; null otherwise. */
export function entranceOperator(region: RegionConfig, store: StaticStore, stationId: string): OperatorConfig | null {
  const exposing = new Set((region.staticFeeds ?? []).filter((f) => f.stopAccess === "expose").map((f) => f.id));
  const e = exposing.size ? store.childStops(stationId).find((c) => c.locationType === 2 && exposing.has(c.feedId)) : undefined;
  return e ? operatorOf(region, e.stopId, store) : null;
}

/**
 * A board line filter's match: the line itself, and for a name ending in a digit its lettered variants (C4: C4a,
 * C4b; R2: R2N, R2S). Never another number: 24 is not N24 or 240.
 */
export function lineMatches(want: string, shortName: string | null): boolean {
  const w = want.trim().toUpperCase();
  const s = (shortName ?? "").trim().toUpperCase();
  return s === w || (/\d$/.test(w) && s.startsWith(w) && /^[A-Z]+$/.test(s.slice(w.length)));
}

/**
 * The routes a board line filter takes: the line itself, and its lettered variants (lineMatches) of an agency that runs
 * the line or runs it only as two or more variants (TMB's metro L9 is L9N and L9S, while another company has an L9), so
 * another company's lone "L4E" is not taken for "L4". When no route anywhere has the asked name (Madrid has C8a and
 * C8b, no C8), every variant is taken.
 */
export function lineFilterOf(store: Pick<StaticStore, "routesByNameStart">, want: string): (r: Pick<RouteRow, "shortName" | "agencyId"> | undefined) => boolean {
  const w = want.trim().toUpperCase();
  const nameOf = (r: Pick<RouteRow, "shortName">) => (r.shortName ?? "").trim().toUpperCase();
  const names = new Map<string, Set<string>>();
  for (const r of store.routesByNameStart?.(w) ?? []) {
    if (lineMatches(w, r.shortName)) names.set(r.agencyId, (names.get(r.agencyId) ?? new Set()).add(nameOf(r)));
  }
  const named = [...names.values()].some((n) => n.has(w));
  return (r) => {
    if (!r || !lineMatches(w, r.shortName)) return false;
    const own = names.get(r.agencyId);
    return nameOf(r) === w || !named || (own !== undefined && (own.has(w) || own.size > 1));
  };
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

/**
 * "TMB" from "Transports Metropolitans de Barcelona (TMB: metro + bus)", "FGC" from "… (FGC)", "AMB" from "AMB metropolitan
 * buses", "Metro Ligero" from "… (Metro Ligero: ML1–ML4)" (capitalised words before a colon).
 */
export const shortOp = (name: string): string => /\(([A-Z][\w]*(?: [A-Z][\w]*)*)[):]/.exec(name)?.[1] ?? name.split(" ")[0]!;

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

/**
 * Records of OTHER publishers with the same stop code that are the same pole: Catalan publishers share
 * stop-code registries (AMB/TMB, the Generalitat buses and the private operators), so one pole appears
 * once per publisher (e.g. AMB_000286 with N24 and TMB_2.286.693860 with 22, 24, V17). Codes also come
 * from separate registries (municipal buses), so an equal code alone is not proof: the records must be
 * within SAME_POLE_EXACT_M, or within SAME_POLE_M with names that agree. On the 2026-12-15 store this
 * keeps 5 675 of the 5 733 same-code pairs within 30 m; the other 58 stay separate stops (asked, not merged).
 * Plain stops only: stations and their platforms are never merged. Exact code equality ("0370" ≠ "370").
 */
export const SAME_POLE_M = 30;
export const SAME_POLE_EXACT_M = 10;
export const publisher = (stopId: string) => stopId.split("_")[0]!;
/** Same normalized name, or a significant word in common (not generic, not a bare number). */
function namesAgree(a: string, b: string, vocab: CompiledVocabulary): boolean {
  if (normalizeName(a, vocab) === normalizeName(b, vocab)) return true;
  const sig = (n: string) => nameTokens(n, vocab).filter((t) => t.length > 1 && !/^\d+$/.test(t) && !isGenericToken(t, vocab));
  const mine = new Set(sig(a));
  return sig(b).some((t) => mine.has(t));
}

export function samePole(region: Pick<RegionConfig, "stopNameVocabulary">, store: StaticStore, stop: StopRow): StopRow[] {
  if (!stop.stopCode || stop.parentStation || stop.locationType !== 0) return [];
  return store.findStopsByCode(stop.stopCode).filter((s) => {
    if (s.locationType !== 0 || s.parentStation || publisher(s.stopId) === publisher(stop.stopId)) return false;
    const d = haversineM(stop.lat, stop.lon, s.lat, s.lon);
    return d <= SAME_POLE_EXACT_M || (d <= SAME_POLE_M && namesAgree(stop.name, s.name, compileVocabulary(region.stopNameVocabulary)));
  });
}

/** The stop, its platforms, and the same pole as published by other operators (samePole). */
export function stopFamily(region: Pick<RegionConfig, "stopNameVocabulary">, store: StaticStore, stop: StopRow): string[] {
  const own = (s: StopRow) => [s.stopId, ...store.childStops(s.stopId).map((c) => c.stopId)];
  return [...own(stop), ...samePole(region, store, stop).flatMap(own)];
}

export function sortLines(routes: RouteRow[]): RouteRow[] {
  return [...routes].sort((a, b) => (a.shortName ?? "").localeCompare(b.shortName ?? "", "en", { numeric: true }));
}

export function fmtDelay(s: number): string {
  if (s === 0) return "on time per feed";
  const a = Math.abs(s);
  return `${s > 0 ? "+" : "−"}${a < 60 ? `${a} s` : `${Math.round(a / 60)} min`}`;
}

export const outsideRegion = ({ bbox: [minLon, minLat, maxLon, maxLat] }: Pick<RegionConfig, "bbox">, lat: number, lon: number): boolean =>
  lat < minLat || lat > maxLat || lon < minLon || lon > maxLon;
export const outsideText = (coverageName: string): string => `The location is outside the area this server covers (${coverageName}); no stops or alerts are known there.`;

/**
 * One-shot location gate. Coordinates are used for this call only: never stored, logged or echoed.
 * Returns a refusal (structured, not thrown) or null when the location may be used.
 */
export function checkLocation(
  region: RegionConfig,
  args: { lat?: number; lon?: number; consent?: boolean },
  coverageName = region.name,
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
  if (outsideRegion(region, args.lat, args.lon)) return refuse("out-of-region", outsideText(coverageName));
  return null;
}

/**
 * Operators of a stop: those running a line at it (or its platforms), by route agency when the
 * region configures `agencyIds`; the stop id's prefix only when no line serves it. Works for
 * operators with no or shared (`""`) id prefixes.
 */
export function stopOperatorIds(region: RegionConfig, store: StaticStore, stop: StopRow): Set<string> {
  const ids = new Set<string>();
  for (const r of store.routesServingStops(stopFamily(region, store, stop))) {
    const op = operatorOf(region, r.routeId, store);
    if (op) ids.add(op.id);
  }
  if (ids.size === 0) {
    const op = operatorOf(region, stop.stopId, store);
    if (op) ids.add(op.id);
  }
  // A station listed by an access-data feed (e.g. a Metro interchange est_90_…, which no operator prefix covers)
  // belongs to the operator of its entrances too, as in service_alerts. Only regions with such a feed (Madrid).
  const viaEntrances = entranceOperator(region, store, stop.parentStation ?? stop.stopId);
  if (viaEntrances) ids.add(viaEntrances.id);
  return ids;
}

/** Expired timetables of these operators on `date` (YYYYMMDD). */
export function expiredFor(region: RegionConfig, store: StaticStore, opIds: Iterable<string>, date: string): ExpiredTimetable[] {
  const wanted = new Set(opIds);
  return expiredTimetables(store, region, date).filter((e) => wanted.has(e.operatorId));
}

/** Expired-timetable sentence (English) for these operators on `now`'s local date, or null. */
export function expiredNote(region: RegionConfig, store: StaticStore, opIds: Iterable<string>, now: number): string | null {
  const date = toLocal(now, region.timezone).date;
  return describeExpired(expiredFor(region, store, opIds, date), date);
}

/** Days the published timetable cannot be taken at its word (store/gaps.ts), except for lines whose timetable ended or lapsed. */
export function thinServiceNotes(
  region: { operators: Array<Pick<OperatorConfig, "id" | "staticIdPrefixes" | "agencyIds">>; staticFeeds?: Parameters<typeof thinServiceAt>[1] },
  store: StaticStore,
  routes: Iterable<RouteRow>,
  date: string,
  expired: ExpiredTimetable[],
  gaps: TimetableGapNote[] = [],
): ThinServiceNote[] {
  const ended = (r: RouteRow) => expired.some((e) => e.operatorId === sharedOperatorOf(region, r.routeId, store)?.id && (!e.routes || e.routes.includes(r.shortName || r.routeId)));
  return thinServiceAt(store, region.staticFeeds, [...routes].filter((r) => !ended(r)), date, new Set(gaps.flatMap((g) => g.lines)));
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
