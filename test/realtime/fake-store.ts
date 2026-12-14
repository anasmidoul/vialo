/**
 * Minimal in-memory StaticStore seeded with REAL rows: test/fixtures/rt/static-rows/ holds the source
 * lines byte for byte (Renfe Cercanías and ATM GTFS of 2026-12-11) for exactly the trips, stops and
 * routes the recorded GTFS-RT fixtures reference. They are read here as ingest reads them: fields
 * trimmed, Renfe ids prefixed ROD_ (ATM's own ids already carry their prefixes), times in seconds.
 * Only the methods real-time resolution uses are implemented.
 */
import { join } from "node:path";
import { RESTRICTED_FIXTURES } from "../helpers/restricted.js";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "csv-parse/sync";
import { parseGtfsTime, weekdayIndex } from "../../src/core/time.js";
import type { RouteRow, StaticStore, StopRow, StopTimeRow, TripRow } from "../../src/store/types.js";

interface Slice {
  stops: Array<[string, string | null, string, number, number, number, string | null, string]>;
  routes: Array<[string, string, string | null, string | null, number, string]>;
  trips: Array<[string, string, string, string | null, string]>;
  stopTimes: Record<string, Array<[number, string, number, number]>>;
  calendar: Array<[string, string, string, string]>;
  calendarDates: Array<[string, string, number]>;
}

const ROWS = fileURLToPath(new URL("../fixtures/rt/static-rows/", import.meta.url));
/** Renfe Cercanías + ATM FGC_ rows for the trips of test/fixtures/rt/renfe_*.pb and fgc_*.pb (2026-12-11). */
export const SLICE_PATH = ROWS + "base";
/** ATM AMB_ rows for the trips/stops/routes of the AMB GTFS-RT fixtures. */
export const AMB_SLICE_PATH = join(RESTRICTED_FIXTURES, "rt", "static-rows", "amb");
/** ATM TMB_ (and a few AMB_) stops and routes named by the TMB fixtures; `served-by.json` is derived. */
export const TMB_SLICE_PATH = join(RESTRICTED_FIXTURES, "rt", "static-rows", "tmb");
/** ATM FGC_ rows of the base slice (maintainer-only); Renfe rows stay in SLICE_PATH. */
export const FGC_SLICE_PATH = join(RESTRICTED_FIXTURES, "rt", "static-rows", "base");

const FEEDS = { renfe: { feedId: "renfe-cercanias", prefix: "ROD_" }, atm: { feedId: "atm", prefix: "" } } as const;
const DAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];

/** The rows of one static-rows directory, read as the ingest reads them. */
export function loadSlice(dir: string = SLICE_PATH): Slice {
  const out: Slice = { stops: [], routes: [], trips: [], stopTimes: {}, calendar: [], calendarDates: [] };
  for (const feed of ["renfe", "atm"] as const) {
    const fdir = `${dir}/${feed}`;
    let files: string[];
    try {
      files = readdirSync(fdir);
    } catch {
      continue;
    }
    const { feedId, prefix } = FEEDS[feed];
    const table = (f: string): Array<Record<string, string>> =>
      files.includes(f) ? (parse(readFileSync(`${fdir}/${f}`, "utf8"), { columns: (h: string[]) => h.map((c) => c.trim()), bom: true, trim: true, skip_empty_lines: true }) as Array<Record<string, string>>) : [];
    const opt = (v: string | undefined) => (v === undefined || v === "" ? null : v);
    const P = (v: string | undefined) => (opt(v) === null ? null : prefix + v);
    for (const r of table("stops.txt")) {
      out.stops.push([prefix + r.stop_id, opt(r.stop_code), r.stop_name!, Number(r.stop_lat), Number(r.stop_lon), Number(r.location_type || 0), P(r.parent_station), feedId]);
    }
    // As ingest: a route without agency_id belongs to the feed's only agency.
    const agencies = table("agency.txt");
    const defaultAgency = agencies.length === 1 ? agencies[0]!.agency_id : "";
    for (const r of table("routes.txt")) out.routes.push([prefix + r.route_id, prefix + (opt(r.agency_id) ?? defaultAgency), opt(r.route_short_name), opt(r.route_long_name), Number(r.route_type), feedId]);
    for (const r of table("trips.txt")) out.trips.push([prefix + r.trip_id, prefix + r.route_id, prefix + r.service_id, opt(r.trip_headsign), feedId]);
    for (const r of table("stop_times.txt")) {
      (out.stopTimes[prefix + r.trip_id] ??= []).push([Number(r.stop_sequence), prefix + r.stop_id, parseGtfsTime(r.arrival_time!)!, parseGtfsTime(r.departure_time!)!]);
    }
    for (const r of table("calendar.txt")) out.calendar.push([prefix + r.service_id, DAYS.map((d) => r[d]).join(""), r.start_date!, r.end_date!]);
    for (const r of table("calendar_dates.txt")) out.calendarDates.push([prefix + r.service_id, r.date!, Number(r.exception_type)]);
  }
  for (const rows of Object.values(out.stopTimes)) rows.sort((a, b) => a[0] - b[0]);
  return out;
}

