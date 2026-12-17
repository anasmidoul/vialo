/**
 * Entity resolution: real-time ids → static ids, driven ONLY by the operator's ResolutionConfig
 * (no operator ids here). Fails safe: anything not provably matched resolves to null, with a
 * counted reason. A trip is resolved only if it exists in the store AND its service is active on
 * the (feed or inferred) start date.
 */
import type { ResolutionConfig } from "../config/types.js";
import { addDays, serviceTimeToEpoch, toLocal } from "../core/time.js";
import type { StaticStore, StopTimeRow, TripRow } from "../store/types.js";
import type { ResolutionStats } from "./types.js";

export type TripResolution =
  | {
      ok: true;
      trip: TripRow;
      startDate: string;
      startDateSource: "feed" | "inferred";
      stopTimes: StopTimeRow[];
      /** Matched by train number and service day: the feed's id is from another day's static file (datedTripId). */
      matchedBy?: "train-number";
    }
  | { ok: false; reason: string };

export interface TimeHint {
  /** A predicted absolute time (epoch s) at a static stop id, for start-date disambiguation. */
  stopId: string | null;
  stopSequence: number | null;
  time: number;
}

function compile(pattern: string | null | undefined): RegExp | null {
  if (!pattern) return null;
  return new RegExp(pattern);
}

export class EntityResolver {
  private readonly tripScope: RegExp | null;
  private readonly routeScope: RegExp | null;
  private readonly stopCache = new Map<string, string | null>();
  private readonly stopTimesCache = new Map<string, StopTimeRow[]>();
  private datedId: RegExp | null = null;

  constructor(
    private readonly store: StaticStore,
    readonly config: ResolutionConfig | null,
    private readonly timezone: string,
    /**
     * Does a static stop belong to this operator? (used to restrict stop_code matches; codes repeat
     * across operators). null = no restriction.
     */
    private readonly stopBelongsToOperator: ((stopId: string) => boolean) | null = null,
    /** Region bbox [minLon, minLat, maxLon, maxLat], used to scope stop-only selectors. */
    private readonly bbox: [number, number, number, number] | null = null,
  ) {
    this.tripScope = compile(config?.rtScope?.tripIdPattern);
    this.routeScope = compile(config?.rtScope?.routeIdPattern);
  }

  get hasScope(): boolean {
    return !!this.config?.rtScope;
  }

  tripInScope(rtTripId: string | null): boolean {
    if (!this.tripScope || rtTripId === null) return true;
    return this.tripScope.test(rtTripId);
  }

  routeInScope(rtRouteId: string | null): boolean {
    if (!this.routeScope || rtRouteId === null) return true;
    return this.routeScope.test(rtRouteId);
  }

  get stopOnlyOutsideStoreIsOutOfScope(): boolean {
    return this.config?.rtScope?.stopOnlyOutsideStoreIsOutOfScope ?? false;
  }

  /** True if a STATIC stop lies inside the region bbox (true when no bbox is configured). */
  stopInRegion(staticStopId: string): boolean {
    if (!this.bbox) return true;
    const st = this.store.getStop(staticStopId);
    if (!st) return false;
    const [minLon, minLat, maxLon, maxLat] = this.bbox;
    return st.lon >= minLon && st.lon <= maxLon && st.lat >= minLat && st.lat <= maxLat;
  }

  /**
   * Fallback match for a stop-time update whose RT stop is not in the trip's stop_times: the RT stop
   * and exactly one scheduled stop share a parent station (a platform change, e.g. FGC PE3 vs PE4).
   */
  matchByParentStation(stopTimes: StopTimeRow[], staticStopId: string | null): StopTimeRow | null {
    if (staticStopId === null) return null;
    const parent = this.store.getStop(staticStopId)?.parentStation ?? null;
    if (parent === null) return null;
    const hits = stopTimes.filter((st) => st.stopId !== staticStopId && this.store.getStop(st.stopId)?.parentStation === parent);
    return hits.length === 1 ? hits[0]! : null;
  }

