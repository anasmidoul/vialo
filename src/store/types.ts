/**
 * StaticStore contract — the query interface over ingested static GTFS (+ Fares v2).
 *
 * Implemented by src/store/sqlite-store.ts over a SQLite file built by streaming ingestion.
 * Every method must be index-backed: no per-query scan of large tables (stop_times,
 * connections, stop_areas). Region-agnostic: no operator/product ids appear here.
 *
 * Times: GTFS service-day seconds (seconds since local midnight of the service date; may be
 * >= 86400). Dates: "YYYYMMDD" strings in the region's timezone.
 */
import type { PlannerConfig } from "../config/types.js";
import type { StaticProvenance } from "../core/types.js";

/**
 * Planning-area bits of a point (service_spans.area_mask is the OR over a service's stops): bit k for each area
 * containing it (PlannerConfig.areas.list[k]); outside every area, the bits of the zones containing it (bit
 * list.length + j for zones[j]); outside both, the "elsewhere" bit (list.length + zones.length).
 */
export function planningBits(areas: NonNullable<PlannerConfig["areas"]>, p: { lat: number; lon: number }): number {
  const zones = areas.zones ?? [];
  const inBoxes = (boxes: Array<{ bbox: [number, number, number, number] }>, shift: number) =>
    boxes.reduce((b, { bbox: [w, s, e, n] }, k) => (p.lon >= w && p.lon <= e && p.lat >= s && p.lat <= n ? b | (1 << (shift + k)) : b), 0);
  return inBoxes(areas.list, 0) || inBoxes(zones, areas.list.length) || 1 << (areas.list.length + zones.length);
}

/**
 * One layer of a connection fetch (PlannerConfig.areas): services in any of `areaMask`'s areas, or in the national
 * layer when `national`, departing in [from, to] (within the fetch's outer window).
 */
export interface ConnectionLayer {
  areaMask?: number;
  national?: boolean;
  from: number;
  to: number;
}

export interface ConnectionWindowOptions {
  /** Also read the next service day's trips (at +86400) when the window runs past midnight. */
  nextServiceDay?: boolean;
  /** Read only these layers; absent: every service over the whole window. */
  layers?: ConnectionLayer[];
}

export interface StopRow {
  stopId: string;
  /** User-facing code (static stop_code) or null — FGC/Renfe stops have none. */
  stopCode: string | null;
  name: string;
  lat: number;
  lon: number;
  /** GTFS location_type (0 stop/platform, 1 station, ...). */
  locationType: number;
  parentStation: string | null;
  /** Static feed that provided the row. */
  feedId: string;
}

export interface RouteRow {
  routeId: string;
  agencyId: string;
  agencyName: string;
  shortName: string | null;
  longName: string | null;
  routeType: number;
  color: string | null;
  feedId: string;
}

export interface TripRow {
  tripId: string;
  routeId: string;
  serviceId: string;
  headsign: string | null;
  directionId: number | null;
  feedId: string;
  /** Public trip number (e.g. a train number); null/absent when the feed publishes none. */
  shortName?: string | null;
}

/** A static stop joined to the region's station register (RegionConfig.placeCatalogue). */
export interface StopPlaceRow {
  stopId: string;
  catalogueCode: string;
  catalogueName: string | null;
  municipality: string | null;
  province: string | null;
  /** The operator's commercial station group (stations sold as one), not proof of one place. */
  commercialGroup: string | null;
}

export interface StopTimeRow {
  tripId: string;
  stopId: string;
  stopSequence: number;
  arrivalSeconds: number;
  departureSeconds: number;
  /** True if the times are estimates interpolated at ingest (the feed published no time for this stop). */
  interpolated: boolean;
  /** GTFS pickup_type / drop_off_type, only when not 0 (regular): 1 none, 2 phone the agency, 3 tell the driver. */
  pickupType?: number;
  dropOffType?: number;
}

/** ConnectionBatch.pd bits: boarding not allowed at depStop (pickup_type 1) / alighting not allowed at arrStop (drop_off_type 1). */
export const CONN_NO_PICKUP = 1;
export const CONN_NO_DROP_OFF = 2;

