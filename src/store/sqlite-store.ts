/**
 * SqliteStore — StaticStore over a store built by ingest.ts. Read-only; every query is
 * index-backed (see test/store/query-plan.test.ts for the regression guard).
 */
import Database from "better-sqlite3";
import type { StopNameVocabulary } from "../config/types.js";
import type { StaticProvenance } from "../core/types.js";
import { addDays, weekdayIndex } from "../core/time.js";
import { serviceDateRange, type StoreMeta } from "./ingest.js";
import { readPointer, resolvePointerDb } from "./layout.js";
import { boundingBox, compileVocabulary, haversineM, isGenericToken, nameTokens, type CompiledVocabulary } from "./text.js";
import { NO_ALIGHTING, NO_BOARDING } from "./types.js";
import type {
  ConnectionBatch,
  FareTables,
  FeedServiceRange,
  Footpath,
  RouteRow,
  ScheduledDeparture,
  TimetableRepair,
  StaticStore,
  StopRow,
  StopTimeRow,
  TripRow,
} from "./types.js";
import { LAPSE_MARGIN_DAYS, lapsedWeekdays, type LineWithoutTrips, type WeekdayLapse } from "./gaps.js";

/** Max FTS candidates per match pass in searchStopsByName. */
const SEARCH_CANDIDATES = 200;

const STOP_COLS = "stop_idx, stop_id, stop_code, name, lat, lon, location_type, parent_station, feed_id, n_routes";

interface StopDbRow {
  stop_idx: number;
  stop_id: string;
  stop_code: string | null;
  name: string;
  lat: number | null;
  lon: number | null;
  location_type: number;
  parent_station: string | null;
  feed_id: string;
  n_routes: number;
}

function toStop(r: StopDbRow): StopRow {
  return {
    stopId: r.stop_id,
    stopCode: r.stop_code,
    name: r.name,
    lat: r.lat ?? Number.NaN,
    lon: r.lon ?? Number.NaN,
    locationType: r.location_type,
    parentStation: r.parent_station,
    feedId: r.feed_id,
  };
}

interface RouteDbRow {
  route_id: string;
  agency_id: string;
  agency_name: string | null;
  short_name: string | null;
  long_name: string | null;
  route_type: number;
  color: string | null;
  feed_id: string;
}

function toRoute(r: RouteDbRow): RouteRow {
  return {
    routeId: r.route_id,
    agencyId: r.agency_id,
    agencyName: r.agency_name ?? r.agency_id,
    shortName: r.short_name,
    longName: r.long_name,
    routeType: r.route_type,
    color: r.color,
    feedId: r.feed_id,
  };
}

const ROUTE_SELECT = `SELECT r.route_id, r.agency_id, a.name AS agency_name, r.short_name, r.long_name, r.route_type, r.color, r.feed_id
  FROM routes r LEFT JOIN agencies a ON a.agency_id = r.agency_id`;

/** Hot queries, exported so the query-plan regression test can EXPLAIN exactly what runs. */
export const HOT_QUERIES = {
  stopById: `SELECT ${STOP_COLS} FROM stops WHERE stop_id = ?`,
  stopByIdx: `SELECT ${STOP_COLS} FROM stops WHERE stop_idx = ?`,
  stopsByCode: `SELECT ${STOP_COLS} FROM stops WHERE stop_code = ? ORDER BY stop_id`,
  childStops: `SELECT ${STOP_COLS} FROM stops WHERE parent_station = ? ORDER BY stop_id`,
  wheelchair: "SELECT wheelchair_boarding AS w FROM stops WHERE stop_id = ?",
  nearby: `SELECT s.stop_idx, s.stop_id, s.stop_code, s.name, s.lat, s.lon, s.location_type, s.parent_station, s.feed_id, s.n_routes
    FROM stops_rtree r JOIN stops s ON s.stop_idx = r.id
    WHERE r.max_lat >= ? AND r.min_lat <= ? AND r.max_lon >= ? AND r.min_lon <= ?`,
  // Candidate pre-selection for name search: FTS hits joined to stops, strongest signals first
  // (stations, then busy stops), capped — ranking is then refined in JS on at most 2 × cap rows.
  fts: `SELECT s.stop_idx, s.stop_id, s.stop_code, s.name, s.lat, s.lon, s.location_type, s.parent_station, s.feed_id, s.n_routes
    FROM stops_fts f JOIN stops s ON s.stop_idx = f.rowid
    WHERE stops_fts MATCH ? ORDER BY s.location_type = 1 DESC, s.n_routes DESC, f.rank LIMIT ?`,
  routeById: `${ROUTE_SELECT} WHERE r.route_id = ?`,
  routesServingStop: `${ROUTE_SELECT} WHERE r.route_idx IN (SELECT route_idx FROM stop_routes WHERE stop_idx = ?)`,
  tripById: `SELECT t.trip_idx, t.trip_id, r.route_id, s.service_id, t.headsign, t.direction_id, t.feed_id
    FROM trips t JOIN routes r ON r.route_idx = t.route_idx JOIN services s ON s.service_idx = t.service_idx
    WHERE t.trip_id = ?`,
  tripIdByIdx: `SELECT trip_id FROM trips WHERE trip_idx = ?`,
  tripStopTimes: `SELECT st.stop_seq, st.arr, st.dep, st.interp, st.limits, s.stop_id FROM stop_times st JOIN stops s ON s.stop_idx = st.stop_idx
    WHERE st.trip_idx = ? ORDER BY st.stop_seq`,
  serviceIdx: `SELECT service_idx FROM services WHERE service_id = ?`,
  calendarOf: `SELECT days, start_date, end_date FROM calendar WHERE service_idx = ?`,
  calendarDateOf: `SELECT exception_type FROM calendar_dates WHERE service_idx = ? AND date = ?`,
  calendarActiveRange: `SELECT service_idx, days FROM calendar WHERE start_date <= ? AND end_date >= ?`,
  calendarDatesOn: `SELECT service_idx, exception_type FROM calendar_dates WHERE date = ?`,
  departures: `SELECT st.trip_idx, st.stop_seq, st.arr, st.dep, st.interp, st.limits, t.trip_id, t.service_idx, t.headsign, t.last_seq, r.route_id
    FROM stop_times st JOIN trips t ON t.trip_idx = st.trip_idx JOIN routes r ON r.route_idx = t.route_idx
    WHERE st.stop_idx = ? AND st.dep BETWEEN ? AND ?`,
  connections: `SELECT dep_time, arr_time, dep_stop_idx, arr_stop_idx, trip_idx, dep_seq, limits FROM connections
    WHERE service_idx = ? AND dep_time BETWEEN ? AND ?`,
  footpaths: `SELECT to_idx, seconds, published FROM footpaths WHERE from_idx = ?`,
} as const;

