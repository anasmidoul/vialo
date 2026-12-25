/**
 * Streaming static GTFS (+ GTFS-Fares v2) ingestion into a versioned SQLite store.
 *
 * Memory discipline: every file is streamed row by row into prepared INSERTs inside batched
 * transactions. Nothing proportional to stop_times / calendar_dates is held in JS; the largest
 * in-memory structures are the stop-id registry (~45k entries) and the (stop, route) pair set.
 * Only one trip's stop_times are buffered at a time (to sort and interpolate them).
 *
 * shapes.txt is skipped entirely: nothing in V1 draws geometry or needs shape distances.
 *
 * Per-feed rules (StaticFeedConfig): idPrefix on every id, trimFields, includeRouteIdPattern
 * (against the un-prefixed route_id), excludeAgencyIds (routes/trips dropped, stops kept).
 * A feed with includeRouteIdPattern only contributes stops referenced by its kept trips (+ their
 * parent stations). On multi-feed id collisions the earlier feed's stop row wins (counted as merged).
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import Database from "better-sqlite3";
import type { PlannerConfig, RegionConfig, StaticFeedConfig, StopNameVocabulary } from "../config/types.js";
import { parseGtfsTime, toLocal } from "../core/time.js";
import { readCsv, type CsvRow } from "./csv.js";
import { acquireIngestLock, DB_FILE_NAME, pruneDownloads, pruneStores, regionStoreDir, writePointer } from "./layout.js";
import { BASE_DDL, CONNECTION_BLOCK_IDS, CONNECTIONS_STAGING_DDL, POST_LOAD_DDL, SCHEMA_VERSION } from "./schema.js";
import { resolveFeedSource, type FeedSource } from "./source.js";
import { CONN_NO_DROP_OFF, CONN_NO_PICKUP, planningBits } from "./types.js";
import { decodeCatalogue, joinCatalogue, loadCatalogue, parseCatalogue, type CatalogueReport, type CatalogueRow } from "./place-catalogue.js";
import { boundingBox, compileVocabulary, haversineM, normalizeName, type CompiledVocabulary } from "./text.js";
import { currencyMinorDigits, parseAmountExact } from "../fares/money.js";

const BATCH_ROWS = 25_000;
/** Cap on concrete trips generated from one frequencies.txt template trip (untrusted input). */
/**
 * A hop whose arrival is less than a minute before the previous stop's departure is sub-minute rounding in the source
 * (e.g. CRTM: first stop departs hh:mm:01, next stop arrives hh:mm:00): planned as a zero-duration hop, counted.
 * Larger backward jumps are left out of planning, counted.
 */
export const SUBMINUTE_BACKWARD_TOLERANCE_S = 59;

/** stop_times.pd of a row where the vehicle neither picks up nor sets down (a timing point): not a stop of the route. */
const PD_PASS_ONLY = 1 + 4 * 1;

/** stop_times.pd: GTFS pickup_type + 4 × drop_off_type; empty or out-of-range values are 0 (regular), as GTFS says for empty. */
export function pdOf(pickup: number | null, dropOff: number | null): number {
  const v = (x: number | null) => (x !== null && x >= 0 && x <= 3 ? x : 0);
  return v(pickup) + 4 * v(dropOff);
}
/** Two timetables' times for one train at one station agree within this (dwell rounding, terminus padding aside). */
const TWIN_TIME_TOLERANCE_S = 120;
/**
 * StaticFeedConfig.duplicateTrips, measured on ALSA against CRTM and ATM (docs/operators/ouigo-alsa.md): the same bus's
 * stops lie within 150 m in both files, and its times further on drift apart (each publisher's own running times).
 */
const DUPLICATE_STOP_RADIUS_M = 150;
const DUPLICATE_TIME_TOLERANCE_S = 600;
/** A line label as two publishers write it: first word, lower case, without an "L"/"L-" before a digit ("L-4 TorPqC" → "4"). */
export function lineLabelKey(label: string | null | undefined): string {
  const word = (label ?? "").trim().toLowerCase().split(/\s+/)[0] ?? "";
  return word.replace(/^l-?(?=\d)/, "");
}
export const MAX_FREQUENCY_TRIPS_PER_TEMPLATE = 2000;
/** Cap on concrete trips generated from frequencies.txt across one whole feed (untrusted input). */
export const MAX_FREQUENCY_TRIPS_PER_FEED = 200_000;

/**
 * Service-date range of a feed's services: min/max over calendar start/end dates and
 * calendar_dates additions. Null when the feed has no calendar data.
 */
export function serviceDateRange(db: Database.Database, feedId: string): { first: string | null; last: string | null } {
  const r = db
    .prepare(
      `SELECT min(d) AS first, max(d) AS last FROM (
         SELECT c.start_date AS d FROM calendar c JOIN services s ON s.service_idx = c.service_idx WHERE s.feed_id = @feed
         UNION ALL SELECT c.end_date FROM calendar c JOIN services s ON s.service_idx = c.service_idx WHERE s.feed_id = @feed
         UNION ALL SELECT cd.date FROM calendar_dates cd JOIN services s ON s.service_idx = cd.service_idx
           WHERE s.feed_id = @feed AND cd.exception_type = 1)`,
    )
    .get({ feed: feedId }) as { first: number | null; last: number | null };
  return { first: r.first === null ? null : String(r.first), last: r.last === null ? null : String(r.last) };
}

export interface FeedCounts {
  agencies: number;
  routesKept: number;
  routesFiltered: number;
  tripsKept: number;
  tripsFiltered: number;
  /** Kept trips (from trips.txt) that had no stop_times rows. */
  tripsWithoutStopTimes: number;
  frequencyTemplates: number;
  /** Concrete trips created from frequencies.txt (`<trip_id>#<HH:MM:SS>`). */
  frequencyTripsExpanded: number;
  /**
   * Expansions refused because a template exceeded MAX_FREQUENCY_TRIPS_PER_TEMPLATE or the feed
   * exceeded MAX_FREQUENCY_TRIPS_PER_FEED.
   */
  frequencyTripsRejected: number;
  /** frequencies.txt rows not expanded because the feed is configured with frequencies: "ignore". */
  frequencyRowsIgnored: number;
  /**
   * Rows of this feed dropped because their id already belongs to an EARLIER feed (ids are global in
   * the store): route rows; trips whose service_id is another feed's; trips whose trip_id is another
   * feed's. Each non-zero count also has a warning. Set idPrefix on one of the feeds to avoid them.
   */
  idCollisions: { routes: number; services: number; trips: number };
  stopTimesKept: number;
  stopTimesFiltered: number;
  /** Rows whose times were missing and were interpolated (by shape_dist_traveled, else by index). */
  stopTimesInterpolated: number;
  /** Rows dropped: untimed rows before the first / after the last timed stop, duplicate sequences. */
  stopTimesDropped: number;
  /** Rows of a trip that re-appeared after its block was flushed (file not grouped by trip). */
  stopTimesNonContiguous: number;
  stopsKept: number;
  stopsFiltered: number;
  /** Stops already provided by an earlier feed (earlier row kept, not duplicated). */
  stopsMerged: number;
  /** Stop ids referenced by stop_times but absent from stops.txt (placeholder rows, no coordinates). */
  danglingStops: number;
  services: number;
  calendarRows: number;
  calendarDatesRows: number;
  transfersUsed: number;
  transfersSkipped: number;
  fareRows: Record<string, number>;
  fareRowsRejected: number;
}

export interface FeedIngestReport {
  feedId: string;
  /** sha256 of the zip, or of the concatenated per-file hashes of a directory. */
  version: string;
  source: string;
  sourceLastModified: string | null;
  counts: FeedCounts;
  durationMs: number;
  /** The feed's configured idPrefix (maps prefixed ids / operators back to this feed). */
  idPrefix: string | null;
  /**
   * Service-date range of the feed: min/max over calendar start/end dates and calendar_dates
   * additions (YYYYMMDD); null when the feed has no calendar. Queries past lastServiceDate are
   * beyond the static horizon.
   */
  firstServiceDate: string | null;
  lastServiceDate: string | null;
  /** Data problems found while ingesting (untrusted feed), e.g. fare products without currency. */
  warnings: string[];
}

export interface StoreTotals {
  stops: number;
  routes: number;
  trips: number;
  stopTimes: number;
  connections: number;
  connectionsDropped: number;
  footpaths: number;
  services: number;
  calendarDates: number;
  stopAreas: number;
}

/** JSON stored under meta key "store". */
/** Prefix of the ingest warning for a GTFS-Fares v1 feed (read by the fare tools to explain unknown fares). */
export const FARES_V1_WARNING_PREFIX = "fares-v1-unsupported";

export interface StoreMeta {
  regionId: string;
  storeVersion: string;
  schemaVersion: string;
  ingestedAt: string;
  feeds: FeedIngestReport[];
  totals: StoreTotals;
  /**
   * The stop-name vocabulary the full-text index was built with (null = none). The store searches
   * with exactly this one. Absent in stores built before it was recorded.
   */
  stopNameVocabulary?: StopNameVocabulary | null;
  /** Feeds left out of this build (optional feed without a usable source, or an expired timetable). Absent in older stores. */
  skippedFeeds?: SkippedFeed[];
  /** The station register joined to the stops (RegionConfig.placeCatalogue), or null. Absent in older stores. */
  placeCatalogue?: CatalogueReport | null;
}

export interface SkippedFeed {
  feedId: string;
  reason: "no-usable-source" | "expired";
  detail: string;
  /** Last calendar date of the bundle that was not loaded (expired feeds). */
  lastServiceDate: string | null;
}

export interface IngestOptions {
  region: RegionConfig;
  /** Root data dir (stores go to <dataDir>/store/<region>/, downloads to <dataDir>/downloads/). */
  dataDir: string;
  /** feedId → local zip or directory; bypasses the configured sources. */
  feedOverrides?: Record<string, string>;
  /** Never touch the network (also enabled by TRANSIT_MCP_OFFLINE=1). */
  offline?: boolean;
  /** Rebuild even if the store version already exists. */
  force?: boolean;
  /** After switching, keep only the 2 most recent store versions. */
  prune?: boolean;
  /** Do not switch current.json (build only). */
  noSwitch?: boolean;
  log?: (msg: string) => void;
  /** Epoch ms used as "today" for expiry checks (default: Date.now()). */
  now?: number;
  /** Override the untrusted-input caps (defaults: MAX_FREQUENCY_TRIPS_PER_TEMPLATE / _PER_FEED). */
  limits?: { frequencyTripsPerTemplate?: number; frequencyTripsPerFeed?: number };
}