/** A scheduled departure from a stop on a specific service date. */
export interface ScheduledDeparture {
  tripId: string;
  routeId: string;
  stopId: string;
  stopSequence: number;
  serviceDate: string;
  /**
   * Seconds since local midnight of the QUERY date passed to departuresAtStops (previous-service-day
   * trips are shifted by -86400, as in connectionsInWindow) — not of serviceDate.
   */
  arrivalSeconds: number;
  departureSeconds: number;
  headsign: string | null;
  /** True if this is the last stop of the trip (an arrival, not a departure). */
  isLastStop: boolean;
  /** True if the time is an estimate interpolated at ingest, not a published timetable time. */
  timeInterpolated: boolean;
  /**
   * GTFS pickup_type here, only when not 0: 2 phone the agency, 3 tell the driver (boarding on request). Rows where
   * boarding is not allowed (1) are not returned, except a trip's last stop (isLastStop, an arrival).
   */
  pickupType?: number;
  /**
   * The same physical train as published by another feed (trainIdentity twins), whose own row at this stop and
   * time was merged into this one: e.g. a Cercanías row naming the regional that continues beyond its terminus.
   */
  alsoRunsAs?: Array<{ tripId: string; routeId: string; headsign: string | null; stopSequence: number }>;
}

/**
 * Elementary connections (consecutive stop pairs of a trip) for the CSA router, as parallel
 * typed arrays sorted by departure time. Stops/trips are dense integer indexes; translate with
 * StaticStore.stopIdOf / tripIdOf. Times are seconds relative to local midnight of the QUERY date
 * (previous-service-day trips past midnight are shifted by -86400).
 */
export interface ConnectionBatch {
  length: number;
  depStop: Int32Array;
  arrStop: Int32Array;
  depTime: Int32Array;
  arrTime: Int32Array;
  trip: Int32Array;
  /** stop_sequence of the departure stop within the trip. */
  depSeq: Int32Array;
  /** CONN_NO_PICKUP | CONN_NO_DROP_OFF bits (0 = board and alight freely); absent = all 0. */
  pd?: Uint8Array;
  /** Service date each connection's trip runs on (YYYYMMDD), per trip index. */
  serviceDateOfTrip: Map<number, string>;
}

/** Walking link between two stops (synthesized from distance, parent/child, or transfers.txt). */
export interface Footpath {
  toStop: number;
  seconds: number;
  /** seconds is an operator-published minimum transfer time, not a straight-line walking estimate. */
  published: boolean;
}

/** Raw GTFS-Fares v2 tables (all small; stop_areas ~68k rows). Ids are as ingested. */
export interface FareTables {
  areas: Array<{ areaId: string; areaName: string | null }>;
  stopAreas: Array<{ areaId: string; stopId: string }>;
  networks: Array<{ networkId: string; networkName: string | null }>;
  routeNetworks: Array<{ networkId: string; routeId: string }>;
  fareMedia: Array<{ fareMediaId: string; fareMediaName: string | null; fareMediaType: number | null }>;
  riderCategories: Array<{
    riderCategoryId: string;
    riderCategoryName: string;
    isDefault: boolean;
    eligibilityUrl: string | null;
  }>;
  fareProducts: Array<{
    fareProductId: string;
    fareProductName: string | null;
    riderCategoryId: string | null;
    fareMediaId: string | null;
    /** Amount in minor units (cents), parsed exactly from the decimal string. */
    amountCents: number;
    currency: string;
  }>;
  fareLegRules: Array<{
    legGroupId: string | null;
    networkId: string | null;
    fromAreaId: string | null;
    toAreaId: string | null;
    fromTimeframeGroupId: string | null;
    toTimeframeGroupId: string | null;
    fareProductId: string;
    rulePriority: number | null;
  }>;
  fareLegJoinRules: Array<{
    fromNetworkId: string;
    toNetworkId: string;
    fromStopId: string | null;
    toStopId: string | null;
  }>;
  fareTransferRules: Array<{
    fromLegGroupId: string | null;
    toLegGroupId: string | null;
    transferCount: number | null;
    durationLimit: number | null;
    durationLimitType: number | null;
    fareTransferType: number;
    fareProductId: string | null;
  }>;
}

/** Service-date horizon of one static feed (YYYYMMDD, region timezone). */
export interface FeedServiceRange {
  feedId: string;
  /** The feed's configured idPrefix (stop/trip/route ids of this feed start with it); null = none. */
  idPrefix: string | null;
  /** Earliest / latest date covered by the feed's calendar (null when it has no calendar data). */
  firstServiceDate: string | null;
  lastServiceDate: string | null;
}

export interface StaticStore {
  readonly regionId: string;
  provenance(): StaticProvenance;