interface TmbSlice {
  stops: Slice["stops"];
  routes: Slice["routes"];
  servedBy: Record<string, string[]>;
}

function mergeSlices(paths: string[]): Slice {
  const all = paths.map((p) => loadSlice(p));
  return {
    stops: all.flatMap((x) => x.stops),
    routes: all.flatMap((x) => x.routes),
    trips: all.flatMap((x) => x.trips),
    stopTimes: Object.assign({}, ...all.map((x) => x.stopTimes)) as Slice["stopTimes"],
    calendar: all.flatMap((x) => x.calendar),
    calendarDates: all.flatMap((x) => x.calendarDates),
  };
}

const notImplemented = (name: string) => () => {
  throw new Error(`fake-store: ${name} not implemented`);
};

export interface FakeStoreOptions {
  /** Trip ids to leave out (to simulate unmapped trips). */
  dropTrips?: string[];
  /** Also load the AMB slice (maintainer-only, RESTRICTED_FIXTURES/rt/static-rows/amb/). */
  withAmb?: boolean;
  /** Also load the TMB slice (maintainer-only, RESTRICTED_FIXTURES/rt/static-rows/tmb/). */
  withTmb?: boolean;
  /** SYNTHETIC: extra routes said to serve a stop (to exercise a code path real data never reaches). */
  extraServedBy?: Record<string, string[]>;
}

const fold = (x: string) =>
  x
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();