export interface OpenStoreOptions {
  /** Region id; defaults to the one recorded in the store meta. */
  regionId?: string;
  /**
   * Stop-name vocabulary to search with when the store's meta does not record one (stores built
   * before it was recorded). Ignored otherwise: a store always searches with the vocabulary its
   * index was built with. Pass the region's `stopNameVocabulary`.
   */
  stopNameVocabulary?: StopNameVocabulary | null;
}

export class SqliteStore implements StaticStore {
  readonly regionId: string;
  readonly path: string;
  readonly meta: StoreMeta;
  private readonly db: Database.Database;
  private readonly stmts: { [K in keyof typeof HOT_QUERIES]: Database.Statement };
  private readonly stopIds: string[];
  private readonly stopIndex: Map<string, number>;
  private readonly activeCache = new Map<string, Set<number>>();
  private fareCache: FareTables | null = null;
  private rangeCache: FeedServiceRange[] | null = null;
  private routesByShortNameStmt: Database.Statement | undefined;
  private routesByNameStartStmt: Database.Statement | undefined;
  private routeEnds: Array<{ routeId: string; shortName: string | null; lastServiceDate: string }> | null = null;
  private readonly prefixRangeCache = new Map<string, { firstServiceDate: string | null; lastServiceDate: string | null } | null>();
  /** Largest window seen so far: initial column capacity for the next one (avoids regrowth). */
  private connectionsHint = 4096;
  /** timetable_repairs by trip_idx (empty unless a feed has timetableRepair; a few thousand rows at most). */
  private readonly repairs = new Map<number, TimetableRepair[]>();
  /** route_service_days (feeds with reportTimetableGaps; a few hundred rows), read on first use. */
  private gaps: { without: LineWithoutTrips[]; lapses: WeekdayLapse[] } | null = null;
  /** thin_service (one row per operator, or per line), read on first use. */
  private thin: ReadonlyMap<string, { lastDate: number; dates: ReadonlySet<number> }> | null = null;
  /** hasTripsForRouteIdPrefix answers, per prefix (a handful of operator prefixes). */
  private readonly routePrefixTrips = new Map<string, boolean>();
  private closed = false;
  /** Search vocabulary: the one the FTS index was built with. */
  private readonly vocab: CompiledVocabulary;

  constructor(path: string, opts: OpenStoreOptions = {}) {
    this.path = path;
    this.db = new Database(path, { readonly: true, fileMustExist: true });
    this.db.pragma("cache_size = -32768"); // 32 MiB
    this.db.pragma("mmap_size = 268435456");
    const metaRow = this.db.prepare("SELECT value FROM meta WHERE key = 'store'").get() as { value: string } | undefined;
    if (!metaRow) {
      this.db.close();
      throw new Error(`${path} is not a complete Vialo store (no meta)`);
    }
    this.meta = JSON.parse(metaRow.value) as StoreMeta;
    this.regionId = opts.regionId ?? this.meta.regionId;
    this.vocab = compileVocabulary(this.meta.stopNameVocabulary !== undefined ? this.meta.stopNameVocabulary : opts.stopNameVocabulary);
    const stmts = {} as Record<string, Database.Statement>;
    for (const [k, sql] of Object.entries(HOT_QUERIES)) stmts[k] = this.db.prepare(sql);
    this.stmts = stmts as SqliteStore["stmts"];
    const ids = this.db.prepare("SELECT stop_idx, stop_id FROM stops ORDER BY stop_idx").raw().all() as Array<[number, string]>;
    this.stopIds = new Array<string>(ids.length);
    this.stopIndex = new Map();
    for (const [idx, id] of ids) {
      this.stopIds[idx] = id;
      this.stopIndex.set(id, idx);
    }
    const hasRepairs = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'timetable_repairs'").get();
    if (hasRepairs) {
      for (const r of this.db.prepare("SELECT trip_idx, kind, from_stop_idx, to_stop_idx, dep, arr, km FROM timetable_repairs ORDER BY rowid").all() as Array<{
        trip_idx: number; kind: TimetableRepair["kind"]; from_stop_idx: number; to_stop_idx: number | null; dep: number | null; arr: number | null; km: number | null;
      }>) {
        const list = this.repairs.get(r.trip_idx) ?? [];
        list.push({
          kind: r.kind,
          fromStopId: this.stopIds[r.from_stop_idx]!,
          toStopId: r.to_stop_idx === null ? null : this.stopIds[r.to_stop_idx]!,
          depSeconds: r.dep,
          arrSeconds: r.arr,
          km: r.km,
        });
        this.repairs.set(r.trip_idx, list);
      }
    }
  }