export interface IngestResult {
  regionId: string;
  storeVersion: string;
  dbPath: string;
  reused: boolean;
  durationMs: number;
  meta: StoreMeta;
  pruned: string[];
}

function emptyCounts(): FeedCounts {
  return {
    agencies: 0, routesKept: 0, routesFiltered: 0, tripsKept: 0, tripsFiltered: 0, tripsWithoutStopTimes: 0,
    frequencyTemplates: 0, frequencyTripsExpanded: 0, frequencyTripsRejected: 0, frequencyRowsIgnored: 0,
    idCollisions: { routes: 0, services: 0, trips: 0 }, stopTimesKept: 0, stopTimesFiltered: 0,
    stopTimesInterpolated: 0, stopTimesDropped: 0, stopTimesNonContiguous: 0, stopsKept: 0, stopsFiltered: 0,
    stopsMerged: 0, danglingStops: 0, services: 0, calendarRows: 0, calendarDatesRows: 0, transfersUsed: 0,
    transfersSkipped: 0, fareRows: {}, fareRowsRejected: 0,
  };
}

function toInt(v: string | null): number | null {
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function toFloat(v: string | null): number | null {
  if (v === null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function fmtTime(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}`;
}

export function walkSeconds(distanceM: number, planner: PlannerConfig): number {
  return Math.max(1, Math.ceil((distanceM * planner.walkDetourFactor) / planner.walkSpeedMps));
}

interface RawStopTime {
  seq: number;
  arr: number | null;
  dep: number | null;
  stopId: string;
  dist: number | null;
  /** GTFS timepoint (0 approximate, 1 exact), null when the column is absent/empty. */
  timepoint?: number | null;
  /** GTFS pickup_type + 4 × drop_off_type (stop_times.pd); absent = 0, regular. */
  pd?: number;
  /** Set by interpolateTrip when the source row had neither arrival nor departure time. */
  interpolated?: boolean;
}

interface TimedStopTime {
  seq: number;
  arr: number;
  dep: number;
  stopId: string;
  /** Time is an estimate: the source row had empty arrival AND departure (not a published time). */
  interpolated: boolean;
  timepoint: number | null;
  pd: number;
}

/**
 * Sort a trip's rows, fill single missing arrival/departure from the other, and linearly
 * interpolate fully untimed rows between timed ones (by shape_dist_traveled when available,
 * otherwise by position). Untimed rows outside the first/last timed row are dropped.
 */
export function interpolateTrip(rows: RawStopTime[]): { rows: TimedStopTime[]; interpolated: number; dropped: number } {
  rows.sort((a, b) => a.seq - b.seq);
  let dropped = 0;
  const uniq: RawStopTime[] = [];
  for (const r of rows) {
    if (uniq.length && uniq[uniq.length - 1]!.seq === r.seq) {
      dropped++;
      continue;
    }
    if (r.arr === null && r.dep !== null) r.arr = r.dep;
    if (r.dep === null && r.arr !== null) r.dep = r.arr;
    uniq.push(r);
  }
  let first = -1;
  let last = -1;
  uniq.forEach((r, i) => {
    if (r.dep !== null) {
      if (first < 0) first = i;
      last = i;
    }
  });
  if (first < 0) return { rows: [], interpolated: 0, dropped: dropped + uniq.length };
  dropped += first + (uniq.length - 1 - last);
  const span = uniq.slice(first, last + 1);
  let interpolated = 0;
  let prev = 0;
  for (let i = 1; i < span.length; i++) {
    if (span[i]!.dep === null) continue;
    if (i - prev > 1) {
      const a = span[prev]!;
      const b = span[i]!;
      const t0 = a.dep!;
      const t1 = b.arr!;
      const useDist = a.dist !== null && b.dist !== null && b.dist > a.dist && span.slice(prev + 1, i).every((r) => r.dist !== null);
      for (let k = prev + 1; k < i; k++) {
        const r = span[k]!;
        const frac = useDist ? (r.dist! - a.dist!) / (b.dist! - a.dist!) : (k - prev) / (i - prev);
        const t = Math.round(t0 + Math.min(1, Math.max(0, frac)) * (t1 - t0));
        r.arr = t;
        r.dep = t;
        r.interpolated = true;
        interpolated++;
      }
    }
    prev = i;
  }
  return {
    rows: span.map((r) => ({
      seq: r.seq,
      arr: r.arr!,
      dep: r.dep!,
      stopId: r.stopId,
      interpolated: r.interpolated === true,
      timepoint: r.timepoint ?? null,
      pd: r.pd ?? 0,
    })),
    interpolated,
    dropped,
  };
}

interface StopEntry {
  idx: number;
  hasRow: boolean;
  feedId: string;
}

interface Frequency {
  start: number;
  end: number;
  headway: number;
}

interface TripGroup {
  tripId: string;
  routeIdx: number;
  serviceIdx: number;
  headsign: string | null;
  directionId: number | null;
  shortName: string | null;
  /** Set when the trip was already emitted earlier (non-contiguous rows). */
  lateIdx: number | null;
}

/** Builds one store database from a sequence of feeds. */
class StoreBuilder {
  private readonly stops = new Map<string, StopEntry>();
  private nextStopIdx = 0;
  private nextRouteIdx = 0;
  private nextTripIdx = 0;
  private nextServiceIdx = 0;
  private readonly serviceIdx = new Map<string, number>();
  /** Feed that defined each service id (a later feed reusing the id must not share its calendar). */
  private readonly serviceFeed = new Map<string, string>();
  private readonly stopRoutes = new Set<number>();
  private inTx = false;
  private pending = 0;
  /** The region's stop-name vocabulary, applied to the full-text index (recorded in meta). */
  private readonly vocab: CompiledVocabulary;

  private readonly limits: { perTemplate: number; perFeed: number };

  constructor(
    private readonly db: Database.Database,
    private readonly region: RegionConfig,
    private readonly log: (msg: string) => void,
    limits: IngestOptions["limits"] = {},
    /** Ingest day (YYYYMMDD): duplicateTrips compares the days from the day before on. */
    private readonly today = 0,
  ) {
    this.limits = {
      perTemplate: limits.frequencyTripsPerTemplate ?? MAX_FREQUENCY_TRIPS_PER_TEMPLATE,
      perFeed: limits.frequencyTripsPerFeed ?? MAX_FREQUENCY_TRIPS_PER_FEED,
    };
    this.vocab = compileVocabulary(region.stopNameVocabulary);
  }

  private begin(): void {
    if (!this.inTx) {
      this.db.exec("BEGIN");
      this.inTx = true;
      this.pending = 0;
    }
  }
  private commit(): void {
    if (this.inTx) {
      this.db.exec("COMMIT");
      this.inTx = false;
    }
  }
  private tick(n = 1): void {
    this.pending += n;
    if (this.pending >= BATCH_ROWS) {
      this.commit();
      this.begin();
    }
  }

  async ingestFeed(feed: StaticFeedConfig, src: FeedSource, version: string): Promise<FeedIngestReport> {
    const t0 = Date.now();
    const c = emptyCounts();
    const warnings: string[] = [];
    const prefix = feed.idPrefix ?? "";
    const P = (v: string | null): string | null => (v === null || v === "" ? null : prefix + v);
    const PP = (v: string): string => prefix + v;
    // Stop ids may live in another namespace than the feed's trips and routes (stopIdPrefix): one
    // station published by several feeds is then one stop.
    const stopPrefix = feed.stopIdPrefix ?? prefix;
    const S = (v: string | null): string | null => (v === null || v === "" ? null : stopPrefix + v);
    const SS = (v: string): string => stopPrefix + v;
    const db = this.db;
    const opts = { trimFields: feed.trimFields };
    const rows = async function* (name: string): AsyncGenerator<CsvRow> {
      if (!src.has(name)) return;
      yield* readCsv(await src.open(name), opts);
    };
    const log = (m: string) => this.log(`[${feed.id}] ${m}`);
    this.begin();

    // --- agency ---
    const insAgency = db.prepare("INSERT OR IGNORE INTO agencies (agency_id, name, feed_id) VALUES (?, ?, ?)");
    const agencyIds: string[] = [];
    for await (const r of rows("agency.txt")) {
      const id = PP(r.get("agency_id"));
      agencyIds.push(id);
      insAgency.run(id, r.opt("agency_name"), feed.id);
      c.agencies++;
    }
    const defaultAgency = agencyIds.length === 1 ? agencyIds[0]! : PP("");

    // --- routes ---
    const pattern = feed.includeRouteIdPattern ? new RegExp(feed.includeRouteIdPattern) : null;
    const excluded = new Set(feed.excludeAgencyIds);
    const routeIdx = new Map<string, number>();
    const dupLabel = feed.duplicateTrips ? new RegExp(feed.duplicateTrips.lineLabel) : null;
    const routeLabels = new Map<number, string>();
    const aliases = new Map(Object.entries(feed.duplicateTrips?.labelAliases ?? {}));
    const insRoute = db.prepare(
      "INSERT OR IGNORE INTO routes (route_idx, route_id, agency_id, short_name, long_name, route_type, color, feed_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for await (const r of rows("routes.txt")) {
      const raw = r.get("route_id");
      const agency = P(r.opt("agency_id")) ?? defaultAgency;
      if ((pattern && !pattern.test(raw)) || excluded.has(agency)) {
        c.routesFiltered++;
        continue;
      }
      const id = PP(raw);
      if (routeIdx.has(id)) continue;
      const idx = this.nextRouteIdx;
      const res = insRoute.run(idx, id, agency, r.opt("route_short_name"), r.opt("route_long_name"), toInt(r.opt("route_type")) ?? 3, r.opt("route_color"), feed.id);
      if (res.changes === 0) {
        c.idCollisions.routes++; // id already ingested by an earlier feed: the earlier route is kept
        continue;
      }
      this.nextRouteIdx++;
      routeIdx.set(id, idx);
      const own = dupLabel?.exec(r.opt("route_short_name") ?? "")?.[1];
      const label = own ? lineLabelKey(aliases.get(own) ?? own) : "";
      if (label) routeLabels.set(idx, label);
      c.routesKept++;
    }

    // --- frequencies (tiny by nature: a handful of template trips) ---
    const frequencies = new Map<string, Frequency[]>();
    const ignoreFrequencies = feed.frequencies === "ignore";
    for await (const r of rows("frequencies.txt")) {
      if (ignoreFrequencies) {
        c.frequencyRowsIgnored++;
        continue;
      }
      const start = parseGtfsTime(r.get("start_time"));
      const end = parseGtfsTime(r.get("end_time"));
      const headway = toInt(r.opt("headway_secs"));
      if (start === null || end === null || !headway || headway <= 0) continue;
      const id = PP(r.get("trip_id"));
      const list = frequencies.get(id) ?? [];
      list.push({ start, end, headway });
      frequencies.set(id, list);
    }

    // --- trips (staged; numbered in stop_times order) ---
    const insService = db.prepare("INSERT OR IGNORE INTO services (service_idx, service_id, feed_id) VALUES (?, ?, ?)");
    const insStage = db.prepare(
      "INSERT OR IGNORE INTO trips_stage (trip_id, route_idx, service_idx, headsign, direction_id, short_name) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const tripExists = db.prepare("SELECT 1 FROM trips WHERE trip_id = ?").pluck();
    const shortNameRe = feed.tripShortNamePattern ? new RegExp(feed.tripShortNamePattern) : null;
    const readsNumbers = feed.tripShortNameIsNumber === true || shortNameRe !== null;
    const shortNameOf = (r: CsvRow): string | null =>
      readsNumbers ? ((feed.tripShortNameIsNumber ? r.opt("trip_short_name") : null) ?? shortNameRe?.exec(r.get("trip_id"))?.[1] ?? null) : null;
    for await (const r of rows("trips.txt")) {
      const rIdx = routeIdx.get(PP(r.get("route_id")));
      if (rIdx === undefined) {
        c.tripsFiltered++;
        continue;
      }
      const sid = PP(r.get("service_id"));
      let sIdx = this.serviceIdx.get(sid);
      if (sIdx !== undefined && this.serviceFeed.get(sid) !== feed.id) {
        c.idCollisions.services++;
        continue;
      }
      if (tripExists.get(PP(r.get("trip_id"))) !== undefined) {
        c.idCollisions.trips++;
        continue;
      }
      if (sIdx === undefined) {
        sIdx = this.nextServiceIdx++;
        this.serviceIdx.set(sid, sIdx);
        this.serviceFeed.set(sid, feed.id);
        insService.run(sIdx, sid, feed.id);
        c.services++;
      }
      insStage.run(PP(r.get("trip_id")), rIdx, sIdx, r.opt("trip_headsign"), toInt(r.opt("direction_id")), shortNameOf(r));
      c.tripsKept++;
      this.tick();
    }

    // --- calendar (only services referenced by kept trips) ---
    const insCal = db.prepare("INSERT OR REPLACE INTO calendar (service_idx, days, start_date, end_date) VALUES (?, ?, ?, ?)");
    const dayCols = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
    // Only this feed's services: an earlier feed's calendar is never overwritten by a colliding id.
    const ownService = (sid: string) => (this.serviceFeed.get(sid) === feed.id ? this.serviceIdx.get(sid) : undefined);
    for await (const r of rows("calendar.txt")) {
      const sIdx = ownService(PP(r.get("service_id")));
      if (sIdx === undefined) continue;
      let days = 0;
      dayCols.forEach((d, i) => {
        if (r.get(d) === "1") days |= 1 << i;
      });
      const start = toInt(r.opt("start_date"));
      const end = toInt(r.opt("end_date"));
      if (start === null || end === null) continue;
      insCal.run(sIdx, days, start, end);
      c.calendarRows++;
      this.tick();
    }
    const insCalDate = db.prepare("INSERT OR REPLACE INTO calendar_dates (service_idx, date, exception_type) VALUES (?, ?, ?)");
    for await (const r of rows("calendar_dates.txt")) {
      const sIdx = ownService(PP(r.get("service_id")));
      if (sIdx === undefined) continue;
      const date = toInt(r.opt("date"));
      const type = toInt(r.opt("exception_type"));
      if (date === null || (type !== 1 && type !== 2)) continue;
      insCalDate.run(sIdx, date, type);
      c.calendarDatesRows++;
      this.tick();
    }

    // --- stops in another time zone (excludeStopTimezones): their trips are not loaded ---
    const otherZone = new Set<string>();
    const coords = new Map<string, [number, number]>();
    if (feed.excludeStopTimezones?.length || dupLabel) {
      const zones = new Set(feed.excludeStopTimezones ?? []);
      for await (const r of rows("stops.txt")) {
        if (zones.has(r.opt("stop_timezone") ?? "")) otherZone.add(SS(r.get("stop_id")));
        const lat = toFloat(r.opt("stop_lat"));
        const lon = toFloat(r.opt("stop_lon"));
        if (dupLabel && lat !== null && lon !== null) coords.set(SS(r.get("stop_id")), [lat, lon]);
      }
    }
    let otherZoneTrips = 0;
    // --- trips other feeds already publish (duplicateTrips): not loaded ---
    const isDuplicate = dupLabel ? this.duplicateTester(feed, coords, routeLabels) : null;
    let duplicateTrips = 0;
    const duplicateIds = new Set<string>();

    // --- stop_times (grouped by trip; one trip buffered at a time) ---
    const filteredStops = feed.includeRouteIdPattern !== null || otherZone.size > 0 || isDuplicate !== null;
    const referenced = new Set<string>();
    const stageLookup = db.prepare("SELECT route_idx, service_idx, headsign, direction_id, short_name FROM trips_stage WHERE trip_id = ?");
    const emittedLookup = db.prepare("SELECT trip_idx, route_idx FROM trips WHERE trip_id = ?");
    const insTrip = db.prepare(
      "INSERT INTO trips (trip_idx, trip_id, route_idx, service_idx, headsign, direction_id, feed_id, short_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const insStopTime = db.prepare("INSERT OR IGNORE INTO stop_times (trip_idx, stop_seq, stop_idx, arr, dep, interp, timepoint, pd) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
    const emittedTemplates = new Set<string>();
    let feedFrequencyCapHit = false;

    const stopIndexFor = (stopId: string): number => {
      let e = this.stops.get(stopId);
      if (!e) {
        e = { idx: this.nextStopIdx++, hasRow: false, feedId: feed.id };
        this.stops.set(stopId, e);
      }
      if (filteredStops) referenced.add(stopId);
      return e.idx;
    };

    const emitTrip = (tripId: string, g: TripGroup, timed: TimedStopTime[], offset: number): void => {
      const idx = this.nextTripIdx++;
      insTrip.run(idx, tripId, g.routeIdx, g.serviceIdx, g.headsign, g.directionId, feed.id, g.shortName);
      for (const st of timed) {
        const sIdx = stopIndexFor(st.stopId);
        insStopTime.run(idx, st.seq, sIdx, st.arr + offset, st.dep + offset, st.interpolated ? 1 : 0, st.timepoint, st.pd);
        if (st.pd !== PD_PASS_ONLY) this.stopRoutes.add(sIdx * 100_000 + g.routeIdx);
      }
      c.stopTimesKept += timed.length;
      this.tick(timed.length + 1);
    };

    let curTrip: string | null = null;
    let group: TripGroup | null = null;
    let buf: RawStopTime[] = [];
    const flush = (): void => {
      if (!group || buf.length === 0) {
        buf = [];
        return;
      }
      const g = group;
      if (otherZone.size > 0 && buf.some((st) => otherZone.has(st.stopId))) {
        c.stopTimesFiltered += buf.length;
        buf = [];
        if (g.lateIdx === null) otherZoneTrips++;
        return;
      }
      const { rows: timed, interpolated, dropped } = interpolateTrip(buf);
      buf = [];
      c.stopTimesInterpolated += interpolated;
      c.stopTimesDropped += dropped;
      if (g.lateIdx !== null) {
        for (const st of timed) {
          const sIdx = stopIndexFor(st.stopId);
          insStopTime.run(g.lateIdx, st.seq, sIdx, st.arr, st.dep, st.interpolated ? 1 : 0, st.timepoint, st.pd);
          if (st.pd !== PD_PASS_ONLY) this.stopRoutes.add(sIdx * 100_000 + g.routeIdx);
        }
        c.stopTimesNonContiguous += timed.length;
        return;
      }
      if (timed.length === 0) return;
      const freqs = frequencies.get(g.tripId);
      if (!freqs && isDuplicate?.(g.routeIdx, g.serviceIdx, timed)) {
        duplicateTrips++;
        duplicateIds.add(g.tripId);
        c.stopTimesFiltered += timed.length;
        return;
      }
      if (freqs) {
        c.frequencyTemplates++;
        emittedTemplates.add(g.tripId);
        const base = timed[0]!.dep;
        // Untrusted feed: a tiny headway over a long window, or many templates, must not explode
        // the store. Two budgets: per template and per feed.
        let emitted = 0;
        let overTemplate = false;
        for (const f of freqs) {
          for (let t = f.start; t < f.end; t += f.headway) {
            const overFeed = c.frequencyTripsExpanded >= this.limits.perFeed;
            if (emitted >= this.limits.perTemplate || overFeed) {
              c.frequencyTripsRejected += Math.ceil((f.end - t) / f.headway);
              if (overFeed && !feedFrequencyCapHit) {
                feedFrequencyCapHit = true;
                warnings.push(
                  `frequencies.txt: the feed expands to more than ${this.limits.perFeed} trips; from trip ${g.tripId} on, frequency-based trips are dropped (count: frequencyTripsRejected).`,
                );
              } else if (!overFeed) overTemplate = true;
              break;
            }
            emitTrip(`${g.tripId}#${fmtTime(t)}`, g, timed, t - base);
            c.frequencyTripsExpanded++;
            emitted++;
          }
        }
        if (overTemplate) warnings.push(`frequencies.txt: trip ${g.tripId} expands to more than ${this.limits.perTemplate} trips; extra trips dropped.`);
        return;
      }
      emitTrip(g.tripId, g, timed, 0);
    };
    const openGroup = (tripId: string): TripGroup | null => {
      if (emittedTemplates.has(tripId) || duplicateIds.has(tripId)) return null;
      const stage = stageLookup.get(tripId) as
        | { route_idx: number; service_idx: number; headsign: string | null; direction_id: number | null; short_name: string | null }
        | undefined;
      if (!stage) return null;
      const emitted = emittedLookup.get(tripId) as { trip_idx: number; route_idx: number } | undefined;
      return {
        tripId,
        routeIdx: stage.route_idx,
        serviceIdx: stage.service_idx,
        headsign: stage.headsign,
        directionId: stage.direction_id,
        shortName: stage.short_name,
        lateIdx: emitted ? emitted.trip_idx : null,
      };
    };

    let seen = 0;
    for await (const r of rows("stop_times.txt")) {
      if (++seen % 1_000_000 === 0) log(`stop_times: ${seen.toLocaleString("en")} rows`);
      const tripId = PP(r.get("trip_id"));
      if (tripId !== curTrip) {
        flush();
        curTrip = tripId;
        group = openGroup(tripId);
      }
      if (!group) {
        c.stopTimesFiltered++;
        continue;
      }
      const seq = toInt(r.opt("stop_sequence"));
      const stopId = S(r.opt("stop_id"));
      if (seq === null || stopId === null) {
        c.stopTimesDropped++;
        continue;
      }
      buf.push({
        seq,
        arr: parseGtfsTime(r.get("arrival_time")),
        dep: parseGtfsTime(r.get("departure_time")),
        stopId,
        dist: toFloat(r.opt("shape_dist_traveled")),
        timepoint: toInt(r.opt("timepoint")),
        pd: pdOf(toInt(r.opt("pickup_type")), toInt(r.opt("drop_off_type"))),
      });
    }
    flush();
    if (isDuplicate) this.daysCache.clear();
    const noStopTimes = db
      .prepare("SELECT count(*) AS n FROM trips_stage s WHERE NOT EXISTS (SELECT 1 FROM trips t WHERE t.trip_id = s.trip_id)")
      .get() as { n: number };
    c.tripsWithoutStopTimes = noStopTimes.n - c.frequencyTemplates - otherZoneTrips - duplicateTrips;
    if (duplicateTrips > 0) {
      c.tripsKept -= duplicateTrips;
      c.tripsFiltered += duplicateTrips;
      warnings.push(
        `${duplicateTrips} trip(s) not loaded: a feed loaded before this one publishes the same bus (same line and first departure, every stop and day; duplicateTrips), and its copy is kept (count: tripsFiltered).`,
      );
      log(`${duplicateTrips} trip(s) left out as copies of another feed's`);
    }
    if (otherZoneTrips > 0) {
      c.tripsKept -= otherZoneTrips;
      c.tripsFiltered += otherZoneTrips;
      warnings.push(
        `${otherZoneTrips} trip(s) not loaded: they call at stops in time zone ${feed.excludeStopTimezones!.join(", ")} (stops.txt stop_timezone), whose times would be misread in the region's time zone (count: tripsFiltered).`,
      );
    }
    db.exec("DELETE FROM trips_stage");
    log(`stop_times done: ${c.stopTimesKept} kept, ${c.stopTimesFiltered} filtered, ${c.stopTimesInterpolated} interpolated`);
    if (c.frequencyRowsIgnored > 0) {
      warnings.push(
        `frequencies.txt: ${c.frequencyRowsIgnored} row(s) not expanded (frequencies: "ignore"); each trip keeps its own stop_times (count: frequencyRowsIgnored). ${feed.filterRationale ?? ""}`.trim(),
      );
    }
    const collided = Object.entries(c.idCollisions).filter(([, n]) => n > 0);
    for (const [kind, n] of collided) {
      warnings.push(
        kind === "routes"
          ? `id collision: ${n} route row(s) dropped, their route_id already belongs to an earlier feed (count: idCollisions.routes); set idPrefix on one feed.`
          : `id collision: ${n} trip(s) dropped, their ${kind === "services" ? "service_id" : "trip_id"} already belongs to an earlier feed (count: idCollisions.${kind}); set idPrefix on one feed.`,
      );
    }

    // --- stops ---
    const insStop = db.prepare(
      "INSERT INTO stops (stop_idx, stop_id, stop_code, name, lat, lon, location_type, parent_station, feed_id, wheelchair_boarding) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const insRtree = db.prepare("INSERT INTO stops_rtree (id, min_lat, max_lat, min_lon, max_lon) VALUES (?, ?, ?, ?, ?)");
    const insFts = db.prepare("INSERT INTO stops_fts (rowid, name_norm) VALUES (?, ?)");
    const neededParents = new Set<string>();
    const stopsPass = async (only: Set<string> | null): Promise<void> => {
      for await (const r of rows("stops.txt")) {
        const id = SS(r.get("stop_id"));
        if (only && !only.has(id)) continue;
        const e = this.stops.get(id);
        const keep = !filteredStops || referenced.has(id) || neededParents.has(id);
        if (e?.hasRow) {
          if (e.feedId !== feed.id && keep && !only) c.stopsMerged++;
          continue;
        }
        if (!keep) {
          c.stopsFiltered++;
          continue;
        }
        if (only) c.stopsFiltered--; // counted as filtered in the first pass
        const idx = e ? e.idx : this.nextStopIdx++;
        const lat = toFloat(r.opt("stop_lat"));
        const lon = toFloat(r.opt("stop_lon"));
        const name = r.get("stop_name") || id;
        const parent = S(r.opt("parent_station"));
        const wb = toInt(r.opt("wheelchair_boarding"));
        insStop.run(idx, id, r.opt("stop_code"), name, lat, lon, toInt(r.opt("location_type")) ?? 0, parent, feed.id, wb === 0 || wb === 1 || wb === 2 ? wb : null);
        if (lat !== null && lon !== null) insRtree.run(idx, lat, lat, lon, lon);
        insFts.run(idx, normalizeName(name, this.vocab));
        this.stops.set(id, { idx, hasRow: true, feedId: feed.id });
        c.stopsKept++;
        this.tick();
        if (filteredStops && parent && !this.stops.get(parent)?.hasRow) neededParents.add(parent);
      }
    };
    await stopsPass(null);
    for (let pass = 0; filteredStops && pass < 3; pass++) {
      const missing = new Set([...neededParents].filter((p) => !this.stops.get(p)?.hasRow));
      if (missing.size === 0) break;
      await stopsPass(missing);
    }
    for (const [id, e] of this.stops) {
      if (!e.hasRow && e.feedId === feed.id) {
        insStop.run(e.idx, id, null, id, null, null, 0, null, feed.id, null);
        insFts.run(e.idx, normalizeName(id, this.vocab));
        e.hasRow = true;
        c.danglingStops++;
      }
    }

    // --- transfers.txt → footpaths ---
    const stopPos = db.prepare("SELECT lat, lon FROM stops WHERE stop_idx = ?");
    const upsertPublished = this.footpathUpsert(true);
    const upsertEstimated = this.footpathUpsert(false);
    const childrenOf = db.prepare("SELECT stop_idx FROM stops WHERE parent_station = ?").pluck();
    for await (const r of rows("transfers.txt")) {
      const from = this.stops.get(SS(r.get("from_stop_id")));
      const to = this.stops.get(SS(r.get("to_stop_id")));
      const type = toInt(r.opt("transfer_type")) ?? 0;
      const routeSpecific = r.opt("from_route_id") || r.opt("to_route_id") || r.opt("from_trip_id") || r.opt("to_trip_id");
      if (!from?.hasRow || !to?.hasRow || from.idx === to.idx || type === 3 || type >= 4 || routeSpecific) {
        c.transfersSkipped++;
        continue;
      }
      let seconds = toInt(r.opt("min_transfer_time"));
      const upsertFoot = seconds === null ? upsertEstimated : upsertPublished;
      if (seconds === null) {
        const a = stopPos.get(from.idx) as { lat: number | null; lon: number | null };
        const b = stopPos.get(to.idx) as { lat: number | null; lon: number | null };
        if (a.lat === null || a.lon === null || b.lat === null || b.lon === null) {
          c.transfersSkipped++;
          continue;
        }
        seconds = walkSeconds(haversineM(a.lat, a.lon, b.lat, b.lon), this.region.planner);
      }
      // GTFS: a rule on a station applies to all its child stops, so a published time also bounds every
      // platform pair (else a platform-level walking estimate undercuts it). shortcut: a more specific
      // child-level rule would not override a station rule (the longer one is kept); none exists in the feeds.
      const ends = (id: string, idx: number) => (upsertFoot === upsertPublished ? [idx, ...(childrenOf.all(id) as number[])] : [idx]);
      for (const a of ends(SS(r.get("from_stop_id")), from.idx)) {
        for (const b of ends(SS(r.get("to_stop_id")), to.idx)) {
          if (a === b) continue;
          upsertFoot.run(a, b, seconds);
          upsertFoot.run(b, a, seconds);
        }
      }
      c.transfersUsed++;
    }

    // An empty (header-only) fare_attributes.txt carries no fares: nothing to warn about.
    let faresV1 = false;
    for await (const _ of rows("fare_attributes.txt")) {
      faresV1 = true;
      break;
    }
    if (faresV1) {
      warnings.push(`${FARES_V1_WARNING_PREFIX}: feed has fare_attributes.txt (GTFS-Fares v1), which is not supported; only Fares v2 is evaluated.`);
    }
    if (feed.hasFares) await this.ingestFares(rows, P, c, warnings, S);
    this.commit();
    const range = serviceDateRange(db, feed.id);
    return {
      feedId: feed.id,
      version,
      source: src.description,
      sourceLastModified: src.lastModified,
      counts: c,
      durationMs: Date.now() - t0,
      idPrefix: feed.idPrefix,
      firstServiceDate: range.first,
      lastServiceDate: range.last,
      warnings,
    };
  }

  /**
   * A published min_transfer_time always wins over a generated estimate, in either order; two published
   * values for one pair keep the longer. Estimates only ever fill gaps or shorten other estimates.
   */
  private footpathUpsert(published: boolean): Database.Statement {
    return this.db.prepare(
      published
        ? `INSERT INTO footpaths (from_idx, to_idx, seconds, published) VALUES (?, ?, ?, 1) ON CONFLICT (from_idx, to_idx) DO UPDATE
           SET seconds = CASE WHEN published = 1 THEN max(seconds, excluded.seconds) ELSE excluded.seconds END, published = 1`
        : `INSERT INTO footpaths (from_idx, to_idx, seconds, published) VALUES (?, ?, ?, 0) ON CONFLICT (from_idx, to_idx) DO UPDATE
           SET seconds = min(seconds, excluded.seconds) WHERE published = 0`,
    );
  }

  private async ingestFares(
    rows: (name: string) => AsyncGenerator<CsvRow>,
    P: (v: string | null) => string | null,
    c: FeedCounts,
    warnings: string[],
    S: (v: string | null) => string | null = P,
  ): Promise<void> {
    const db = this.db;
    const load = async (file: string, sql: string, map: (r: CsvRow) => unknown[] | null): Promise<void> => {
      const stmt = db.prepare(sql);
      let n = 0;
      for await (const r of rows(file)) {
        const values = map(r);
        if (!values) {
          c.fareRowsRejected++;
          continue;
        }
        stmt.run(...values);
        n++;
        this.tick();
      }
      c.fareRows[file.replace(/\.txt$/, "")] = n;
    };
    await load("areas.txt", "INSERT OR IGNORE INTO areas VALUES (?, ?)", (r) =>
      r.opt("area_id") ? [P(r.opt("area_id")), r.opt("area_name")] : null,
    );
    await load("stop_areas.txt", "INSERT OR IGNORE INTO stop_areas (area_id, stop_id) VALUES (?, ?)", (r) =>
      r.opt("area_id") && r.opt("stop_id") ? [P(r.opt("area_id")), S(r.opt("stop_id"))] : null,
    );
    await load("networks.txt", "INSERT OR IGNORE INTO networks VALUES (?, ?)", (r) =>
      r.opt("network_id") ? [P(r.opt("network_id")), r.opt("network_name")] : null,
    );
    await load("route_networks.txt", "INSERT OR IGNORE INTO route_networks (network_id, route_id) VALUES (?, ?)", (r) =>
      r.opt("network_id") && r.opt("route_id") ? [P(r.opt("network_id")), P(r.opt("route_id"))] : null,
    );
    await load("fare_media.txt", "INSERT OR IGNORE INTO fare_media VALUES (?, ?, ?)", (r) =>
      r.opt("fare_media_id") ? [P(r.opt("fare_media_id")), r.opt("fare_media_name"), toInt(r.opt("fare_media_type"))] : null,
    );
    await load("rider_categories.txt", "INSERT OR IGNORE INTO rider_categories VALUES (?, ?, ?, ?)", (r) =>
      r.opt("rider_category_id")
        ? [P(r.opt("rider_category_id")), r.get("rider_category_name"), r.get("is_default_fare_category") === "1" ? 1 : 0, r.opt("eligibility_url")]
        : null,
    );
    await load("fare_products.txt", "INSERT INTO fare_products VALUES (?, ?, ?, ?, ?, ?)", (r) => {
      if (!r.opt("fare_product_id") || !r.opt("amount")) return null;
      // Never assume a currency: a row without a valid ISO 4217 code is rejected (reported), so the
      // fare engine reports that product as missing rather than pricing it in a guessed currency.
      const currency = r.get("currency").toUpperCase();
      const digits = currencyMinorDigits(currency);
      if (digits === null) {
        warnings.push(`fare_products.txt: product ${r.get("fare_product_id")} has no valid currency ('${r.get("currency")}'); row rejected.`);
        return null;
      }
      // Amount in the currency's minor units (EUR 2 decimals, JPY 0, KWD 3), parsed exactly.
      const amount = parseAmountExact(r.get("amount"), digits);
      if (!amount.ok) {
        const why =
          amount.reason === "negative"
            ? "is negative"
            : amount.reason === "too-many-decimals"
              ? `has more than ${digits} decimal(s), the minor unit of ${currency}`
              : "is not a decimal number";
        warnings.push(`fare_products.txt: product ${r.get("fare_product_id")} amount '${r.get("amount")}' ${why}; row rejected.`);
        return null;
      }
      return [P(r.opt("fare_product_id")), r.opt("fare_product_name"), P(r.opt("rider_category_id")), P(r.opt("fare_media_id")), amount.minor, currency];
    });
    await load("fare_leg_rules.txt", "INSERT INTO fare_leg_rules VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (r) =>
      r.opt("fare_product_id")
        ? [
            P(r.opt("leg_group_id")), P(r.opt("network_id")), P(r.opt("from_area_id")), P(r.opt("to_area_id")),
            P(r.opt("from_timeframe_group_id")), P(r.opt("to_timeframe_group_id")), P(r.opt("fare_product_id")),
            toInt(r.opt("rule_priority")),
          ]
        : null,
    );
    await load("fare_leg_join_rules.txt", "INSERT INTO fare_leg_join_rules VALUES (?, ?, ?, ?)", (r) =>
      r.opt("from_network_id") && r.opt("to_network_id")
        ? [P(r.opt("from_network_id")), P(r.opt("to_network_id")), S(r.opt("from_stop_id")), S(r.opt("to_stop_id"))]
        : null,
    );
    await load("fare_transfer_rules.txt", "INSERT INTO fare_transfer_rules VALUES (?, ?, ?, ?, ?, ?, ?)", (r) => {
      const type = toInt(r.opt("fare_transfer_type"));
      if (type === null) return null;
      return [
        P(r.opt("from_leg_group_id")), P(r.opt("to_leg_group_id")), toInt(r.opt("transfer_count")),
        toInt(r.opt("duration_limit")), toInt(r.opt("duration_limit_type")), type, P(r.opt("fare_product_id")),
      ];
    });
    await load("timeframes.txt", "INSERT INTO timeframes VALUES (?, ?, ?, ?)", (r) =>
      r.opt("timeframe_group_id")
        ? [P(r.opt("timeframe_group_id")), parseGtfsTime(r.opt("start_time")), parseGtfsTime(r.opt("end_time")), P(r.opt("service_id"))]
        : null,
    );
  }

  /** Derived tables and indexes, after all feeds are loaded. */
  finalize(): { connections: number; connectionsDropped: number; hopQuality: Map<string, { dropped: number; droppedTrips: number; rounded: number; roundedTrips: number }> } {
    const db = this.db;
    const planner = this.region.planner;
    this.log("deriving trips.last_seq");
    db.exec("UPDATE trips SET last_seq = (SELECT max(stop_seq) FROM stop_times st WHERE st.trip_idx = trips.trip_idx)");

    this.log("deriving connections (LEAD over stop_times)");
    db.exec(CONNECTIONS_STAGING_DDL);
    const windowed = `
      SELECT trip_idx, stop_seq, stop_idx, dep, pd,
             LEAD(stop_idx) OVER w AS next_stop, LEAD(arr) OVER w AS next_arr, LEAD(pd) OVER w AS next_pd
      FROM stop_times WINDOW w AS (PARTITION BY trip_idx ORDER BY stop_seq)`;
    db.exec(`
      INSERT INTO connections (service_idx, dep_time, arr_time, dep_stop_idx, arr_stop_idx, trip_idx, dep_seq, pd)
      SELECT t.service_idx, s.dep, max(s.next_arr, s.dep), s.stop_idx, s.next_stop, s.trip_idx, s.stop_seq,
             (s.pd % 4 = 1) * ${CONN_NO_PICKUP} + (s.next_pd / 4 = 1) * ${CONN_NO_DROP_OFF}
      FROM (${windowed}) s JOIN trips t ON t.trip_idx = s.trip_idx
      WHERE s.next_stop IS NOT NULL AND s.next_arr >= s.dep - ${SUBMINUTE_BACKWARD_TOLERANCE_S}
      ORDER BY t.service_idx, s.dep, s.trip_idx, s.stop_seq`);
    const tol = SUBMINUTE_BACKWARD_TOLERANCE_S;
    const qualityRows = db
      .prepare(
        `SELECT t.feed_id AS feed,
                sum(s.next_arr < s.dep - ${tol}) AS dropped, count(DISTINCT CASE WHEN s.next_arr < s.dep - ${tol} THEN s.trip_idx END) AS droppedTrips,
                sum(s.next_arr >= s.dep - ${tol}) AS rounded, count(DISTINCT CASE WHEN s.next_arr >= s.dep - ${tol} THEN s.trip_idx END) AS roundedTrips
         FROM (${windowed}) s JOIN trips t ON t.trip_idx = s.trip_idx
         WHERE s.next_stop IS NOT NULL AND s.next_arr < s.dep GROUP BY t.feed_id`,
      )
      .all() as Array<{ feed: string; dropped: number; droppedTrips: number; rounded: number; roundedTrips: number }>;
    const hopQuality = new Map(qualityRows.map((r) => [r.feed, r]));
    const dropped = qualityRows.reduce((n, r) => n + r.dropped, 0);

    this.log("writing stop_routes");
    this.begin();
    const insSR = db.prepare("INSERT OR IGNORE INTO stop_routes (stop_idx, route_idx) VALUES (?, ?)");
    for (const key of [...this.stopRoutes].sort((a, b) => a - b)) {
      insSR.run(Math.floor(key / 100_000), key % 100_000);
      this.tick();
    }
    this.commit();

    this.log("deriving stops.n_routes");
    this.begin();
    const routesOf = new Map<number, Set<number>>();
    const addRoute = (stop: number, route: number) => {
      let set = routesOf.get(stop);
      if (!set) routesOf.set(stop, (set = new Set()));
      set.add(route);
    };
    for (const key of this.stopRoutes) addRoute(Math.floor(key / 100_000), key % 100_000);
    const parentOf = db
      .prepare("SELECT c.stop_idx AS c, p.stop_idx AS p FROM stops c JOIN stops p ON p.stop_id = c.parent_station")
      .all() as Array<{ c: number; p: number }>;
    for (const { c, p } of parentOf) for (const r of routesOf.get(c) ?? []) addRoute(p, r);
    const setN = db.prepare("UPDATE stops SET n_routes = ? WHERE stop_idx = ?");
    for (const [stop, set] of routesOf) {
      setN.run(set.size, stop);
      this.tick();
    }
    this.commit();

    this.log("synthesizing footpaths");
    this.begin();
    const upsert = this.footpathUpsert(false);
    // parent ↔ child
    const pc = db
      .prepare(
        `SELECT c.stop_idx AS c, p.stop_idx AS p, c.lat AS clat, c.lon AS clon, p.lat AS plat, p.lon AS plon
         FROM stops c JOIN stops p ON p.stop_id = c.parent_station`,
      )
      .all() as Array<{ c: number; p: number; clat: number | null; clon: number | null; plat: number | null; plon: number | null }>;
    for (const r of pc) {
      const d = r.clat !== null && r.clon !== null && r.plat !== null && r.plon !== null ? haversineM(r.clat, r.clon, r.plat, r.plon) : 0;
      const s = walkSeconds(d, planner);
      upsert.run(r.c, r.p, s);
      upsert.run(r.p, r.c, s);
      this.tick(2);
    }
    // radius neighbours via the R*Tree (never O(n²))
    const near = db.prepare(
      `SELECT s.stop_idx AS idx, s.lat AS lat, s.lon AS lon FROM stops_rtree r JOIN stops s ON s.stop_idx = r.id
       WHERE r.max_lat >= ? AND r.min_lat <= ? AND r.max_lon >= ? AND r.min_lon <= ? AND s.location_type IN (0, 1)`,
    );
    const all = db
      .prepare("SELECT stop_idx AS idx, lat, lon FROM stops WHERE lat IS NOT NULL AND lon IS NOT NULL AND location_type IN (0, 1)")
      .all() as Array<{ idx: number; lat: number; lon: number }>;
    const pairs: Array<[number, number, number]> = [];
    for (const s of all) {
      const bb = boundingBox(s.lat, s.lon, planner.footpathRadiusM);
      const cands = (near.all(bb.minLat, bb.maxLat, bb.minLon, bb.maxLon) as Array<{ idx: number; lat: number; lon: number }>)
        .filter((n) => n.idx !== s.idx)
        .map((n) => ({ idx: n.idx, d: haversineM(s.lat, s.lon, n.lat, n.lon) }))
        .filter((n) => n.d <= planner.footpathRadiusM)
        .sort((a, b) => a.d - b.d || a.idx - b.idx)
        .slice(0, planner.footpathMaxNeighbours);
      for (const n of cands) pairs.push([s.idx, n.idx, walkSeconds(n.d, planner)]);
      if (pairs.length >= BATCH_ROWS) this.flushPairs(pairs, upsert);
    }
    this.flushPairs(pairs, upsert);
    this.commit();

    this.log("building secondary indexes");
    db.exec(POST_LOAD_DDL);
    db.exec("INSERT INTO service_spans (service_idx, min_dep, max_dep) SELECT service_idx, min(dep_time), max(dep_time) FROM connections GROUP BY service_idx");
    const connections = this.packConnections();
    this.tagServiceAreas();
    this.deriveTrainTwins();
    return { connections, connectionsDropped: dropped, hopQuality };
  }

  /** connection_blocks from the staging table (schema.ts), which is then dropped. Returns the connection count. */
  private packConnections(): number {
    this.log("packing connections into blocks");
    const db = this.db;
    const rowsOf = db.prepare("SELECT dep_time, arr_time, dep_stop_idx, arr_stop_idx, trip_idx, dep_seq, pd FROM connections WHERE service_idx = ? ORDER BY dep_time, trip_idx, dep_seq").raw(true);
    const ins = db.prepare("INSERT INTO connection_blocks (id, n, data) VALUES (?, ?, ?)");
    let total = 0;
    this.begin();
    for (const svc of db.prepare("SELECT DISTINCT service_idx FROM connections").pluck().all() as number[]) {
      const rows = rowsOf.all(svc) as number[][]; // primary-key order: (dep_time, trip_idx, dep_seq)
      for (let a = 0; a < rows.length; ) {
        const hour = blockHour(rows[a]![0]!);
        let b = a;
        while (b < rows.length && blockHour(rows[b]![0]!) === hour) b++;
        const n = b - a;
        const buf = new ArrayBuffer(25 * n);
        const ints = new Int32Array(buf, 0, 6 * n);
        const pd = new Uint8Array(buf, 24 * n, n);
        for (let k = 0; k < n; k++) {
          const r = rows[a + k]!;
          for (let c = 0; c < 6; c++) ints[c * n + k] = r[c]!;
          pd[k] = r[6]!;
        }
        ins.run(svc * CONNECTION_BLOCK_IDS + hour, n, Buffer.from(buf));
        total += n;
        a = b;
      }
    }
    this.commit();
    db.exec("DROP TABLE temp.connections");
    return total;
  }

  /**
   * One physical train in two feeds of a trainIdentity group ("twins"). Candidates share ≥ 2 stop events (same stop,
   * same published departure; interpolated times never count). Train numbers need not match: a regional can run under
   * another number where it is sold as a Cercanías line. A candidate is kept only when (measured on Renfe's 2026-12-16
   * files, where these drop exactly the wrong pairs and keep segment chains, skipped halts and terminus padding):
   *  - both trips run on a common day;
   *  - the shared events come in the same order in both trips, and between two consecutive ones the stops of one trip
   *    are a subset of the other's (not two paths between the same stations), with common stops within 2 min;
   *  - a station both serve outside the shared stretch, on the same side, agrees within 2 min (except at either
   *    trip's final stop): otherwise it is a through-ticketed stretch, not the same train.
   */
  /** service_spans.area_mask and .national (PlannerConfig.areas); nothing without areas. */
  private tagServiceAreas(): void {
    const areas = this.region.planner.areas;
    if (!areas?.list.length) return;
    if (areas.list.length + (areas.zones?.length ?? 0) > 30) throw new Error(`Region '${this.region.id}': at most 30 planning areas and zones`);
    this.log("tagging services with planning areas");
    const db = this.db;
    const elsewhere = 1 << (areas.list.length + (areas.zones?.length ?? 0));
    const stopBits = new Map<number, number>();
    for (const s of db.prepare("SELECT stop_idx AS i, lat, lon FROM stops").all() as Array<{ i: number; lat: number; lon: number }>) {
      stopBits.set(s.i, planningBits(areas, s));
    }
    const masks = new Map<number, number>();
    for (const [svc, stop] of db.prepare("SELECT DISTINCT t.service_idx, st.stop_idx FROM stop_times st JOIN trips t ON t.trip_idx = st.trip_idx").raw().all() as Array<[number, number]>) {
      masks.set(svc, (masks.get(svc) ?? 0) | (stopBits.get(stop) ?? elsewhere));
    }
    const national = new Set(this.region.staticFeeds.filter((f) => f.nationalLayer).map((f) => f.id));
    const feedOf = db.prepare("SELECT feed_id FROM services WHERE service_idx = ?").pluck();
    const upd = db.prepare("UPDATE service_spans SET area_mask = ?, national = ? WHERE service_idx = ?");
    this.begin();
    for (const [svc, mask] of masks) upd.run(mask, national.has(feedOf.get(svc) as string) ? 1 : 0, svc);
    this.commit();
  }

  private readonly daysCache = new Map<number, Set<number>>();
  private calendarStmts: { cal: Database.Statement; exc: Database.Statement } | null = null;
  /** Days (YYYYMMDD) a service runs, from `from` on (0: from its calendar's start); added and removed dates applied. */
  private serviceDays(svc: number, from: number, cache = true): Set<number> {
    const key = svc * 1e8 + from;
    let set = this.daysCache.get(key);
    if (set) return set;
    set = new Set();
    this.calendarStmts ??= {
      cal: this.db.prepare("SELECT days, start_date AS s, end_date AS e FROM calendar WHERE service_idx = ?"),
      exc: this.db.prepare("SELECT date, exception_type AS t FROM calendar_dates WHERE service_idx = ?"),
    };
    const c = this.calendarStmts.cal.get(svc) as { days: number; s: number; e: number } | undefined;
    if (c) {
      const s = Math.max(c.s, from);
      const d = new Date(Date.UTC(Math.floor(s / 10000), (Math.floor(s / 100) % 100) - 1, s % 100));
      // shortcut: only the first 800 days are compared; Renfe's calendars run ~1 year, ALSA's ~2 (to 20280101).
      for (let n = 0; n < 800; n++, d.setUTCDate(d.getUTCDate() + 1)) {
        const ymd = d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
        if (ymd > c.e) break;
        if (c.days & (1 << ((d.getUTCDay() + 6) % 7))) set.add(ymd);
      }
    }
    for (const x of this.calendarStmts.exc.all(svc) as Array<{ date: number; t: number }>) {
      if (x.date < from) continue;
      if (x.t === 1) set.add(x.date);
      else set.delete(x.date);
    }
    if (cache) this.daysCache.set(key, set);
    return set;
  }

  /**
   * StaticFeedConfig.duplicateTrips: a test, for one trip of `feed` before it is loaded, of whether trips already loaded
   * from other feeds are the same bus on every day it runs (see the config field for the rule).
   */
  private duplicateTester(feed: StaticFeedConfig, coords: Map<string, [number, number]>, routeLabels: Map<number, string>) {
    const db = this.db;
    const d = new Date(Date.UTC(Math.floor(this.today / 10000), (Math.floor(this.today / 100) % 100) - 1, this.today % 100) - 86_400_000);
    const from = d.getUTCFullYear() * 10000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
    const wanted = new Set(routeLabels.values());
    // A bus is only ever a copy of another bus or coach route (GTFS route_type 3, 200–299, 700–799).
    const roadTypes = "route_type = 3 OR route_type BETWEEN 200 AND 299 OR route_type BETWEEN 700 AND 799";
    // Other feeds' road routes by line label, each with the box its stops span, and their trips; a route's stop events
    // are read when a trip of its line starts inside that box.
    const labelRoutes = new Map<string, number[]>();
    const box = new Map<number, [number, number, number, number]>();
    for (const r of db.prepare(`SELECT route_idx AS i, short_name AS n FROM routes WHERE feed_id != ? AND (${roadTypes})`).all(feed.id) as Array<{ i: number; n: string | null }>) {
      const k = lineLabelKey(r.n);
      if (!k || !wanted.has(k)) continue;
      labelRoutes.set(k, [...(labelRoutes.get(k) ?? []), r.i]);
      box.set(r.i, [Infinity, Infinity, -Infinity, -Infinity]);
    }
    const stopPos = new Map<number, [number, number]>();
    for (const [i, lat, lon] of db.prepare("SELECT stop_idx, lat, lon FROM stops WHERE lat IS NOT NULL AND lon IS NOT NULL").raw().all() as Array<[number, number, number]>) stopPos.set(i, [lat, lon]);
    for (const key of this.stopRoutes) {
      const b = box.get(key % 100_000);
      const p = stopPos.get(Math.floor(key / 100_000));
      if (!b || !p) continue;
      b[0] = Math.min(b[0], p[0]);
      b[1] = Math.min(b[1], p[1]);
      b[2] = Math.max(b[2], p[0]);
      b[3] = Math.max(b[3], p[1]);
    }
    const tripsByRoute = new Map<number, Array<{ trip: number; svc: number }>>();
    for (const [trip, route, svc] of db.prepare("SELECT trip_idx, route_idx, service_idx FROM trips WHERE feed_id != ?").raw().all(feed.id) as Array<[number, number, number]>) {
      if (!box.has(route)) continue;
      let list = tripsByRoute.get(route);
      if (!list) tripsByRoute.set(route, (list = []));
      list.push({ trip, svc });
    }
    type Ev = { lat: number; lon: number; arr: number; dep: number; pd: number };
    const eventsOf = db.prepare(
      "SELECT s.lat AS lat, s.lon AS lon, st.arr AS arr, st.dep AS dep, st.pd AS pd FROM stop_times st JOIN stops s ON s.stop_idx = st.stop_idx WHERE st.trip_idx = ? ORDER BY st.stop_seq",
    );
    const loaded = new Map<number, Array<{ svc: number; ev: Ev[] }>>();
    const pad = 0.002; // ~150 m in latitude, more than 150 m in longitude in Spain
    const candidates = (label: string, [lat, lon]: [number, number]) =>
      (labelRoutes.get(label) ?? []).flatMap((route) => {
        const b = box.get(route)!;
        if (lat < b[0] - pad || lon < b[1] - pad || lat > b[2] + pad || lon > b[3] + pad) return [];
        let trips = loaded.get(route);
        if (!trips) {
          if (loaded.size > 500) loaded.clear();
          loaded.set(route, (trips = (tripsByRoute.get(route) ?? []).map((t) => ({ svc: t.svc, ev: eventsOf.all(t.trip) as Ev[] }))));
        }
        return trips;
      });
    // Boarding (pickup_type) and alighting (drop_off_type) allowed: anything but 1 ("none").
    const boards = (pd: number) => pd % 4 !== 1;
    const alights = (pd: number) => Math.floor(pd / 4) !== 1;
    const covers = (mine: number, theirs: number) => (!boards(mine) || boards(theirs)) && (!alights(mine) || alights(theirs));
    return (routeIdx: number, serviceIdx: number, trip: TimedStopTime[]): boolean => {
      const label = routeLabels.get(routeIdx);
      const pos = trip.map((st) => coords.get(st.stopId));
      if (!label || trip.length < 2 || pos.some((p) => !p)) return false;
      const near = (e: Ev, i: number) => e.lat !== null && haversineM(e.lat, e.lon, pos[i]![0], pos[i]![1]) <= DUPLICATE_STOP_RADIUS_M;
      const sameRun = (ev: Ev[]): boolean => {
        let j = ev.findIndex((e) => Math.abs(e.dep - trip[0]!.dep) <= TWIN_TIME_TOLERANCE_S && near(e, 0));
        if (j < 0 || !covers(trip[0]!.pd, ev[j]!.pd)) return false;
        for (let i = 1; i < trip.length; i++) {
          const k = ev.findIndex((e, n) => n > j && near(e, i));
          if (k < 0) return false;
          const a = trip[i]!;
          const b = ev[k]!;
          if (Math.min(Math.abs(a.arr - b.arr), Math.abs(a.dep - b.dep)) > DUPLICATE_TIME_TOLERANCE_S || !covers(a.pd, b.pd)) return false;
          j = k;
        }
        return true;
      };
      const same = candidates(label, pos[0]!).filter((u) => sameRun(u.ev));
      if (same.length === 0) return false;
      // This feed's own days are read once per trip (not cached: one service per trip in ALSA's file).
      const left = this.serviceDays(serviceIdx, from, false);
      if (left.size === 0) return false;
      for (const u of same) {
        for (const day of this.serviceDays(u.svc, from)) left.delete(day);
        if (left.size === 0) return true;
      }
      return false;
    };
  }

  private deriveTrainTwins(): void {
    const feeds = this.region.staticFeeds.filter((f) => f.trainIdentity);
    const pairs: Array<[string, string]> = [];
    for (const a of feeds) for (const b of feeds) if (a.trainIdentity!.group === b.trainIdentity!.group && a.trainIdentity!.rank < b.trainIdentity!.rank) pairs.push([a.id, b.id]);
    if (pairs.length === 0) return;
    this.log("pairing train twins across feeds");
    const db = this.db;
    const candidates = db.prepare(
      `SELECT a.trip_idx AS alias, b.trip_idx AS pref, ta.service_idx AS sa, tb.service_idx AS sb
       FROM stop_times a JOIN trips ta ON ta.trip_idx = a.trip_idx AND ta.feed_id = @worse
       JOIN stop_times b ON b.stop_idx = a.stop_idx AND b.dep = a.dep AND b.interp = 0
       JOIN trips tb ON tb.trip_idx = b.trip_idx AND tb.feed_id = @better
       WHERE a.interp = 0 GROUP BY a.trip_idx, b.trip_idx HAVING count(*) >= 2`,
    );
    const stopsOf = db.prepare("SELECT stop_idx AS s, arr, dep, interp FROM stop_times WHERE trip_idx = ? ORDER BY stop_seq");
    const daysOf = (svc: number) => this.serviceDays(svc, 0);
    type St = { s: number; arr: number; dep: number; interp: number };
    const tripCache = new Map<number, St[]>();
    const trip = (t: number): St[] => {
      let v = tripCache.get(t);
      if (!v) tripCache.set(t, (v = stopsOf.all(t) as St[]));
      if (tripCache.size > 20_000) tripCache.clear();
      return v;
    };
    // Interpolated times are estimates, not the timetable: they never contradict.
    const near = (x: St, y: St) => x.interp === 1 || y.interp === 1 || Math.min(Math.abs(x.arr - y.arr), Math.abs(x.dep - y.dep)) <= TWIN_TIME_TOLERANCE_S;
    const sameTrain = (A: St[], B: St[]): number => {
      // Shared events in A's order; they must also be increasing in B.
      const shared: Array<[number, number]> = [];
      for (let i = 0; i < A.length; i++) {
        if (A[i]!.interp) continue;
        const j = B.findIndex((y) => y.s === A[i]!.s && y.dep === A[i]!.dep && !y.interp);
        if (j >= 0) shared.push([i, j]);
      }
      if (shared.length < 2) return 0;
      for (let k = 1; k < shared.length; k++) if (shared[k]![1] <= shared[k - 1]![1]) return 0;
      for (let k = 1; k < shared.length; k++) {
        const a = A.slice(shared[k - 1]![0] + 1, shared[k]![0]);
        const b = B.slice(shared[k - 1]![1] + 1, shared[k]![1]);
        const sa = new Set(a.map((x) => x.s));
        const sb = new Set(b.map((x) => x.s));
        if (![...sa].every((x) => sb.has(x)) && ![...sb].every((x) => sa.has(x))) return 0;
        for (const x of a) {
          const y = b.find((z) => z.s === x.s);
          if (y && !near(x, y)) return 0;
        }
      }
      const [fa, fb] = shared[0]!;
      const [la, lb] = shared[shared.length - 1]!;
      // Only a final stop is excused (arrival padding); a trip starting there at another time is another train.
      const terminus = (T: St[], i: number) => i === T.length - 1;
      const sideAgrees = (ia: number[], ib: number[]) =>
        ia.every((i) => {
          const j = ib.find((k) => B[k]!.s === A[i]!.s);
          return j === undefined || terminus(A, i) || terminus(B, j) || near(A[i]!, B[j]!);
        });
      const range = (from: number, to: number) => Array.from({ length: Math.max(0, to - from) }, (_, k) => from + k);
      if (!sideAgrees(range(0, fa), range(0, fb)) || !sideAgrees(range(la + 1, A.length), range(lb + 1, B.length))) return 0;
      return shared.length;
    };
    const ins = db.prepare("INSERT OR IGNORE INTO trip_twins (trip_idx, twin_idx, preferred, shared) VALUES (?, ?, ?, ?)");
    let kept = 0;
    let dropped = 0;
    this.begin();
    for (const [better, worse] of pairs) {
      for (const c of candidates.all({ better, worse }) as Array<{ alias: number; pref: number; sa: number; sb: number }>) {
        const da = daysOf(c.sa);
        const db2 = daysOf(c.sb);
        const common = [...(da.size < db2.size ? da : db2)].some((d) => (da.size < db2.size ? db2 : da).has(d));
        const n = common ? sameTrain(trip(c.alias), trip(c.pref)) : 0;
        if (n === 0) {
          dropped++;
          continue;
        }
        ins.run(c.alias, c.pref, 1, n);
        ins.run(c.pref, c.alias, 0, n);
        kept++;
      }
    }
    this.commit();
    this.log(`train twins: ${kept} pairs kept, ${dropped} candidates dropped (no common day or not the same train)`);
  }

  private flushPairs(pairs: Array<[number, number, number]>, upsert: Database.Statement): void {
    for (const [a, b, s] of pairs) {
      upsert.run(a, b, s);
      upsert.run(b, a, s);
    }
    this.tick(pairs.length * 2);
    pairs.length = 0;
  }
}

