/**
 * SqliteStore — StaticStore over a store built by ingest.ts. Read-only; every query is
 * index-backed (see test/store/query-plan.test.ts for the regression guard).
 */
import Database from "better-sqlite3";
import type { StopNameVocabulary } from "../config/types.js";
import type { StaticProvenance } from "../core/types.js";
import { addDays, weekdayIndex } from "../core/time.js";
import { routeServiceEnds, serviceDateRange, type RouteServiceEnd, type StoreMeta } from "./ingest.js";
import { readPointer, resolvePointerDb } from "./layout.js";
import { CONNECTION_BLOCK_IDS } from "./schema.js";
import { boundingBox, compileVocabulary, haversineM, isGenericToken, nameTokens, type CompiledVocabulary } from "./text.js";
import type {
  ConnectionWindowOptions,
  ConnectionBatch,
  FareTables,
  FeedServiceRange,
  Footpath,
  RouteRow,
  ScheduledDeparture,
  StaticStore,
  StopPlaceRow,
  StopRow,
  StopTimeRow,
  TripRow,
} from "./types.js";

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
  tripById: `SELECT t.trip_idx, t.trip_id, r.route_id, s.service_id, t.headsign, t.direction_id, t.feed_id, t.short_name
    FROM trips t JOIN routes r ON r.route_idx = t.route_idx JOIN services s ON s.service_idx = t.service_idx
    WHERE t.trip_id = ?`,
  tripsByShortName: `SELECT t.trip_idx, t.trip_id, r.route_id, s.service_id, t.headsign, t.direction_id, t.feed_id, t.short_name
    FROM trips t JOIN routes r ON r.route_idx = t.route_idx JOIN services s ON s.service_idx = t.service_idx
    WHERE t.short_name = ? ORDER BY t.trip_id`,
  stopPlaces: `SELECT stop_id, catalogue_code, catalogue_name, municipality, province, commercial_group FROM stop_places ORDER BY stop_id`,
  tripIdByIdx: `SELECT trip_id FROM trips WHERE trip_idx = ?`,
  tripStopTimes: `SELECT st.stop_seq, st.arr, st.dep, st.interp, st.pd, s.stop_id FROM stop_times st JOIN stops s ON s.stop_idx = st.stop_idx
    WHERE st.trip_idx = ? ORDER BY st.stop_seq`,
  serviceIdx: `SELECT service_idx FROM services WHERE service_id = ?`,
  calendarOf: `SELECT days, start_date, end_date FROM calendar WHERE service_idx = ?`,
  calendarDateOf: `SELECT exception_type FROM calendar_dates WHERE service_idx = ? AND date = ?`,
  calendarActiveRange: `SELECT service_idx, days FROM calendar WHERE start_date <= ? AND end_date >= ?`,
  calendarDatesOn: `SELECT service_idx, exception_type FROM calendar_dates WHERE date = ?`,
  departures: `SELECT st.trip_idx, st.stop_seq, st.arr, st.dep, st.interp, st.pd, t.trip_id, t.service_idx, t.headsign, t.last_seq, r.route_id
    FROM stop_times st JOIN trips t ON t.trip_idx = st.trip_idx JOIN routes r ON r.route_idx = t.route_idx
    WHERE st.stop_idx = ? AND st.dep BETWEEN ? AND ?`,
  connections: `SELECT n, data FROM connection_blocks WHERE id BETWEEN ? AND ?`,
  footpaths: `SELECT to_idx, seconds, published FROM footpaths WHERE from_idx = ?`,
} as const;

interface TripDbRow {
  trip_id: string; route_id: string; service_id: string; headsign: string | null; direction_id: number | null; feed_id: string; short_name: string | null;
}
const toTrip = (r: TripDbRow): TripRow => ({
  tripId: r.trip_id, routeId: r.route_id, serviceId: r.service_id, headsign: r.headsign, directionId: r.direction_id, feedId: r.feed_id, shortName: r.short_name,
});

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

/** Entries per timetable lookup memo (see SqliteStore.tripMemo); stop times are larger, about 2–3 KB per trip. */
const MEMO_ROWS = 20_000;
const MEMO_STOP_TIMES = 5_000;

/** Bounded memo: past `max` entries the oldest-inserted one is evicted. */
function memo<V>(m: Map<string, V>, key: string, max: number, load: () => V): V {
  if (m.has(key)) return m.get(key) as V;
  const v = load();
  if (m.size >= max) m.delete(m.keys().next().value!);
  m.set(key, v);
  return v;
}