  /** Underlying connection (read-only) — for diagnostics and the query-plan test. */
  get database(): Database.Database {
    return this.db;
  }

  provenance(): StaticProvenance {
    return {
      regionId: this.regionId,
      feeds: this.meta.feeds.map((f) => ({ feedId: f.feedId, version: f.version, sourceLastModified: f.sourceLastModified })),
      storeVersion: this.meta.storeVersion,
      ingestedAt: this.meta.ingestedAt,
    };
  }

  // --- stops ---
  getStop(stopId: string): StopRow | undefined {
    const r = this.stmts.stopById.get(stopId) as StopDbRow | undefined;
    return r ? toStop(r) : undefined;
  }

  findStopsByCode(code: string): StopRow[] {
    return (this.stmts.stopsByCode.all(code) as StopDbRow[]).map(toStop);
  }

  searchStopsByName(query: string, limit: number): StopRow[] {
    const qTokens = nameTokens(query, this.vocab);
    if (qTokens.length === 0 || limit <= 0) return [];
    let sig = qTokens.filter((t) => !isGenericToken(t, this.vocab));
    if (sig.length === 0) sig = qTokens;
    // Whole-token matches first (they carry the biggest ranking bonus), then prefix matches; each
    // capped so a generic query ("carrer": thousands of hits) stays bounded.
    const seen = new Set<number>();
    const candidates: StopDbRow[] = [];
    for (const q of [sig.map((t) => `"${t}"`).join(" AND "), sig.map((t) => `"${t}"*`).join(" AND ")]) {
      for (const row of this.stmts.fts.all(q, SEARCH_CANDIDATES) as StopDbRow[]) {
        if (!seen.has(row.stop_idx)) {
          seen.add(row.stop_idx);
          candidates.push(row);
        }
      }
    }
    if (candidates.length === 0) return [];
    const qSet = new Set(qTokens);
    const sigSet = new Set(sig);
    const scored: Array<{ row: StopDbRow; score: number }> = [];
    for (const row of candidates) {
      const nTokens = nameTokens(row.name, this.vocab);
      const nSig = nTokens.filter((t) => !isGenericToken(t, this.vocab));
      // Ranking: whole-token match of the significant query tokens, no extra significant tokens in
      // the name, the region's generic tokens as tie-breakers, then stations and busy stops
      // (distinct routes, children included) first. Exact equality is deliberately not rewarded:
      // a common name exists in many towns; the busy stations must win.
      // A station named "<town> - <name>" (FGC's convention) counts as an exact match for <name>.
      const dash = row.location_type === 1 ? row.name.indexOf(" - ") : -1;
      const tailSig = dash < 0 ? null : nameTokens(row.name.slice(dash + 3), this.vocab).filter((t) => !isGenericToken(t, this.vocab));
      let score = 0;
      if (sig.every((t) => nTokens.includes(t))) score += 40;
      if (nSig.every((t) => sigSet.has(t)) || (tailSig && sig.every((t) => tailSig.includes(t)) && tailSig.every((t) => sigSet.has(t)))) score += 20;
      for (const t of nTokens) if (qSet.has(t) && isGenericToken(t, this.vocab)) score += 8;
      if (row.location_type === 1) score += 15;
      else if (row.parent_station !== null) score -= 10;
      score += 10 * Math.log1p(row.n_routes);
      score -= nTokens.length;
      scored.push({ row, score });
    }
    scored.sort((a, b) => b.score - a.score || a.row.name.length - b.row.name.length || (a.row.stop_id < b.row.stop_id ? -1 : 1));
    return scored.slice(0, limit).map((s) => toStop(s.row));
  }

  nearbyStops(lat: number, lon: number, radiusM: number, limit: number): Array<StopRow & { distanceM: number }> {
    const bb = boundingBox(lat, lon, radiusM);
    const rows = this.stmts.nearby.all(bb.minLat, bb.maxLat, bb.minLon, bb.maxLon) as StopDbRow[];
    const out: Array<StopRow & { distanceM: number }> = [];
    for (const r of rows) {
      if (r.lat === null || r.lon === null) continue;
      const d = haversineM(lat, lon, r.lat, r.lon);
      if (d <= radiusM) out.push({ ...toStop(r), distanceM: d });
    }
    out.sort((a, b) => a.distanceM - b.distanceM || (a.stopId < b.stopId ? -1 : 1));
    return out.slice(0, limit);
  }