  resolveStop(rtStopId: string | null): string | null {
    if (rtStopId === null || !this.config) return null;
    const hit = this.stopCache.get(rtStopId);
    if (hit !== undefined) return hit;
    let out: string | null = null;
    if (this.config.stopMatchByCode) {
      const rows = this.store
        .findStopsByCode(rtStopId)
        .filter((s) => this.stopBelongsToOperator === null || this.stopBelongsToOperator(s.stopId));
      // Exactly one match or nothing: never pick among candidates.
      out = rows.length === 1 ? rows[0]!.stopId : null;
    } else if (this.config.stopIdPrefix !== null) {
      const id = this.config.stopIdPrefix + rtStopId;
      out = this.store.getStop(id) ? id : null;
    }
    this.stopCache.set(rtStopId, out);
    return out;
  }

  resolveRoute(rtRouteId: string | null): string | null {
    const prefix = this.config?.routeIdPrefix;
    if (rtRouteId === null || prefix === null || prefix === undefined) return null;
    const id = prefix + rtRouteId;
    return this.store.getRoute(id) ? id : null;
  }

  stopTimes(tripId: string): StopTimeRow[] {
    let st = this.stopTimesCache.get(tripId);
    if (!st) {
      st = this.store.tripStopTimes(tripId);
      this.stopTimesCache.set(tripId, st);
    }
    return st;
  }

  /**
   * Resolve a trip. `refEpoch` (feed timestamp) anchors start-date inference when the feed gives no
   * start_date; `hints` (predicted times at stops) disambiguate when several candidate dates are active.
   */
  resolveTrip(rtTripId: string | null, feedStartDate: string | null, refEpoch: number, hints: TimeHint[] = []): TripResolution {
    if (!this.config) return { ok: false, reason: "operator-has-no-resolution" };
    if (rtTripId === null) return { ok: false, reason: "missing-trip-id" };
    if (this.config.tripIdPrefix === null) return { ok: false, reason: "trips-not-resolvable" };
    const trip = this.store.getTrip(this.config.tripIdPrefix + rtTripId);
    const byNumber = trip ? null : this.sameTrainOtherFile(rtTripId, refEpoch);
    if (byNumber && !Array.isArray(byNumber)) return byNumber;
    const trips = trip ? [trip] : (byNumber ?? []);
    if (trips.length === 0) return { ok: false, reason: "trip-not-in-static" };
    const source = trip ? {} : { matchedBy: "train-number" as const };
    if (feedStartDate !== null) {
      if (!/^\d{8}$/.test(feedStartDate)) return { ok: false, reason: "invalid-start-date" };
      const on = trips.filter((t) => this.store.isServiceActive(t.serviceId, feedStartDate));
      if (on.length !== 1) return { ok: false, reason: on.length ? "start-date-ambiguous" : "service-inactive-on-start-date" };
      return { ok: true, trip: on[0]!, startDate: feedStartDate, startDateSource: "feed", stopTimes: this.stopTimes(on[0]!.tripId), ...source };
    }
    const today = toLocal(refEpoch, this.timezone).date;
    const runs = trips.flatMap((t) =>
      [addDays(today, -1), today, addDays(today, 1)].filter((d) => this.store.isServiceActive(t.serviceId, d)).map((d) => ({ t, d })),
    );
    if (runs.length === 0) return { ok: false, reason: "service-inactive-on-start-date" };
    const ok = (r: { t: TripRow; d: string }): TripResolution => ({ ok: true, trip: r.t, startDate: r.d, startDateSource: "inferred", stopTimes: this.stopTimes(r.t.tripId), ...source });
    if (runs.length === 1) return ok(runs[0]!);
    // Several active dates (non per-day calendars): choose the one whose schedule is unambiguously
    // closest to the observed times; otherwise refuse to guess.
    const scored = runs
      .map((r) => ({ r, dist: this.distanceToSchedule(this.stopTimes(r.t.tripId), r.d, refEpoch, hints) }))
      .filter((x): x is { r: { t: TripRow; d: string }; dist: number } => x.dist !== null)
      .sort((a, b) => a.dist - b.dist);
    const best = scored[0];
    const second = scored[1];
    if (best && best.dist <= 6 * 3600 && (!second || second.dist - best.dist >= 3 * 3600)) return ok(best.r);
    return { ok: false, reason: "start-date-ambiguous" };
  }