const frozenRows = <T extends object>(rows: T[]): T[] => Object.freeze(rows.map((r) => Object.freeze(r))) as T[];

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
  private routeEnds: RouteServiceEnd[] | null = null;
  private readonly prefixRangeCache = new Map<string, { firstServiceDate: string | null; lastServiceDate: string | null } | null>();
  /** Largest window seen so far: initial column capacity for the next one (avoids regrowth). */
  private connectionsHint = 4096;
  /** trip_twins by trip index (loaded on first use; empty when no feed declares a trainIdentity). */
  private twinsByTrip: Map<number, Array<{ idx: number; preferred: boolean; shared: number }>> | null = null;
  /** Trip id → index of every trip that has a twin (loaded on first trainTwins call). */
  private twinIds: { byId: Map<string, number>; byIdx: Map<number, string> } | null = null;
  /** 1 at trip indexes that have a preferred twin (null: none in this store). */
  private aliasTrips: Uint8Array | null = null;
  /** service_idx → [first, last] connection departure (seconds of its service day), area mask, national (0/1). */
  private spans: Map<number, [number, number, number, number]> | null = null;
  /**
   * Per-store memos filled on demand: a plan with live data looks up the id of every trip in its window (74 k on a long
   * spain search) and the footpaths of every stop it reaches, and the next plans read mostly the same ones. Full, they
   * hold every trip id (about 40 MB of heap on the spain store) and every footpath (about 25 MB).
   */
  private readonly tripIds: Array<string | undefined> = [];
  private readonly footpathMemo: Array<readonly Footpath[] | undefined> = [];
  /**
   * Timetable lookups that live data repeats for the same trains at every feed refresh (about every 15 s): resolving
   * each trip update to its trip and building the train list read the same trips, stop times and calendars again.
   * Static data only (live values are never memoized); results are frozen, so no caller can change a shared one.
   */
  private readonly tripMemo = new Map<string, TripRow | undefined>();
  private readonly shortNameMemo = new Map<string, TripRow[]>();
  private readonly stopTimesMemo = new Map<string, StopTimeRow[]>();
  private readonly activeMemo = new Map<string, boolean>();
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
    // Row by row, for one-off scans (coverage facts, map segments, tests). Its own connection: better-sqlite3 cannot
    // run a query while another one is being read.
    const blocksAt = path;
    this.db.table("connections", {
      columns: ["service_idx", "dep_time", "arr_time", "dep_stop_idx", "arr_stop_idx", "trip_idx", "dep_seq", "pd"],
      *rows() {
        const aux = new Database(blocksAt, { readonly: true, fileMustExist: true });
        try {
          for (const [id, n, data] of aux.prepare("SELECT id, n, data FROM connection_blocks").raw(true).iterate() as Iterable<[number, number, Buffer]>) {
            const b = unpackBlock(data, n);
            const svc = Math.floor(id / CONNECTION_BLOCK_IDS);
            for (let k = 0; k < n; k++) yield [svc, b.dep[k]!, b.arr[k]!, b.ds[k]!, b.as[k]!, b.tr[k]!, b.sq[k]!, b.pd[k]!];
          }
        } finally {
          aux.close();
        }
      },
    });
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
      ...(this.meta.skippedFeeds?.length ? { skippedFeeds: this.meta.skippedFeeds } : {}),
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
    return memo(this.tripMemo, tripId, MEMO_ROWS, () => {
      const r = this.stmts.tripById.get(tripId) as TripDbRow | undefined;
      return r ? Object.freeze(toTrip(r)) : undefined;
    });
  }

  tripsByShortName(shortName: string): TripRow[] {
    return memo(this.shortNameMemo, shortName, MEMO_ROWS, () => frozenRows((this.stmts.tripsByShortName.all(shortName) as TripDbRow[]).map(toTrip)));
  }

  /** Distinct (from stop, to stop, feed of the trip) pairs over every connection: a one-off scan, for map backgrounds. */
  distinctSegments(): Array<[string, string, string]> {
    const rows = this.db
      .prepare("SELECT DISTINCT c.dep_stop_idx AS a, c.arr_stop_idx AS b, t.feed_id AS f FROM connections c JOIN trips t ON t.trip_idx = c.trip_idx")
      .raw(true)
      .all() as Array<[number, number, string]>;
    return rows.map(([a, b, f]) => [this.stopIdOf(a), this.stopIdOf(b), f]);
  }

  private tokenCache: string[] | null = null;
  nameTokenVocabulary(): string[] {
    if (!this.tokenCache) {
      const set = new Set<string>();
      for (const r of this.db.prepare("SELECT name FROM stops").iterate() as Iterable<{ name: string }>) {
        for (const t of nameTokens(r.name, this.vocab)) set.add(t);
      }
      this.tokenCache = [...set].sort();
    }
    return this.tokenCache;
  }

  private placesCache: StopPlaceRow[] | null = null;
  stopPlaces(): StopPlaceRow[] {
    this.placesCache ??= (
      this.stmts.stopPlaces.all() as Array<{
        stop_id: string; catalogue_code: string; catalogue_name: string | null; municipality: string | null; province: string | null; commercial_group: string | null;
      }>
    ).map((r) => ({
      stopId: r.stop_id,
      catalogueCode: r.catalogue_code,
      catalogueName: r.catalogue_name,
      municipality: r.municipality,
      province: r.province,
      commercialGroup: r.commercial_group,
    }));
    return this.placesCache;
  }

  tripStopTimes(tripId: string): StopTimeRow[] {
    return memo(this.stopTimesMemo, tripId, MEMO_STOP_TIMES, () => frozenRows(this.loadTripStopTimes(tripId)));
  }

  private loadTripStopTimes(tripId: string): StopTimeRow[] {
    const idx = this.tripIndexOf(tripId);
    if (idx === undefined) return [];
    return (this.stmts.tripStopTimes.all(idx) as Array<{ stop_seq: number; arr: number; dep: number; interp: number; pd: number; stop_id: string }>).map((r) => ({
      tripId,
      stopId: r.stop_id,
      stopSequence: r.stop_seq,
      arrivalSeconds: r.arr,
      departureSeconds: r.dep,
      interpolated: r.interp === 1,
      ...(r.pd % 4 ? { pickupType: r.pd % 4 } : {}),
      ...(r.pd >> 2 ? { dropOffType: r.pd >> 2 } : {}),
    }));
  }

  isServiceActive(serviceId: string, serviceDate: string): boolean {
    return memo(this.activeMemo, `${serviceId}|${serviceDate}`, MEMO_ROWS, () => this.loadServiceActive(serviceId, serviceDate));
  }

  private loadServiceActive(serviceId: string, serviceDate: string): boolean {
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

  private twins(): Map<number, Array<{ idx: number; preferred: boolean; shared: number }>> {
    if (!this.twinsByTrip) {
      this.twinsByTrip = new Map();
      const rows = this.db.prepare("SELECT trip_idx, twin_idx, preferred, shared FROM trip_twins ORDER BY trip_idx, preferred DESC, shared DESC, twin_idx").raw().all() as Array<[number, number, number, number]>;
      for (const [t, w, p, n] of rows) {
        let list = this.twinsByTrip.get(t);
        if (!list) this.twinsByTrip.set(t, (list = []));
        list.push({ idx: w, preferred: p === 1, shared: n });
        if (p === 1) {
          if (!this.aliasTrips || this.aliasTrips.length <= t) {
            const grown = new Uint8Array(Math.max(t + 1, (this.aliasTrips?.length ?? 0) * 2));
            if (this.aliasTrips) grown.set(this.aliasTrips);
            this.aliasTrips = grown;
          }
          this.aliasTrips[t] = 1;
        }
      }
    }
    return this.twinsByTrip;
  }

  /** Preferred twins first, then by stop events in common: a deterministic order for overlapping twins. */
  trainTwins(tripId: string): Array<{ tripId: string; preferred: boolean; shared: number }> {
    const twins = this.twins();
    if (twins.size === 0) return [];
    if (!this.twinIds) {
      const rows = this.db.prepare("SELECT DISTINCT t.trip_idx, t.trip_id FROM trip_twins w JOIN trips t ON t.trip_idx = w.trip_idx").raw().all() as Array<[number, string]>;
      this.twinIds = { byId: new Map(rows.map(([i, id]) => [id, i])), byIdx: new Map(rows) };
    }
    const idx = this.twinIds.byId.get(tripId);
    if (idx === undefined) return [];
    return (twins.get(idx) ?? []).map((w) => ({ tripId: this.twinIds!.byIdx.get(w.idx)!, preferred: w.preferred, shared: w.shared }));
  }

  departuresAtStops(stopIds: string[], date: string, fromSeconds: number, toSeconds: number, limit: number): ScheduledDeparture[] {
    if (limit <= 0 || toSeconds < fromSeconds) return [];
    const prevDate = addDays(date, -1);
    const days: Array<{ serviceDate: string; shift: number; active: Set<number> }> = [
      { serviceDate: date, shift: 0, active: this.activeServices(date) },
      { serviceDate: prevDate, shift: 86_400, active: this.activeServices(prevDate) },
    ];
    const out: ScheduledDeparture[] = [];
    const tripIdxOf = new Map<ScheduledDeparture, number>();
    const setDownOnly = new Set<ScheduledDeparture>();
    for (const stopId of new Set(stopIds)) {
      const idx = this.stopIndex.get(stopId);
      if (idx === undefined) continue;
      for (const d of days) {
        const rows = this.stmts.departures.all(idx, fromSeconds + d.shift, toSeconds + d.shift) as Array<{
          trip_idx: number; stop_seq: number; arr: number; dep: number; interp: number; pd: number; trip_id: string; service_idx: number;
          headsign: string | null; last_seq: number | null; route_id: string;
        }>;
        for (const r of rows) {
          if (!d.active.has(r.service_idx)) continue;
          const last = r.last_seq === r.stop_seq;
          const row: ScheduledDeparture = {
            tripId: r.trip_id,
            routeId: r.route_id,
            stopId,
            stopSequence: r.stop_seq,
            serviceDate: d.serviceDate,
            arrivalSeconds: r.arr - d.shift,
            departureSeconds: r.dep - d.shift,
            headsign: r.headsign,
            isLastStop: last,
            timeInterpolated: r.interp === 1,
            ...(r.pd % 4 ? { pickupType: r.pd % 4 } : {}),
          };
          out.push(row);
          tripIdxOf.set(row, r.trip_idx);
          if (r.pd % 4 === 1 && !last) setDownOnly.add(row);
        }
      }
    }
    this.mergeTwinDepartures(out, tripIdxOf, (r) => r.isLastStop || setDownOnly.has(r));
    // Boarding not allowed here (GTFS pickup_type 1): not a departure, though it may name its train on a boardable twin's
    // row (merged above). A last stop stays (an arrival, isLastStop).
    if (setDownOnly.size) out.splice(0, out.length, ...out.filter((r) => !setDownOnly.has(r)));
    out.sort((a, b) => a.departureSeconds - b.departureSeconds || (a.tripId < b.tripId ? -1 : a.tripId > b.tripId ? 1 : 0));
    return out.slice(0, limit);
  }

  /**
   * One row per physical train: a row whose trip has a preferred twin departing from the same stop at the
   * same time on the same day is dropped, and named on the twin's row (alsoRunsAs). Never behind a row
   * that cannot be boarded there (it ends there, or picks nobody up) while this one can.
   */
  private mergeTwinDepartures(out: ScheduledDeparture[], tripIdxOf: Map<ScheduledDeparture, number>, noBoarding: (r: ScheduledDeparture) => boolean): void {
    const twins = this.twins();
    if (twins.size === 0) return;
    const at = new Map<string, ScheduledDeparture[]>();
    const key = (r: ScheduledDeparture) => `${r.serviceDate}|${r.stopId}|${r.departureSeconds}`;
    for (const r of out) if (twins.has(tripIdxOf.get(r)!)) at.set(key(r), [...(at.get(key(r)) ?? []), r]);
    const drop = new Set<ScheduledDeparture>();
    for (const rows of at.values()) {
      if (rows.length < 2) continue;
      for (const r of rows) {
        const preferred = new Set((twins.get(tripIdxOf.get(r)!) ?? []).filter((w) => w.preferred).map((w) => w.idx));
        const keep = rows.find((q) => q !== r && !drop.has(q) && preferred.has(tripIdxOf.get(q)!) && (!noBoarding(q) || noBoarding(r)));
        if (!keep) continue;
        drop.add(r);
        (keep.alsoRunsAs ??= []).push({ tripId: r.tripId, routeId: r.routeId, headsign: r.headsign, stopSequence: r.stopSequence });
      }
    }
    if (drop.size === 0) return;
    const kept = out.filter((r) => !drop.has(r));
    out.length = 0;
    out.push(...kept);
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
    const memo = this.tripIds[index];
    if (memo !== undefined) return memo;
    const r = this.stmts.tripIdByIdx.get(index) as { trip_id: string } | undefined;
    if (!r) throw new RangeError(`No trip with index ${index}`);
    return (this.tripIds[index] = r.trip_id);
  }

  tripIndexOf(tripId: string): number | undefined {
    const r = this.stmts.tripById.get(tripId) as { trip_idx: number } | undefined;
    return r?.trip_idx;
  }

  connectionsInWindow(date: string, fromSeconds: number, toSeconds: number, opts?: ConnectionWindowOptions): ConnectionBatch {
    const prevDate = addDays(date, -1);
    // Blocks are fetched one service at a time (one rowid range of hourly blocks, schema.ts) and copied into Int32
    // columns sized from the largest window seen; the first and last block are cut to the window.
    const cols = new ConnectionColumns(this.connectionsHint);
    const serviceDateOfTrip = new Map<number, string>();
    const stmt = this.stmts.connections;
    stmt.raw(true);
    try {
      this.spans ??= new Map(
        (this.db.prepare("SELECT service_idx, min_dep, max_dep, area_mask, national FROM service_spans").raw().all() as Array<[number, number, number, number, number]>).map(
          ([s, a, b, m, n]) => [s, [a, b, m, n]],
        ),
      );
      const spans = this.spans;
      const layers = opts?.layers?.map((l) => ({ ...l, from: Math.max(l.from, fromSeconds), to: Math.min(l.to, toSeconds) }));
      const pass = (serviceDate: string, shift: number): void => {
        for (const sIdx of this.activeServices(serviceDate)) {
          const sp = spans.get(sIdx);
          if (!sp) continue;
          // With layers: the widest window of the layers this service is in, none if it is in none.
          let lo = fromSeconds;
          let hi = toSeconds;
          if (layers) {
            lo = Infinity;
            hi = -Infinity;
            for (const l of layers) {
              if (!((l.national && sp[3] === 1) || ((l.areaMask ?? 0) & sp[2]) !== 0)) continue;
              if (l.from < lo) lo = l.from;
              if (l.to > hi) hi = l.to;
            }
            if (lo > hi) continue;
          }
          // Each per-service query costs ~15 µs even when empty: skip services whose departures miss the window.
          const a = lo + shift;
          const b = hi + shift;
          if (sp[1] < a || sp[0] > b) continue;
          const first = sIdx * CONNECTION_BLOCK_IDS;
          const blocks = stmt.all(first + Math.max(0, Math.floor(a / 3600)), first + Math.min(CONNECTION_BLOCK_IDS - 1, Math.floor(b / 3600))) as Array<[number, Buffer]>;
          for (const [n, data] of blocks) {
            const block = unpackBlock(data, n);
            const i0 = block.dep[0]! >= a ? 0 : firstAtOrAfter(block.dep, a);
            const i1 = block.dep[n - 1]! <= b ? n : firstAtOrAfter(block.dep, b + 1);
            if (i0 >= i1) continue;
            cols.appendBlock(block, i0, i1, shift);
            for (let k = i0; k < i1; k++) serviceDateOfTrip.set(block.tr[k]!, serviceDate);
          }
        }
      };
      pass(date, 0);
      // Previous service day: trips past midnight (times >= 86400), shifted by -86400. Works for
      // negative fromSeconds too (a prev-day 23:50 departure appears at -600).
      pass(prevDate, 86_400);
      // Next service day (opt-in): its trips appear at +86400 when the window runs past midnight.
      if (opts?.nextServiceDay && toSeconds >= 86_400) pass(addDays(date, 1), -86_400);
    } finally {
      stmt.raw(false);
    }

    const n = cols.length;
    this.connectionsHint = Math.max(this.connectionsHint, n);
    const { dep, arr, ds, as, tr, sq, pd } = cols;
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
    // Same departure time: a trip with a preferred twin goes after the others, so where both representations of
    // one train offer the same ride the scan (first strict improvement wins) takes the preferred one.
    this.twins();
    const flags = this.aliasTrips;
    if (flags) {
      const alias = (i: number) => (flags[tr[i]!] ?? 0) === 1;
      for (let k = 0; k < n; k++) {
        if (!alias(order[k]!)) continue;
        let s = k;
        while (s > 0 && dep[order[s - 1]!] === dep[order[k]!]) s--;
        let e = k + 1;
        while (e < n && dep[order[e]!] === dep[order[k]!]) e++;
        const run = Array.from(order.subarray(s, e));
        order.set([...run.filter((i) => !alias(i)), ...run.filter(alias)], s);
        k = e - 1;
      }
    }
    const batch: ConnectionBatch & { pd: Uint8Array } = {
      length: n,
      depStop: new Int32Array(n),
      arrStop: new Int32Array(n),
      depTime: new Int32Array(n),
      arrTime: new Int32Array(n),
      trip: new Int32Array(n),
      depSeq: new Int32Array(n),
      pd: new Uint8Array(n),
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
      batch.pd[k] = pd[i]!;
    }
    return batch;
  }

  footpathsFrom(stopIndex: number): readonly Footpath[] {
    let f = this.footpathMemo[stopIndex];
    if (!f) {
      const rows = this.stmts.footpaths.all(stopIndex) as Array<{ to_idx: number; seconds: number; published: number }>;
      f = Object.freeze(rows.map((r) => Object.freeze({ toStop: r.to_idx, seconds: r.seconds, published: r.published === 1 })));
      this.footpathMemo[stopIndex] = f;
    }
    return f;
  }

  feedServiceRanges(): FeedServiceRange[] {
    this.rangeCache ??= this.meta.feeds.map((f) => {
      // Stores built before the range was recorded in meta: compute it (small, once per open).
      const range = f.lastServiceDate !== undefined ? { first: f.firstServiceDate, last: f.lastServiceDate } : serviceDateRange(this.db, f.feedId);
      return { feedId: f.feedId, idPrefix: f.idPrefix ?? null, firstServiceDate: range.first, lastServiceDate: range.last };
    });
    return this.rangeCache.map((r) => ({ ...r }));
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
    // Computed at ingest (meta 'route-service-ends'); a store built before that runs the scan once (about 1.4 s on spain).
    this.routeEnds ??= (() => {
      const row = this.db.prepare("SELECT value FROM meta WHERE key = 'route-service-ends'").get() as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as RouteServiceEnd[]) : routeServiceEnds(this.db);
    })();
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

/** Seven parallel growable Int32 columns (capacity doubles). */
/** One connection block's columns (schema.ts: connection_blocks), as views over its blob. */
interface Block {
  dep: Int32Array;
  arr: Int32Array;
  ds: Int32Array;
  as: Int32Array;
  tr: Int32Array;
  sq: Int32Array;
  pd: Uint8Array;
}

function unpackBlock(data: Buffer, n: number): Block {
  // Each blob comes in its own ArrayBuffer, so the int32 views are aligned; copy in case one ever is not.
  const bytes = data.byteOffset % 4 === 0 ? data : Uint8Array.prototype.slice.call(data);
  const col = (c: number) => new Int32Array(bytes.buffer, bytes.byteOffset + 4 * c * n, n);
  return { dep: col(0), arr: col(1), ds: col(2), as: col(3), tr: col(4), sq: col(5), pd: new Uint8Array(bytes.buffer, bytes.byteOffset + 24 * n, n) };
}

/** First index of an ascending array whose value is >= v (length when none). */
function firstAtOrAfter(a: Int32Array, v: number): number {
  let lo = 0;
  let hi = a.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid]! < v) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