  childStops(parentStopId: string): StopRow[] {
    return (this.stmts.childStops.all(parentStopId) as StopDbRow[]).map(toStop);
  }

  wheelchairBoarding(stopIds: string[]): Map<string, number | null> {
    const out = new Map<string, number | null>();
    for (const id of stopIds) {
      const r = this.stmts.wheelchair.get(id) as { w: number | null } | undefined;
      if (r) out.set(id, r.w);
    }
    return out;
  }

  // --- routes / trips ---
  getRoute(routeId: string): RouteRow | undefined {
    const r = this.stmts.routeById.get(routeId) as RouteDbRow | undefined;
    return r ? toRoute(r) : undefined;
  }

  /** Not a hot path (alert resolution, cached by the caller): scans the small routes table. */
  routesByShortName(shortName: string): RouteRow[] {
    this.routesByShortNameStmt ??= this.db.prepare(`${ROUTE_SELECT} WHERE r.short_name = ? ORDER BY r.route_id`);
    return (this.routesByShortNameStmt.all(shortName) as RouteDbRow[]).map(toRoute);
  }

  /** Once per board with a line filter: scans the small routes table. */
  routesByNameStart(start: string): RouteRow[] {
    this.routesByNameStartStmt ??= this.db.prepare(`${ROUTE_SELECT} WHERE upper(substr(trim(r.short_name), 1, length(@start))) = upper(@start) ORDER BY r.route_id`);
    return (this.routesByNameStartStmt.all({ start }) as RouteDbRow[]).map(toRoute);
  }

  routesServingStops(stopIds: string[]): RouteRow[] {
    const seen = new Map<string, RouteRow>();
    for (const id of new Set(stopIds)) {
      const idx = this.stopIndex.get(id);
      if (idx === undefined) continue;
      for (const r of this.stmts.routesServingStop.all(idx) as RouteDbRow[]) {
        if (!seen.has(r.route_id)) seen.set(r.route_id, toRoute(r));
      }
    }
    return [...seen.values()].sort((a, b) => (a.routeId < b.routeId ? -1 : a.routeId > b.routeId ? 1 : 0));
  }

  getTrip(tripId: string): TripRow | undefined {
    const r = this.stmts.tripById.get(tripId) as
      | { trip_id: string; route_id: string; service_id: string; headsign: string | null; direction_id: number | null; feed_id: string }
      | undefined;
    if (!r) return undefined;
    return { tripId: r.trip_id, routeId: r.route_id, serviceId: r.service_id, headsign: r.headsign, directionId: r.direction_id, feedId: r.feed_id };
  }

  tripStopTimes(tripId: string): StopTimeRow[] {
    const idx = this.tripIndexOf(tripId);
    if (idx === undefined) return [];
    return (this.stmts.tripStopTimes.all(idx) as Array<{ stop_seq: number; arr: number; dep: number; interp: number; limits: number; stop_id: string }>).map((r) => ({
      tripId,
      stopId: r.stop_id,
      stopSequence: r.stop_seq,
      arrivalSeconds: r.arr,
      departureSeconds: r.dep,
      interpolated: r.interp === 1,
      ...(r.limits & NO_ALIGHTING ? { noAlighting: true as const } : {}),
    }));
  }

  isServiceActive(serviceId: string, serviceDate: string): boolean {
    const s = this.stmts.serviceIdx.get(serviceId) as { service_idx: number } | undefined;
    if (!s) return false;
    const date = Number(serviceDate);
    const ex = this.stmts.calendarDateOf.get(s.service_idx, date) as { exception_type: number } | undefined;
    if (ex) return ex.exception_type === 1;
    const cal = this.stmts.calendarOf.get(s.service_idx) as { days: number; start_date: number; end_date: number } | undefined;
    if (!cal) return false;
    return date >= cal.start_date && date <= cal.end_date && (cal.days & (1 << weekdayIndex(serviceDate))) !== 0;
  }

  /** service_idx values active on a date (cached per date). */
  activeServices(serviceDate: string): Set<number> {
    let set = this.activeCache.get(serviceDate);
    if (set) return set;
    const date = Number(serviceDate);
    const bit = 1 << weekdayIndex(serviceDate);
    set = new Set<number>();
    for (const r of this.stmts.calendarActiveRange.all(date, date) as Array<{ service_idx: number; days: number }>) {
      if (r.days & bit) set.add(r.service_idx);
    }
    for (const r of this.stmts.calendarDatesOn.all(date) as Array<{ service_idx: number; exception_type: number }>) {
      if (r.exception_type === 1) set.add(r.service_idx);
      else set.delete(r.service_idx);
    }
    if (this.activeCache.size >= 16) this.activeCache.delete(this.activeCache.keys().next().value!);
    this.activeCache.set(serviceDate, set);
    return set;
  }