export function buildFakeStore(opts: FakeStoreOptions = {}): StaticStore {
  // FGC rows are added when present (maintainer checkout); an explicit AMB/TMB request must not silently get no rows.
  for (const [want, dir] of [[opts.withAmb, AMB_SLICE_PATH], [opts.withTmb, TMB_SLICE_PATH]] as const) {
    if (want && !existsSync(dir)) throw new Error(`fake-store: ${dir} is maintainer-only and absent here`);
  }
  const s = mergeSlices(opts.withAmb ? [SLICE_PATH, FGC_SLICE_PATH, AMB_SLICE_PATH] : [SLICE_PATH, FGC_SLICE_PATH]);
  const drop = new Set(opts.dropTrips ?? []);
  const stops = new Map<string, StopRow>(
    s.stops.map(([stopId, stopCode, name, lat, lon, locationType, parentStation, feedId]) => [
      stopId,
      { stopId, stopCode, name, lat, lon, locationType, parentStation, feedId },
    ]),
  );
  const routes = new Map<string, RouteRow>(
    s.routes.map(([routeId, agencyId, shortName, longName, routeType, feedId]) => [
      routeId,
      { routeId, agencyId, agencyName: agencyId, shortName, longName, routeType, color: null, feedId },
    ]),
  );
  const trips = new Map<string, TripRow>(
    s.trips
      .filter(([tripId]) => !drop.has(tripId))
      .map(([tripId, routeId, serviceId, headsign, feedId]) => [tripId, { tripId, routeId, serviceId, headsign, directionId: null, feedId }]),
  );
  const calendar = new Map(s.calendar.map(([id, days, start, end]) => [id, { days, start, end }]));
  const routesAtStop = new Map<string, Set<string>>();
  for (const [tripId, rows] of Object.entries(s.stopTimes)) {
    const t = trips.get(tripId);
    if (!t) continue;
    for (const [, stopId] of rows) {
      const set = routesAtStop.get(stopId) ?? new Set<string>();
      set.add(t.routeId);
      routesAtStop.set(stopId, set);
    }
  }
  if (opts.withTmb) {
    const t: TmbSlice = { ...loadSlice(TMB_SLICE_PATH), servedBy: (JSON.parse(readFileSync(`${TMB_SLICE_PATH}/served-by.json`, "utf8")) as { servedBy: TmbSlice["servedBy"] }).servedBy };
    for (const [stopId, stopCode, name, lat, lon, locationType, parentStation, feedId] of t.stops) {
      stops.set(stopId, { stopId, stopCode, name, lat, lon, locationType, parentStation, feedId });
    }
    for (const [routeId, agencyId, shortName, longName, routeType, feedId] of t.routes) {
      routes.set(routeId, { routeId, agencyId, agencyName: agencyId, shortName, longName, routeType, color: null, feedId });
    }
    for (const [stopId, rs] of Object.entries(t.servedBy)) routesAtStop.set(stopId, new Set(rs));
  }
  for (const [stopId, rs] of Object.entries(opts.extraServedBy ?? {})) routesAtStop.set(stopId, new Set([...(routesAtStop.get(stopId) ?? []), ...rs]));
  const exceptions = new Map(s.calendarDates.map(([id, date, type]) => [`${id}|${date}`, type]));

  return {
    regionId: "catalonia",
    provenance: () => ({ regionId: "catalonia", feeds: [], storeVersion: "fake-slice", ingestedAt: "2026-12-11T00:00:00Z" }),
    getStop: (id) => stops.get(id),
    findStopsByCode: (code) => [...stops.values()].filter((x) => x.stopCode === code),
    searchStopsByName: (q, limit) => [...stops.values()].filter((x) => fold(x.name).includes(fold(q))).slice(0, limit),
    routesByShortName: (sn) => [...routes.values()].filter((r) => r.shortName === sn).sort((a, b) => a.routeId.localeCompare(b.routeId)),
    nearbyStops: notImplemented("nearbyStops"),
    childStops: (parent) => [...stops.values()].filter((x) => x.parentStation === parent),
    getRoute: (id) => routes.get(id),
    routesServingStops: (ids) =>
      [...new Set(ids.flatMap((id) => [...(routesAtStop.get(id) ?? [])]))].map((r) => routes.get(r)).filter((r): r is RouteRow => !!r),
    getTrip: (id) => trips.get(id),
    tripStopTimes: (tripId): StopTimeRow[] =>
      trips.has(tripId)
        ? (s.stopTimes[tripId] ?? []).map(([stopSequence, stopId, arrivalSeconds, departureSeconds]) => ({
            tripId,
            stopId,
            stopSequence,
            arrivalSeconds,
            departureSeconds,
            interpolated: false,
          }))
        : [],
    isServiceActive: (serviceId, date) => {
      const ex = exceptions.get(`${serviceId}|${date}`);
      if (ex === 1) return true;
      if (ex === 2) return false;
      const c = calendar.get(serviceId);
      if (!c || date < c.start || date > c.end) return false;
      return c.days[weekdayIndex(date)] === "1";
    },
    departuresAtStops: notImplemented("departuresAtStops"),
    stopCount: () => stops.size,
    stopIndexOf: notImplemented("stopIndexOf"),
    stopIdOf: notImplemented("stopIdOf"),
    tripIdOf: notImplemented("tripIdOf"),
    tripIndexOf: notImplemented("tripIndexOf"),
    connectionsInWindow: notImplemented("connectionsInWindow"),
    footpathsFrom: notImplemented("footpathsFrom"),
    fareTables: notImplemented("fareTables"),
    close: () => undefined,
  };
}