/** Last date (YYYYMMDD) a bundle's calendar covers: max calendar end_date and added calendar_dates; null without calendar data. */
export async function calendarLastDate(src: FeedSource, trimFields: boolean): Promise<string | null> {
  let last: string | null = null;
  const bump = (d: string | null) => {
    if (d && /^\d{8}$/.test(d) && (last === null || d > last)) last = d;
  };
  if (src.has("calendar.txt")) for await (const r of readCsv(await src.open("calendar.txt"), { trimFields })) bump(r.opt("end_date"));
  if (src.has("calendar_dates.txt")) {
    for await (const r of readCsv(await src.open("calendar_dates.txt"), { trimFields })) if (r.opt("exception_type") === "1") bump(r.opt("date"));
  }
  return last;
}

/** Block of a departure time: its hour, the last block holding every later one (a feed has a stop 69 h after midnight). */
function blockHour(depTime: number): number {
  return Math.min(Math.max(0, Math.floor(depTime / 3600)), CONNECTION_BLOCK_IDS - 1);
}

function count(db: Database.Database, sql: string): number {
  return (db.prepare(sql).get() as { n: number }).n;
}

/** Read the meta of an existing store file; null if absent or incomplete. */
export function readStoreMeta(dbPath: string): StoreMeta | null {
  if (!existsSync(dbPath)) return null;
  try {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'store'").get() as { value: string } | undefined;
      return row ? (JSON.parse(row.value) as StoreMeta) : null;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}

function computeStoreVersion(
  region: RegionConfig,
  feeds: Array<{ feed: StaticFeedConfig; hash: string }>,
  extra: { skipped: SkippedFeed[]; catalogueHash: string | null },
): string {
  const p = region.planner;
  const basis = JSON.stringify({
    schema: SCHEMA_VERSION,
    region: region.id,
    planner: [p.footpathRadiusM, p.footpathMaxNeighbours, p.walkDetourFactor, p.walkSpeedMps],
    stopNameVocabulary: region.stopNameVocabulary ?? null,
    feeds: feeds.map(({ feed, hash }) => ({
      id: feed.id,
      hash,
      idPrefix: feed.idPrefix,
      trim: feed.trimFields,
      include: feed.includeRouteIdPattern,
      exclude: feed.excludeAgencyIds,
      ...(feed.excludeStopTimezones?.length ? { excludeStopTimezones: feed.excludeStopTimezones } : {}),
      fares: feed.hasFares,
      ...(feed.frequencies === "ignore" ? { frequencies: "ignore" } : {}),
      shortName: feed.tripShortNamePattern ?? null,
      ...(feed.stopIdPrefix !== undefined ? { stopPrefix: feed.stopIdPrefix } : {}),
      ...(feed.tripShortNameIsNumber ? { shortNameIsNumber: true } : {}),
      ...(feed.trainIdentity ? { trainIdentity: feed.trainIdentity } : {}),
      ...(feed.duplicateTrips ? { duplicateTrips: feed.duplicateTrips } : {}),
      ...(feed.nationalLayer ? { nationalLayer: true } : {}),
    })),
    ...(region.planner.areas ? { areas: region.planner.areas.list, ...(region.planner.areas.zones ? { zones: region.planner.areas.zones } : {}) } : {}),
    skipped: extra.skipped.map((f) => [f.feedId, f.reason]),
    catalogue: extra.catalogueHash,
  });
  return createHash("sha256").update(basis).digest("hex").slice(0, 12);
}

export type RouteServiceEnd = { routeId: string; shortName: string | null; lastServiceDate: string };

/** Last service date of every route (YYYYMMDD), from its trips' calendars: one scan of trips. */
export function routeServiceEnds(db: Database.Database): RouteServiceEnd[] {
  return (
    db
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
}

/**
 * Resolve, stream and build a region's store; then atomically switch current.json to it. Holds the
 * region's ingest lock throughout: a second ingest of the same data dir fails with IngestBusyError.
 */
export async function ingestRegion(opts: IngestOptions): Promise<IngestResult> {
  const release = acquireIngestLock(opts.dataDir, opts.region.id);
  try {
    return await ingestUnlocked(opts);
  } finally {
    release();
  }
}

/** --prune: keep the two newest store versions and the newest download of each feed. Returns removed store versions. */
function pruneAll(opts: IngestOptions, log: (msg: string) => void): string[] {
  const downloads = pruneDownloads(opts.dataDir, opts.region.staticFeeds.map((f) => f.id));
  if (downloads.length) log(`pruned ${downloads.length} old download folder(s)`);
  return pruneStores(opts.dataDir, opts.region.id, 2);
}

async function ingestUnlocked(opts: IngestOptions): Promise<IngestResult> {
  const t0 = Date.now();
  const log = opts.log ?? (() => {});
  const { region } = opts;
  const offline = opts.offline ?? process.env.TRANSIT_MCP_OFFLINE === "1";

  const resolved: Array<{ feed: StaticFeedConfig; src: FeedSource; hash: string }> = [];
  const skipped: SkippedFeed[] = [];
  const today = toLocal(Math.floor((opts.now ?? Date.now()) / 1000), region.timezone).date;
  try {
    for (const feed of region.staticFeeds) {
      let src: FeedSource;
      try {
        src = await resolveFeedSource(feed, {
          dataDir: opts.dataDir,
          offline,
          overridePath: opts.feedOverrides?.[feed.id],
          log,
        });
      } catch (err) {
        if (!feed.optional) throw err;
        log(`[${feed.id}] optional feed skipped: ${(err as Error).message}`);
        skipped.push({ feedId: feed.id, reason: "no-usable-source", detail: (err as Error).message, lastServiceDate: null });
        continue;
      }
      if (feed.skipIfExpired) {
        const last = await calendarLastDate(src, feed.trimFields);
        if (last !== null && last < today) {
          log(`[${feed.id}] expired timetable (calendar ends ${last}, today ${today}); not loaded`);
          skipped.push({ feedId: feed.id, reason: "expired", detail: `The bundle's calendar ends on ${last}, before ${today}.`, lastServiceDate: last });
          src.close();
          continue;
        }
      }
      log(`[${feed.id}] source: ${src.description}; hashing`);
      resolved.push({ feed, src, hash: await src.contentHash() });
    }
    const unknown = Object.keys(opts.feedOverrides ?? {}).filter(
      (id) => !region.staticFeeds.some((f) => f.id === id) && id !== region.placeCatalogue?.id,
    );
    if (unknown.length) throw new Error(`Unknown feed id(s) in overrides: ${unknown.join(", ")}`);

    let catalogue: { rows: CatalogueRow[]; description: string; hash: string } | null = null;
    let catalogueSkip: string | null = null;
    if (region.placeCatalogue) {
      const cfg = region.placeCatalogue;
      try {
        const loaded = await loadCatalogue(cfg, { offline, overridePath: opts.feedOverrides?.[cfg.id] });
        catalogue = { rows: parseCatalogue(cfg, decodeCatalogue(loaded.bytes)), description: loaded.description, hash: loaded.hash };
        log(`[${cfg.id}] place catalogue: ${loaded.description}, ${catalogue.rows.length} rows`);
      } catch (err) {
        if (!cfg.optional) throw err;
        catalogueSkip = (err as Error).message;
        log(`[${cfg.id}] optional place catalogue skipped: ${catalogueSkip}`);
      }
    }

    const storeVersion = computeStoreVersion(region, resolved, { skipped, catalogueHash: catalogue?.hash ?? null });
    const versionDir = join(regionStoreDir(opts.dataDir, region.id), storeVersion);
    const dbPath = join(versionDir, DB_FILE_NAME);

    const existing = opts.force ? null : readStoreMeta(dbPath);
    if (existing && existing.storeVersion === storeVersion) {
      log(`store ${storeVersion} already built; reusing`);
      if (!opts.noSwitch) writePointer(opts.dataDir, region.id, storeVersion);
      const pruned = opts.prune ? pruneAll(opts, log) : [];
      return { regionId: region.id, storeVersion, dbPath, reused: true, durationMs: Date.now() - t0, meta: existing, pruned };
    }

    mkdirSync(versionDir, { recursive: true });
    // Partial builds of interrupted runs (any pid): safe to remove, this run holds the ingest lock.
    for (const name of readdirSync(versionDir)) if (name.startsWith(`${DB_FILE_NAME}.building-`)) rmSync(join(versionDir, name), { force: true });
    const tmpPath = `${dbPath}.building-${process.pid}`;
    const db = new Database(tmpPath);
    let meta: StoreMeta;
    try {
      db.pragma("journal_mode = OFF");
      db.pragma("synchronous = OFF");
      db.pragma("locking_mode = EXCLUSIVE");
      db.pragma("cache_size = -65536"); // 64 MiB page cache, bounded
      db.pragma("temp_store = FILE");
      db.exec(BASE_DDL);

      const builder = new StoreBuilder(db, region, log, opts.limits, Number(today));
      const reports: FeedIngestReport[] = [];
      for (const { feed, src, hash } of resolved) {
        log(`[${feed.id}] ingesting`);
        reports.push(await builder.ingestFeed(feed, src, hash));
      }
      const { connections, connectionsDropped, hopQuality } = builder.finalize();
      for (const r of reports) {
        const q = hopQuality.get(r.feedId);
        if (q?.dropped) {
          r.warnings.push(
            `stop_times: ${q.dropped} hop(s) in ${q.droppedTrips} trip(s) arrive at the next stop a minute or more before leaving the previous one (times going backwards in the source); those hops are left out of journey planning, and the published times are kept as they are on departure boards (totals.connectionsDropped).`,
          );
        }
        if (q?.rounded) {
          r.warnings.push(
            `stop_times: ${q.rounded} hop(s) in ${q.roundedTrips} trip(s) arrive at the next stop less than a minute before leaving the previous one (sub-minute rounding in the source); journey planning treats them as zero-duration hops, and the published times are kept as they are on departure boards.`,
          );
        }
      }
      let placeReport: CatalogueReport | null = null;
      if (region.placeCatalogue) {
        placeReport = catalogue
          ? joinCatalogue(db, region.placeCatalogue, catalogue.rows, catalogue.description)
          : { catalogueId: region.placeCatalogue.id, source: null, rows: 0, matchedStops: 0, unmatchedCodes: 0, groups: 0, skipped: catalogueSkip };
        if (catalogue) log(`[${region.placeCatalogue.id}] joined ${placeReport.matchedStops} stops (${placeReport.unmatchedCodes} codes without a stop)`);
      }
      db.exec("DROP TABLE IF EXISTS temp.trips_stage");

      const totals: StoreTotals = {
        stops: count(db, "SELECT count(*) AS n FROM stops"),
        routes: count(db, "SELECT count(*) AS n FROM routes"),
        trips: count(db, "SELECT count(*) AS n FROM trips"),
        stopTimes: count(db, "SELECT count(*) AS n FROM stop_times"),
        connections,
        connectionsDropped,
        footpaths: count(db, "SELECT count(*) AS n FROM footpaths"),
        services: count(db, "SELECT count(*) AS n FROM services"),
        calendarDates: count(db, "SELECT count(*) AS n FROM calendar_dates"),
        stopAreas: count(db, "SELECT count(*) AS n FROM stop_areas"),
      };
      meta = {
        regionId: region.id,
        storeVersion,
        schemaVersion: SCHEMA_VERSION,
        ingestedAt: new Date().toISOString(),
        feeds: reports,
        totals,
        stopNameVocabulary: region.stopNameVocabulary ?? null,
        skippedFeeds: skipped,
        placeCatalogue: placeReport,
      };
      const insMeta = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
      insMeta.run("store", JSON.stringify(meta));
      for (const r of reports) insMeta.run(`feed:${r.feedId}`, JSON.stringify(r));
      // Read by the expired-timetable notes of every answer: computed here so a new server instance skips the trips scan.
      insMeta.run("route-service-ends", JSON.stringify(routeServiceEnds(db)));
      log("ANALYZE");
      db.exec("ANALYZE");
      db.pragma("journal_mode = DELETE");
    } finally {
      db.close();
    }
    renameSync(tmpPath, dbPath);
    log(`built ${dbPath} (${(statSync(dbPath).size / 1e6).toFixed(1)} MB)`);
    if (!opts.noSwitch) writePointer(opts.dataDir, region.id, storeVersion);
    const pruned = opts.prune ? pruneAll(opts, log) : [];
    return { regionId: region.id, storeVersion, dbPath, reused: false, durationMs: Date.now() - t0, meta, pruned };
  } finally {
    for (const r of resolved) r.src.close();
  }
}