  departuresAtStops(stopIds: string[], date: string, fromSeconds: number, toSeconds: number, limit: number): ScheduledDeparture[] {
    if (limit <= 0 || toSeconds < fromSeconds) return [];
    const prevDate = addDays(date, -1);
    const days: Array<{ serviceDate: string; shift: number; active: Set<number> }> = [
      { serviceDate: date, shift: 0, active: this.activeServices(date) },
      { serviceDate: prevDate, shift: 86_400, active: this.activeServices(prevDate) },
    ];
    const out: ScheduledDeparture[] = [];
    for (const stopId of new Set(stopIds)) {
      const idx = this.stopIndex.get(stopId);
      if (idx === undefined) continue;
      for (const d of days) {
        const rows = this.stmts.departures.all(idx, fromSeconds + d.shift, toSeconds + d.shift) as Array<{
          trip_idx: number; stop_seq: number; arr: number; dep: number; interp: number; limits: number; trip_id: string; service_idx: number;
          headsign: string | null; last_seq: number | null; route_id: string;
        }>;
        for (const r of rows) {
          if (!d.active.has(r.service_idx)) continue;
          out.push({
            tripId: r.trip_id,
            routeId: r.route_id,
            stopId,
            stopSequence: r.stop_seq,
            serviceDate: d.serviceDate,
            arrivalSeconds: r.arr - d.shift,
            departureSeconds: r.dep - d.shift,
            headsign: r.headsign,
            isLastStop: r.last_seq === r.stop_seq,
            timeInterpolated: r.interp === 1,
            ...(r.limits & NO_BOARDING ? { noBoarding: true as const } : {}),
            ...(this.repairs.has(r.trip_idx) ? { timetableRepairs: this.repairs.get(r.trip_idx)! } : {}),
          });
        }
      }
    }
    out.sort((a, b) => a.departureSeconds - b.departureSeconds || (a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0));
    return out.slice(0, limit);
  }

  // --- routing graph ---
  stopCount(): number {
    return this.stopIds.length;
  }

  stopIndexOf(stopId: string): number | undefined {
    return this.stopIndex.get(stopId);
  }

  stopIdOf(index: number): string {
    const id = this.stopIds[index];
    if (id === undefined) throw new RangeError(`No stop with index ${index}`);
    return id;
  }

  tripIdOf(index: number): string {
    const r = this.stmts.tripIdByIdx.get(index) as { trip_id: string } | undefined;
    if (!r) throw new RangeError(`No trip with index ${index}`);
    return r.trip_id;
  }

  tripIndexOf(tripId: string): number | undefined {
    const r = this.stmts.tripById.get(tripId) as { trip_idx: number } | undefined;
    return r?.trip_idx;
  }

  linesWithoutTrips(): LineWithoutTrips[] {
    return this.loadGaps().without;
  }

  weekdayLapses(): WeekdayLapse[] {
    return this.loadGaps().lapses;
  }

  thinService(): ReadonlyMap<string, { lastDate: number; dates: ReadonlySet<number> }> {
    if (this.thin) return this.thin;
    const exists = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'thin_service'").get();
    const rows = exists ? (this.db.prepare("SELECT key, last_date, dates FROM thin_service").all() as Array<{ key: string; last_date: number; dates: string }>) : [];
    return (this.thin = new Map(rows.map((r) => [r.key, { lastDate: r.last_date, dates: new Set(JSON.parse(r.dates) as number[]) }])));
  }