  // --- stops ---
  getStop(stopId: string): StopRow | undefined;
  /** All stops whose stop_code equals `code` (codes repeat across operators). */
  findStopsByCode(code: string): StopRow[];
  /** Case/accent-insensitive name search, best matches first. */
  searchStopsByName(query: string, limit: number): StopRow[];
  /** Stops within radiusM of a point, nearest first (R*Tree backed). */
  nearbyStops(lat: number, lon: number, radiusM: number, limit: number): Array<StopRow & { distanceM: number }>;
  childStops(parentStopId: string): StopRow[];
  /** wheelchair_boarding as published (0/1/2, null if absent) for these stop ids; optional (SQLite store). */
  wheelchairBoarding?(stopIds: string[]): Map<string, number | null>;

  // --- routes / trips ---
  getRoute(routeId: string): RouteRow | undefined;
  /** Routes with at least one trip calling at any of the given stops. */
  routesServingStops(stopIds: string[]): RouteRow[];
  /**
   * Routes whose route_short_name equals `shortName` exactly (all feeds/operators; callers filter).
   * Optional so test fakes need not implement it; SqliteStore always does.
   */
  routesByShortName?(shortName: string): RouteRow[];
  getTrip(tripId: string): TripRow | undefined;
  /** Trips whose public number (trip short name) equals `shortName`. Optional so test fakes need not implement it. */
  tripsByShortName?(shortName: string): TripRow[];
  /** Distinct (from stop id, to stop id, feed id) timetable segments. Optional so test fakes need not implement it. */
  distinctSegments?(): Array<[string, string, string]>;
  /** Distinct normalized words of every stop name (spelling suggestions). Optional so test fakes need not implement it. */
  nameTokenVocabulary?(): string[];
  /** Every stop joined to the station register (empty without one). Optional so test fakes need not implement it. */
  stopPlaces?(): StopPlaceRow[];
  tripStopTimes(tripId: string): StopTimeRow[];
  /**
   * Trips of other feeds that are the same physical train (StaticFeedConfig.trainIdentity), on whichever days
   * both run; preferred = the twin is the preferred representation. Optional so test fakes need not implement it.
   */
  trainTwins?(tripId: string): Array<{ tripId: string; preferred: boolean; shared: number }>;
  isServiceActive(serviceId: string, serviceDate: string): boolean;

  /**
   * Scheduled departures at any of `stopIds` for the given local date, between fromSeconds and
   * toSeconds (seconds since local midnight of `date`), including previous-service-day trips that
   * run past midnight. Sorted by departure time, at most `limit`.
   */
  departuresAtStops(
    stopIds: string[],
    date: string,
    fromSeconds: number,
    toSeconds: number,
    limit: number,
  ): ScheduledDeparture[];

  // --- routing graph ---
  stopCount(): number;
  stopIndexOf(stopId: string): number | undefined;
  stopIdOf(index: number): string;
  tripIdOf(index: number): string;
  tripIndexOf(tripId: string): number | undefined;
  /**
   * Connections departing in [fromSeconds, toSeconds] (relative to `date` midnight) on active services.
   * With `nextServiceDay`, a window past midnight also includes the next service day's trips (shifted
   * by +86400); callers keep the window under 24 h so one trip index never appears for two days.
   */
  connectionsInWindow(date: string, fromSeconds: number, toSeconds: number, opts?: ConnectionWindowOptions): ConnectionBatch;
  /** Walking links from a stop index (precomputed at ingest). */
  footpathsFrom(stopIndex: number): readonly Footpath[];

  // --- fares ---
  fareTables(): FareTables;

  /**
   * Service-date range per static feed. A query date after a feed's lastServiceDate is beyond its
   * static horizon (no scheduled service is known, which is not the same as "no service"). Map
   * ids to feeds with StopRow/RouteRow/TripRow.feedId or the range's idPrefix. Optional so test
   * fakes need not implement it; SqliteStore always does.
   */
  feedServiceRanges?(): FeedServiceRange[];

  /**
   * Service-date range of the services whose service_id starts with `prefix` (any feed), or null
   * when no service has that prefix. Lets an operator inside an un-namespaced multi-operator feed
   * (ids like "FGC_...") get its own horizon instead of the whole feed's. Optional so test fakes
   * need not implement it; SqliteStore always does (cached per prefix).
   */
  serviceRangeForIdPrefix?(prefix: string): { firstServiceDate: string | null; lastServiceDate: string | null } | null;

  /**
   * Last service date (YYYYMMDD) of each route whose route_id starts with `prefix`, over the services of its
   * trips. Lets one line's timetable end be reported when another line of the same operator runs longer.
   * Optional so test fakes need not implement it; SqliteStore caches it per prefix.
   */
  routeServiceEndsForIdPrefix?(prefix: string): Array<{ routeId: string; shortName: string | null; lastServiceDate: string }>;

  close(): void;
}