  /**
   * ResolutionConfig.datedTripId: the trips of the same train and variant under another file's id, if the static
   * file is recent enough. No stop check: Renfe copies an update to every variant of a train, so ~10% name a stop
   * the variant skips, and a timetable change is not told apart from that (02073 on 2026-12-17, see docs/spain-rail.md).
   * null: the id is not of that form or no trip has that number; a failure when the file is too old.
   */
  private sameTrainOtherFile(rtTripId: string, refEpoch: number): TripRow[] | TripResolution | null {
    const cfg = this.config?.datedTripId;
    const prefix = this.config?.tripIdPrefix;
    if (!cfg || !prefix || !this.store.tripsByShortName) return null;
    this.datedId ??= new RegExp(cfg.pattern);
    const m = this.datedId.exec(rtTripId);
    if (!m || m[1] === undefined || m[2] === undefined) return null;
    const same = this.store
      .tripsByShortName(m[2])
      .filter((t) => t.tripId.startsWith(prefix) && this.datedId!.exec(t.tripId.slice(prefix.length))?.[1] === m[1]);
    if (same.length === 0) return null;
    const p = this.store.provenance();
    const fileAt = Date.parse(p.feeds.find((f) => f.feedId === same[0]!.feedId)?.sourceLastModified ?? p.ingestedAt);
    if (!(refEpoch * 1000 - fileAt <= cfg.maxFileAgeHours * 3_600_000)) return { ok: false, reason: "static-file-too-old" };
    return same;
  }

  /**
   * The resolved run moved to another service day (a published delay of about ±1 day, normalize.ts): the same
   * trip when it runs that day, else the same numbered train's trip that runs that day on the same route and stops
   * (calendars with one service id per day, e.g. Renfe Cercanías 2049X22132C1 on the 16th, 2050J22132C1 on the
   * 17th); null when there is not exactly one.
   */
  sameRunOn(trip: TripRow, date: string): TripRow | null {
    if (this.store.isServiceActive(trip.serviceId, date)) return trip;
    if (!trip.shortName || !this.store.tripsByShortName) return null;
    const pattern = (id: string) => this.stopTimes(id).map((s) => s.stopId).join(">");
    const own = pattern(trip.tripId);
    const hits = this.store
      .tripsByShortName(trip.shortName)
      .filter((t) => t.routeId === trip.routeId && this.store.isServiceActive(t.serviceId, date) && pattern(t.tripId) === own);
    return hits.length === 1 ? hits[0]! : null;
  }

  /** How far (s) `refEpoch` is from the trip's scheduled run on `date` (0 while it runs). */
  runDistance(stopTimes: StopTimeRow[], date: string, refEpoch: number): number {
    return this.distanceToSchedule(stopTimes, date, refEpoch, []) ?? Infinity;
  }

  private distanceToSchedule(stopTimes: StopTimeRow[], date: string, refEpoch: number, hints: TimeHint[]): number | null {
    if (stopTimes.length === 0) return null;
    for (const h of hints) {
      const st = matchStopTime(stopTimes, h.stopId, h.stopSequence);
      if (st) return Math.abs(h.time - serviceTimeToEpoch(date, st.arrivalSeconds, this.timezone));
    }
    const start = serviceTimeToEpoch(date, stopTimes[0]!.departureSeconds, this.timezone);
    const end = serviceTimeToEpoch(date, stopTimes[stopTimes.length - 1]!.arrivalSeconds, this.timezone);
    if (refEpoch < start) return start - refEpoch;
    if (refEpoch > end) return refEpoch - end;
    return 0;
  }