  private loadGaps(): { without: LineWithoutTrips[]; lapses: WeekdayLapse[] } {
    if (this.gaps) return this.gaps;
    const gaps = { without: [] as LineWithoutTrips[], lapses: [] as WeekdayLapse[] };
    if (this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'route_service_days'").get()) {
      const rows = this.db
        .prepare(
          `SELECT g.route_idx, r.route_id, r.short_name, r.long_name, r.feed_id, g.has_trips, g.regular_days, g.last_by_weekday, g.last_date
           FROM route_service_days g JOIN routes r ON r.route_idx = g.route_idx ORDER BY r.feed_id, r.short_name, r.route_id`,
        )
        .all() as Array<{
          route_idx: number; route_id: string; short_name: string | null; long_name: string | null; feed_id: string; has_trips: number; regular_days: number; last_by_weekday: string | null; last_date: number | null;
        }>;
      // A route without trips whose short name another route of the feed runs under (e.g. a variant) is not a missing line.
      const running = new Set(rows.filter((g) => g.has_trips && g.short_name).map((g) => `${g.feed_id}|${g.short_name}`));
      const lapsed: Array<{ route: number; key: string | null; lapse: WeekdayLapse }> = [];
      for (const g of rows) {
        const line = { routeId: g.route_id, shortName: g.short_name, longName: g.long_name, feedId: g.feed_id };
        if (!g.has_trips) {
          if (!g.short_name || !running.has(`${g.feed_id}|${g.short_name}`)) gaps.without.push(line);
          continue;
        }
        if (!g.last_by_weekday || !g.last_date) continue;
        const last = JSON.parse(g.last_by_weekday) as number[];
        const weekdays = lapsedWeekdays(g.regular_days, last, g.last_date);
        if (weekdays.length) {
          const key = g.short_name ? `${g.feed_id}|${g.short_name}` : null;
          lapsed.push({ route: g.route_idx, key, lapse: { ...line, weekdays, lastDates: weekdays.map((w) => last[w]!), lineLastDate: g.last_date } });
        }
      }
      // Nor is a weekday a lapse while other routes of the same line serve every stop of this one on that weekday until the
      // same margin before its last date: a works variant (Renfe's C5 Atocha–Fuenlabrada, 19–20 Dec only) beside the line's
      // regular routes. Every stop, so that a branch sharing one station with its trunk (C8a El Escorial–Santa María) or a
      // variant with a stop of its own keeps its lapse, and unrelated lines with one short name (CRTM's town buses: a line
      // "1" in many towns) never hide each other; the margin, so that one later date does not hide a lasting lapse.
      const keys = new Set(lapsed.flatMap((x) => (x.key ? [x.key] : [])));
      const siblings = rows.filter((g) => g.has_trips && g.last_by_weekday && g.short_name && keys.has(`${g.feed_id}|${g.short_name}`));
      const stopsOf = new Map<number, Set<number>>();
      if (siblings.length > 1) {
        const wanted = new Set(siblings.map((g) => g.route_idx));
        for (const { stop_idx, route_idx } of this.db.prepare("SELECT stop_idx, route_idx FROM stop_routes").all() as Array<{ stop_idx: number; route_idx: number }>) {
          if (!wanted.has(route_idx)) continue;
          let s = stopsOf.get(route_idx);
          if (!s) stopsOf.set(route_idx, (s = new Set()));
          s.add(stop_idx);
        }
      }
      for (const x of lapsed) {
        const own = stopsOf.get(x.route) ?? new Set<number>();
        const until = Number(addDays(String(x.lapse.lineLastDate), -LAPSE_MARGIN_DAYS));
        const served = (w: number) => {
          const runs = siblings.filter((g) => g.route_idx !== x.route && `${g.feed_id}|${g.short_name}` === x.key && (JSON.parse(g.last_by_weekday!) as number[])[w]! >= until);
          return own.size > 0 && [...own].every((s) => runs.some((g) => stopsOf.get(g.route_idx)?.has(s)));
        };
        const keep = x.key ? x.lapse.weekdays.map((_, i) => i).filter((i) => !served(x.lapse.weekdays[i]!)) : x.lapse.weekdays.map((_, i) => i);
        if (keep.length) gaps.lapses.push({ ...x.lapse, weekdays: keep.map((i) => x.lapse.weekdays[i]!), lastDates: keep.map((i) => x.lapse.lastDates[i]!) });
      }
    }
    return (this.gaps = gaps);
  }

  connectionsInWindow(date: string, fromSeconds: number, toSeconds: number): ConnectionBatch {
    const prevDate = addDays(date, -1);
    // Rows are fetched one service at a time (all(), raw arrays: a bounded transient chunk, ≈18k
    // rows at most on the Catalonia store) and copied into Int32 columns sized from the largest
    // window seen. No per-window array of row objects and no boxed number[]: those left a ~200 MB
    // V8 heap high-water mark. all() rather than iterate(): per-row iterate() calls cost ~30 %.
    const cols = new ConnectionColumns(this.connectionsHint);
    const serviceDateOfTrip = new Map<number, string>();
    const stmt = this.stmts.connections;
    stmt.raw(true);
    try {
      const pass = (serviceDate: string, shift: number): void => {
        for (const sIdx of this.activeServices(serviceDate)) {
          const rows = stmt.all(sIdx, fromSeconds + shift, toSeconds + shift) as number[][];
          cols.append(rows, shift);
          for (let k = 0; k < rows.length; k++) serviceDateOfTrip.set(rows[k]![4]!, serviceDate);
        }
      };
      pass(date, 0);
      // Previous service day: trips past midnight (times >= 86400), shifted by -86400. Works for
      // negative fromSeconds too (a prev-day 23:50 departure appears at -600).
      pass(prevDate, 86_400);
    } finally {
      stmt.raw(false);
    }

    const n = cols.length;
    this.connectionsHint = Math.max(this.connectionsHint, n);
    const { dep, arr, ds, as, tr, sq, lim } = cols;
    // Stable counting sort by departure time (bounded window); ties keep (trip, seq) order.
    const order = new Int32Array(n);
    const span = toSeconds - fromSeconds + 1;
    if (n > 0 && span > 0 && span <= 4 * 86_400) {
      const counts = new Int32Array(span + 1);
      for (let i = 0; i < n; i++) counts[dep[i]! - fromSeconds + 1]!++;
      for (let k = 1; k <= span; k++) counts[k]! += counts[k - 1]!;
      for (let i = 0; i < n; i++) order[counts[dep[i]! - fromSeconds]!++] = i;
    } else {
      const tmp = Array.from({ length: n }, (_, i) => i).sort((a, b) => dep[a]! - dep[b]! || a - b);
      order.set(tmp);
    }
    const batch: ConnectionBatch = {
      length: n,
      depStop: new Int32Array(n),
      arrStop: new Int32Array(n),
      depTime: new Int32Array(n),
      arrTime: new Int32Array(n),
      trip: new Int32Array(n),
      depSeq: new Int32Array(n),
      limits: new Uint8Array(n),
      serviceDateOfTrip,
    };
    for (let k = 0; k < n; k++) {
      const i = order[k]!;
      batch.depStop[k] = ds[i]!;
      batch.arrStop[k] = as[i]!;
      batch.depTime[k] = dep[i]!;
      batch.arrTime[k] = arr[i]!;
      batch.trip[k] = tr[i]!;
      batch.depSeq[k] = sq[i]!;
      batch.limits[k] = lim[i]!;
    }
    return batch;
  }