class ConnectionColumns {
  length = 0;
  dep: Int32Array;
  arr: Int32Array;
  ds: Int32Array;
  as: Int32Array;
  tr: Int32Array;
  sq: Int32Array;
  pd: Int32Array;
  constructor(capacity: number) {
    const c = Math.max(16, capacity);
    this.dep = new Int32Array(c);
    this.arr = new Int32Array(c);
    this.ds = new Int32Array(c);
    this.as = new Int32Array(c);
    this.tr = new Int32Array(c);
    this.sq = new Int32Array(c);
    this.pd = new Int32Array(c);
  }
  /** Append connections [i0, i1) of a block, times shifted by -shift. */
  appendBlock(b: Block, i0: number, i1: number, shift: number): void {
    const n = i1 - i0;
    if (this.length + n > this.dep.length) this.grow(this.length + n);
    const at = this.length;
    this.dep.set(b.dep.subarray(i0, i1), at);
    this.arr.set(b.arr.subarray(i0, i1), at);
    this.ds.set(b.ds.subarray(i0, i1), at);
    this.as.set(b.as.subarray(i0, i1), at);
    this.tr.set(b.tr.subarray(i0, i1), at);
    this.sq.set(b.sq.subarray(i0, i1), at);
    this.pd.set(b.pd.subarray(i0, i1), at);
    if (shift !== 0) {
      for (let k = at; k < at + n; k++) {
        this.dep[k]! -= shift;
        this.arr[k]! -= shift;
      }
    }
    this.length = at + n;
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
    this.pd = g(this.pd);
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