  scheduledEpoch(date: string, serviceSeconds: number): number {
    return serviceTimeToEpoch(date, serviceSeconds, this.timezone);
  }
}

/**
 * Match a stop-time update to the trip's static stop_times: by stop_sequence when published (and
 * consistent with the stop id), otherwise by stop id only when that stop occurs exactly once.
 */
export function matchStopTime(stopTimes: StopTimeRow[], stopId: string | null, stopSequence: number | null): StopTimeRow | null {
  if (stopSequence !== null) {
    const st = stopTimes.find((s) => s.stopSequence === stopSequence);
    if (!st) return null;
    if (stopId !== null && st.stopId !== stopId) return null;
    return st;
  }
  if (stopId === null) return null;
  const hits = stopTimes.filter((s) => s.stopId === stopId);
  return hits.length === 1 ? hits[0]! : null;
}

/** Mutable accumulator for ResolutionStats. */
export class StatsBuilder {
  tripsTotal = 0;
  tripsResolved = 0;
  private readonly stops = new Map<string, boolean>();
  stuTotal = 0;
  stuMatched = 0;
  ieTotal = 0;
  ieResolved = 0;
  outOfScope = 0;
  stopOnlyScopeUnknown = 0;
  vehiclesWithoutTrip = 0;
  readonly reasons: Record<string, number> = {};

  trip(resolved: boolean, reason?: string): void {
    this.tripsTotal++;
    if (resolved) this.tripsResolved++;
    else if (reason) this.unresolved(reason);
  }

  stop(rtStopId: string | null, resolved: boolean): void {
    if (rtStopId === null) return;
    this.stops.set(rtStopId, (this.stops.get(rtStopId) ?? false) || resolved);
  }

  unresolved(reason: string): void {
    this.reasons[reason] = (this.reasons[reason] ?? 0) + 1;
  }

  build(): ResolutionStats {
    const rate = (n: number, d: number) => (d === 0 ? null : n / d);
    const stopsTotal = this.stops.size;
    const stopsResolved = [...this.stops.values()].filter(Boolean).length;
    return {
      tripsTotal: this.tripsTotal,
      tripsResolved: this.tripsResolved,
      stopsTotal,
      stopsResolved,
      tripResolutionRate: rate(this.tripsResolved, this.tripsTotal),
      stopResolutionRate: rate(stopsResolved, stopsTotal),
      stopTimeUpdatesTotal: this.stuTotal,
      stopTimeUpdatesMatched: this.stuMatched,
      stopTimeUpdateMatchRate: rate(this.stuMatched, this.stuTotal),
      informedEntitiesTotal: this.ieTotal,
      informedEntitiesResolved: this.ieResolved,
      informedEntityResolutionRate: rate(this.ieResolved, this.ieTotal),
      outOfScope: this.outOfScope,
      unresolvedReasons: { ...this.reasons },
      stopOnlyScopeUnknown: this.stopOnlyScopeUnknown,
      vehiclesWithoutTrip: this.vehiclesWithoutTrip,
    };
  }
}

/** Case-, accent- and whitespace-insensitive form of a published name (exact comparison only). */
export function foldName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export type StructuredScopes = Record<
  string,
  { routeIdPrefixes: string[]; stopIdPrefixes: string[]; nameAndLineFallback?: boolean; sharedCodeFallback?: { stopIdPrefixes: string[] } }
>;
export type StopResolution = { stopId: string; by: "code" | "name-and-line" | "shared-code-and-name" };