  footpathsFrom(stopIndex: number): Footpath[] {
    return (this.stmts.footpaths.all(stopIndex) as Array<{ to_idx: number; seconds: number; published: number }>).map((r) => ({
      toStop: r.to_idx,
      seconds: r.seconds,
      published: r.published === 1,
    }));
  }

  feedServiceRanges(): FeedServiceRange[] {
    this.rangeCache ??= this.meta.feeds.map((f) => {
      // Stores built before the range was recorded in meta: compute it (small, once per open).
      const range = f.lastServiceDate !== undefined ? { first: f.firstServiceDate, last: f.lastServiceDate } : serviceDateRange(this.db, f.feedId);
      return { feedId: f.feedId, idPrefix: f.idPrefix ?? null, firstServiceDate: range.first, lastServiceDate: range.last };
    });
    return this.rangeCache.map((r) => ({ ...r }));
  }

  hasTripsForRouteIdPrefix(prefix: string): boolean {
    let hit = this.routePrefixTrips.get(prefix);
    if (hit === undefined) {
      // Range scan on the UNIQUE route_id index: [prefix, prefix + U+FFFF).
      const row = this.db
        .prepare("SELECT 1 FROM routes r WHERE r.route_id >= @lo AND r.route_id < @hi AND EXISTS (SELECT 1 FROM trips t WHERE t.route_idx = r.route_idx) LIMIT 1")
        .get({ lo: prefix, hi: prefix + "\uffff" });
      this.routePrefixTrips.set(prefix, (hit = row !== undefined));
    }
    return hit;
  }

  serviceRangeForIdPrefix(prefix: string): { firstServiceDate: string | null; lastServiceDate: string | null } | null {
    if (!this.prefixRangeCache.has(prefix)) {
      // Range scan on the UNIQUE service_id index: [prefix, prefix + U+FFFF).
      const bounds = { lo: prefix, hi: prefix + "\uffff" };
      const n = (this.db.prepare("SELECT count(*) AS n FROM services WHERE service_id >= @lo AND service_id < @hi").get(bounds) as { n: number }).n;
      let range: { firstServiceDate: string | null; lastServiceDate: string | null } | null = null;
      if (n > 0) {
        const r = this.db
          .prepare(
            `WITH sv AS (SELECT service_idx FROM services WHERE service_id >= @lo AND service_id < @hi)
             SELECT min(d) AS first, max(d) AS last FROM (
               SELECT c.start_date AS d FROM calendar c JOIN sv ON sv.service_idx = c.service_idx
               UNION ALL SELECT c.end_date FROM calendar c JOIN sv ON sv.service_idx = c.service_idx
               UNION ALL SELECT cd.date FROM calendar_dates cd JOIN sv ON sv.service_idx = cd.service_idx WHERE cd.exception_type = 1)`,
          )
          .get(bounds) as { first: number | null; last: number | null };
        range = { firstServiceDate: r.first === null ? null : String(r.first), lastServiceDate: r.last === null ? null : String(r.last) };
      }
      this.prefixRangeCache.set(prefix, range);
    }
    const hit = this.prefixRangeCache.get(prefix)!;
    return hit ? { ...hit } : null;
  }

  routeServiceEndsForIdPrefix(prefix: string): Array<{ routeId: string; shortName: string | null; lastServiceDate: string }> {
    // One scan of trips for every route, once per store: per-prefix queries cost a full scan each.
    this.routeEnds ??= (
      this.db
        .prepare(
          `WITH rs AS (SELECT DISTINCT route_idx, service_idx FROM trips),
                se AS (SELECT service_idx, max(d) AS last FROM (
                         SELECT service_idx, end_date AS d FROM calendar
                         UNION ALL SELECT service_idx, date FROM calendar_dates WHERE exception_type = 1)
                       GROUP BY service_idx)
           SELECT r.route_id AS routeId, r.short_name AS shortName, max(se.last) AS last
           FROM rs JOIN se ON se.service_idx = rs.service_idx JOIN routes r ON r.route_idx = rs.route_idx
           GROUP BY rs.route_idx`,
        )
        .all() as Array<{ routeId: string; shortName: string | null; last: number | null }>
    )
      .filter((r) => r.last !== null)
      .map((r) => ({ routeId: r.routeId, shortName: r.shortName, lastServiceDate: String(r.last) }));
    return this.routeEnds.filter((r) => r.routeId.startsWith(prefix)).map((r) => ({ ...r }));
  }

  // --- fares ---
  fareTables(): FareTables {
    if (this.fareCache) return this.fareCache;
    const all = <T>(sql: string): T[] => this.db.prepare(sql).all() as T[];
    this.fareCache = {
      areas: all<{ areaId: string; areaName: string | null }>("SELECT area_id AS areaId, area_name AS areaName FROM areas ORDER BY area_id"),
      stopAreas: all<{ areaId: string; stopId: string }>("SELECT area_id AS areaId, stop_id AS stopId FROM stop_areas"),
      networks: all("SELECT network_id AS networkId, network_name AS networkName FROM networks ORDER BY network_id"),
      routeNetworks: all("SELECT network_id AS networkId, route_id AS routeId FROM route_networks"),
      fareMedia: all("SELECT fare_media_id AS fareMediaId, fare_media_name AS fareMediaName, fare_media_type AS fareMediaType FROM fare_media"),
      riderCategories: all<{ riderCategoryId: string; riderCategoryName: string; isDefault: number; eligibilityUrl: string | null }>(
        "SELECT rider_category_id AS riderCategoryId, rider_category_name AS riderCategoryName, is_default AS isDefault, eligibility_url AS eligibilityUrl FROM rider_categories",
      ).map((r) => ({ ...r, isDefault: r.isDefault === 1 })),
      fareProducts: all(
        `SELECT fare_product_id AS fareProductId, fare_product_name AS fareProductName, rider_category_id AS riderCategoryId,
                fare_media_id AS fareMediaId, amount_cents AS amountCents, currency FROM fare_products`,
      ),
      fareLegRules: all(
        `SELECT leg_group_id AS legGroupId, network_id AS networkId, from_area_id AS fromAreaId, to_area_id AS toAreaId,
                from_timeframe_group_id AS fromTimeframeGroupId, to_timeframe_group_id AS toTimeframeGroupId,
                fare_product_id AS fareProductId, rule_priority AS rulePriority FROM fare_leg_rules`,
      ),
      fareLegJoinRules: all(
        "SELECT from_network_id AS fromNetworkId, to_network_id AS toNetworkId, from_stop_id AS fromStopId, to_stop_id AS toStopId FROM fare_leg_join_rules",
      ),
      fareTransferRules: all(
        `SELECT from_leg_group_id AS fromLegGroupId, to_leg_group_id AS toLegGroupId, transfer_count AS transferCount,
                duration_limit AS durationLimit, duration_limit_type AS durationLimitType, fare_transfer_type AS fareTransferType,
                fare_product_id AS fareProductId FROM fare_transfer_rules`,
      ),
    };
    return this.fareCache;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}

/** Six parallel growable Int32 columns (capacity doubles). */
class ConnectionColumns {
  length = 0;
  dep: Int32Array;
  arr: Int32Array;
  ds: Int32Array;
  as: Int32Array;
  tr: Int32Array;
  sq: Int32Array;
  lim: Uint8Array;
  constructor(capacity: number) {
    const c = Math.max(16, capacity);
    this.dep = new Int32Array(c);
    this.arr = new Int32Array(c);
    this.ds = new Int32Array(c);
    this.as = new Int32Array(c);
    this.tr = new Int32Array(c);
    this.sq = new Int32Array(c);
    this.lim = new Uint8Array(c);
  }
  /** Append raw connection rows [dep, arr, depStop, arrStop, trip, seq, limits], times shifted by -shift. */
  append(rows: number[][], shift: number): void {
    const n = rows.length;
    if (this.length + n > this.dep.length) this.grow(this.length + n);
    const { dep, arr, ds, as, tr, sq, lim } = this;
    let i = this.length;
    for (let k = 0; k < n; k++, i++) {
      const r = rows[k]!;
      dep[i] = r[0]! - shift;
      arr[i] = r[1]! - shift;
      ds[i] = r[2]!;
      as[i] = r[3]!;
      tr[i] = r[4]!;
      sq[i] = r[5]!;
      lim[i] = r[6]!;
    }
    this.length = i;
  }
  private grow(min: number): void {
    const c = Math.max(this.dep.length * 2, min);
    const len = this.length;
    const g = (a: Int32Array) => {
      const b = new Int32Array(c);
      b.set(a.subarray(0, len));
      return b;
    };
    this.dep = g(this.dep);
    this.arr = g(this.arr);
    this.ds = g(this.ds);
    this.as = g(this.as);
    this.tr = g(this.tr);
    this.sq = g(this.sq);
    const lim = new Uint8Array(c);
    lim.set(this.lim.subarray(0, len));
    this.lim = lim;
  }
}

/** Open a built store file. */
export function openStore(path: string, opts: OpenStoreOptions = {}): SqliteStore {
  return new SqliteStore(path, opts);
}

/** Open the store that <dataDir>/store/<regionId>/current.json points to. */
export function openCurrentStore(regionId: string, dataDir: string, opts: Omit<OpenStoreOptions, "regionId"> = {}): SqliteStore {
  const pointer = readPointer(dataDir, regionId);
  if (!pointer) throw new Error(`No store built for region '${regionId}' under ${dataDir} (run: npm run ingest)`);
  return new SqliteStore(resolvePointerDb(dataDir, pointer), { ...opts, regionId });
}