/**
 * Resolution for structured (non-GTFS-RT) alert selectors, driven only by the feed's
 * `entityScopes`: lines join on route short_name among the scope's routes, stops on stop_code
 * among the scope's stops. A stop whose code does not join is accepted only when exactly one
 * stop of the scope with the SAME published name is served by the selector's resolved line
 * (nameAndLineFallback), or when a code absent from the scope is, in a shared code registry, the
 * stop_code of exactly one stop with the same published name THAT THE SELECTOR'S RESOLVED LINE SERVES
 * (sharedCodeFallback): a same-code, same-name stop the line does not serve is a different stop.
 * An in-scope code match whose stop has a different published name (accents, case and spacing aside) is
 * rejected too. Anything else stays null — never guessed (the caller keeps it as unlocated on its line).
 */
export class StructuredScopeResolver {
  private readonly routeCache = new Map<string, string | null>();
  private readonly stopCache = new Map<string, StopResolution | null>();

  constructor(
    private readonly store: StaticStore,
    private readonly scopes: StructuredScopes,
  ) {}

  hasScope(scope: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.scopes, scope);
  }

  private inPrefixes(id: string, prefixes: string[]): boolean {
    return prefixes.some((p) => id.startsWith(p));
  }

  private serves(stopId: string, routeId: string): boolean {
    return this.store.routesServingStops([stopId]).some((r) => r.routeId === routeId);
  }

  route(scope: string, shortName: string): string | null {
    const key = `${scope}|${shortName}`;
    const hit = this.routeCache.get(key);
    if (hit !== undefined) return hit;
    const sc = this.scopes[scope];
    const rows = sc && this.store.routesByShortName ? this.store.routesByShortName(shortName).filter((r) => this.inPrefixes(r.routeId, sc.routeIdPrefixes)) : [];
    const out = rows.length === 1 ? rows[0]!.routeId : null;
    this.routeCache.set(key, out);
    return out;
  }

  stop(scope: string, code: string | null, name: string | null, routeId: string | null): StopResolution | null {
    const key = `${scope}|${code ?? ""}|${name ?? ""}|${routeId ?? ""}`;
    const hit = this.stopCache.get(key);
    if (hit !== undefined) return hit;
    const sc = this.scopes[scope];
    let out: StopResolution | null = null;
    // A code whose stop has another published name is conflicting evidence: not placed, and not redirected by name.
    let conflict = false;
    if (sc && code !== null) {
      const byCode = this.store.findStopsByCode(code);
      let rows = byCode.filter((s) => this.inPrefixes(s.stopId, sc.stopIdPrefixes));
      const codeInScope = rows.length > 0;
      if (rows.length > 1 && routeId !== null) rows = rows.filter((s) => this.serves(s.stopId, routeId));
      if (rows.length === 1) {
        if (name === null || foldName(rows[0]!.name) === foldName(name)) out = { stopId: rows[0]!.stopId, by: "code" };
        else conflict = true;
      }
      // Only for a code the scope does not have at all (an ambiguous in-scope code is never redirected),
      // and only onto a stop the selector's line actually serves.
      const shared = sc.sharedCodeFallback;
      if (out === null && !codeInScope && shared && name !== null && routeId !== null) {
        const want = foldName(name);
        const hits = byCode.filter((s) => this.inPrefixes(s.stopId, shared.stopIdPrefixes) && foldName(s.name) === want);
        if (hits.length === 1 && this.serves(hits[0]!.stopId, routeId)) out = { stopId: hits[0]!.stopId, by: "shared-code-and-name" };
      }
    }
    if (sc?.nameAndLineFallback && out === null && !conflict && name !== null && routeId !== null) {
      const want = foldName(name);
      const rows = this.store
        .searchStopsByName(name, 30)
        .filter((s) => this.inPrefixes(s.stopId, sc.stopIdPrefixes) && foldName(s.name) === want && this.serves(s.stopId, routeId));
      if (rows.length === 1) out = { stopId: rows[0]!.stopId, by: "name-and-line" };
    }
    this.stopCache.set(key, out);
    return out;
  }
}
