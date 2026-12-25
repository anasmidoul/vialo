/**
 * Result types of the live stop & location module. Every result carries a natural-language
 * `summary`; every result with real-time content carries per-operator coverage, real-time
 * provenance per source and the static provenance.
 *
 * Honesty rules encoded here:
 *  - `liveTime` is non-null only for status `live` / `live-propagated`;
 *  - `delaySeconds` is null unless a live source gave (or let us derive) it — never a default 0;
 *  - scheduled rows always say why they are not live (`statusReason`).
 */
import type { PlaceGroup } from "./places.js";
import type { RegionConfig } from "../config/types.js";
import type { Coverage, RealtimeProvenance, StaticProvenance } from "../core/types.js";
import type { RealtimeService } from "../realtime/service.js";
import type { StaticStore } from "../store/types.js";

/** The subset of RealtimeService this module uses (lets tests pass a fake). */
export type RealtimeSource = Pick<RealtimeService, "tripUpdates" | "alerts" | "stopArrivals" | "operatorStatus"> & Partial<Pick<RealtimeService, "buildOverlay">>;

export interface StopsDeps {
  store: StaticStore;
  realtime: RealtimeSource;
  region: RegionConfig;
}

// --- resolveStop / linesAtStop ------------------------------------------------------------

export interface StopCandidate {
  /** Station id when the stop has a parent station (platforms are grouped), else the stop id. */
  stopId: string;
  name: string;
  /** User-facing code of the stop (or of the matched platform), null if none. */
  stopCode: string | null;
  operatorId: string | null;
  operatorName: string | null;
  /** Route short names serving the stop or any of its platforms. */
  lines: string[];
  lat: number;
  lon: number;
  /** Platform/child stop ids grouped under this candidate (includes the matched stop and the same pole's records of other operators). */
  platformIds: string[];
  /**
   * (additive) One entry per publisher of this pole, first the matched one: Catalan operators share
   * stop codes, so one physical stop can have several stop ids (e.g. AMB_000286 + TMB_2.286.693860).
   */
  operatorStops: Array<{
    stopId: string;
    operatorId: string | null;
    operatorName: string | null;
    lines: string[];
    /** (additive) Only when this stop id's lines belong to several operators (e.g. Renfe AV/LD/MD and Rodalies at one ROD_ station): each operator's lines. */
    lineGroups?: Array<{ operatorName: string | null; lines: string[] }>;
  }>;
  matchedBy: "stop-id" | "stop-code" | "name";
  /** For ambiguous results: how far this candidate is from the first one (helps a human pick). */
  distanceHint: string | null;
  /**
   * (additive) Static access data, only from feeds whose config sets stopAccess "expose": the station's
   * wheelchair_boarding and its entrances. Never live lift or escalator status.
   */
  access?: StopAccess;
}

export interface StopAccess {
  /** GTFS wheelchair_boarding as published: 1 accessible, 2 not, 0 or null no information. Null when the station row is not from an exposing feed. */
  stationWheelchairBoarding: number | null;
  entrances: Array<{ stopId: string; name: string; lat: number; lon: number; wheelchairBoarding: number | null }>;
  /** Static feeds the data comes from. */
  feedIds: string[];
  note: string;
}

export interface ResolveStopResult {
  status: "resolved" | "ambiguous" | "not-found";
  candidates: StopCandidate[];
  /** Never auto-picked. not-found: stops the query may have meant; resolved by a bare stop id: other stops using the same digits as their code. */
  suggestions: StopCandidate[];
  message: string;
  summary: string;
  /** (additive) The stations of the municipality the query names, from the region's station register. Never a pick. */
  placeGroups?: PlaceGroup[];
  /** (additive) The query actually searched when an alias or a spelling correction rewrote it. */
  searchedAs?: { query: string; reason: "alias" | "spelling" };
}

export type TransitMode =
  | "tram"
  | "metro"
  | "rail"
  | "bus"
  | "ferry"
  | "cable-tram"
  | "aerial-lift"
  | "funicular"
  | "trolleybus"
  | "monorail"
  | "other";

export interface LineAtStop {
  /** The line's route; for a grouped line (OperatorConfig.groupLinesByShortName), the first of routeIds. */
  routeId: string;
  /** Only on a grouped line: every route listed as this one line. */
  routeIds?: string[];
  shortName: string | null;
  longName: string | null;
  mode: TransitMode;
  routeType: number;
  operatorId: string | null;
  operatorName: string | null;
  agencyName: string;
  color: string | null;
  /** A SAMPLE of up to 3 destinations per direction from the day's timetable (scan stops once a line
   *  repeats itself, so rare short-turn destinations may be missing). */
  directions: Array<{ directionId: number | null; destinations: string[] }>;
}

export interface LinesAtStopResult {
  status: "ok" | "not-found";
  stop: { stopId: string; name: string; platformIds: string[] } | null;
  lines: LineAtStop[];
  /** Always true: `directions[].destinations` are EXAMPLES, not a complete list (rare short-turns may be missing). */
  destinationsAreSample: true;
  /** Answer-level caveats, e.g. an expired static timetable. */
  notes: string[];
  staticProvenance: StaticProvenance;
  summary: string;
}

// --- stopBoard ------------------------------------------------------------------------------

export type DepartureStatus =
  | "live"
  | "live-propagated"
  | "canceled"
  | "canceled-at-this-stop"
  | "scheduled-only"
  | "no-data";

/**
 * What a rider is told about one departure's time, shown next to it:
 *  - EN TIEMPO REAL: the operator's own current prediction (or cancellation) for THIS departure at THIS stop;
 *  - ESTIMACIÓN EN VIVO: our estimate from a live delay reported for this trip elsewhere (earlier stop / trip delay);
 *  - HORARIO: timetable only, because no live source for this operator is in use on this server;
 *  - SIN DATOS EN TIEMPO REAL: a live source is in use but gave nothing reliable for this departure
 *    (trip not in the feed, feed stale or failed, no prediction for this stop): the timetable time, not known to be on time.
 */
export type DataStatus = "EN TIEMPO REAL" | "ESTIMACIÓN EN VIVO" | "HORARIO" | "SIN DATOS EN TIEMPO REAL";

export interface BoardRow {
  operatorId: string | null;
  routeId: string;
  routeShortName: string | null;
  mode: TransitMode;
  tripId: string;
  serviceDate: string;
  stopId: string;
  stopSequence: number;
  destination: string | null;
  destinationSource: "headsign" | "last-stop" | null;
  directionId: number | null;
  /** Scheduled departure, ISO-8601 with the region's UTC offset. */
  scheduledTime: string;
  /** Scheduled departure, local HH:MM. */
  scheduledLocal: string;
  /** Predicted departure (ISO), only for live / live-propagated. */
  liveTime: string | null;
  liveLocal: string | null;
  delaySeconds: number | null;
  /** Where the delay came from: the feed's delay field, predicted − scheduled, or the trip-level delay. */
  delaySource: "feed" | "derived-from-schedule" | "feed-trip-delay" | null;
  /** For live-propagated: the earlier stop whose reported delay was carried forward. */
  propagatedFrom: { stopId: string | null; stopSequence: number | null } | null;
  status: DepartureStatus;
  /** Machine-readable reason, e.g. "no-update-for-trip", "missing-credentials", "stale-feed". */
  reasonCode: string | null;
  statusReason: string;
  /** Informal, non-standard platform hint (e.g. Renfe vehicle label "PLATF.(6)"). */
  platformHint: { value: string; informal: true; source: string } | null;
  /** True when the live feed predicts a different platform of the same station for this departure. */
  platformChanged: boolean;
  /** The predicted platform's stop id when `platformChanged`, else null. */
  livePlatformStopId: string | null;
  /** True when the scheduled time was estimated by us between timetable points. */
  timeInterpolated: boolean;
  /** "scheduled", or "scheduled (estimated between timetable points)" for interpolated times. */
  scheduledLabel: string;
  /** (additive) Rider-facing label of this row's time (see DataStatus). */
  dataStatus: DataStatus;
  /**
   * (additive) The same physical train as published by another timetable (train twins), merged into this row: e.g.
   * a Cercanías row naming the regional that continues past its terminus. The row's live data is the newer of both.
   */
  alsoRunsAs?: Array<{ tripId: string; routeShortName: string | null; destination: string | null }>;
  /** (additive) Whole minutes from now to this departure (live/estimated time if any, else scheduled); 0 = due now. */
  minutes: number;
  /**
   * (additive) Only when true: the trip's feed runs by frequency (scheduleKind "headway-band"), so its
   * timetable time is nominal, not an exact departure. Never live.
   */
  nominalTime?: true;
  /**
   * (additive) Only when the timetable serves this stop on request (GTFS pickup_type 2 or 3): to board, phone the
   * operator in advance ("phone-agency") or signal the driver ("tell-driver"). Departures that pick nobody up here
   * (pickup_type 1, set-down only) are never listed.
   */
  boardingOnRequest?: "phone-agency" | "tell-driver";
  /**
   * (additive) Only when true: the live feed matched this train by number to a trip of the previous daily timetable
   * file (Renfe AV/LD renames trip ids daily; the store is one file behind): its timetable times may have changed.
   */
  timetableFromPreviousFile?: true;
  /** (additive) Only with a `towards` filter: the later stop of this trip that matched it, with its scheduled time. */
  via?: { stopId: string; name: string; scheduledLocal: string };
}

export interface LiveStopArrival {
  operatorId: string;
  stopCode: string;
  stopId: string;
  routeShortName: string | null;
  destination: string | null;
  predictedTime: string | null;
  predictedLocal: string | null;
  secondsToArrival: number | null;
  predictedArrivalSource: "absolute" | "relative-to-fetch" | null;
  status: "live";
  /** (additive) Always EN TIEMPO REAL: a current stop-level prediction from the operator. */
  dataStatus: "EN TIEMPO REAL";
  /** Stop-level predictions cannot be matched one-to-one with scheduled trips. */
  note: string;
  sourceShapeUnverified: boolean;
}

export interface OperatorCoverage {
  operatorId: string;
  name: string;
  /** Coverage of THIS answer for this operator (live only if live content is present). */
  coverage: Coverage;
  reason: string | null;
  detail: string;
  /** Raw status of the operator's live source(s) consulted. */
  feeds: Array<{ feedId: string; kind: string; coverage: Coverage; reason: string | null; detail: string }>;
  counts: Partial<Record<DepartureStatus, number>>;
}

export interface StopAlert {
  operatorId: string;
  alertId: string;
  /** Text in the preferred language (ca, es, en, then any). */
  header: string | null;
  description: string | null;
  language: string | null;
  url: string | null;
  /** Cause/effect as published; null when the operator published UNKNOWN. */
  cause: string | null;
  effect: string | null;
  causeEffectNote: string | null;
  activePeriods: Array<{ start: string | null; end: string | null }>;
  activeNow: boolean;
  /** Which of the area's stops/routes/trips the alert names. */
  matchedBy: string[];
  /** Number of identical alerts (same text) merged into this one (e.g. per-trip notes). */
  mergedCount: number;
  /** Coverage of the snapshot the alert came from ("scheduled-only" = stale/unverified snapshot). */
  snapshotCoverage: Coverage;
  /** Every match names a specific train (`trip:` in matchedBy): it applies to that train only, not to the line or stop. */
  tripSpecific: boolean;
  /** Service dates (YYYYMMDD) of the train runs named (`@date:` in matchedBy); a dated train alert applies on these days only. */
  serviceDates: string[];
}

export interface Coverages {
  /** Overall coverage of the answer; see `perOperator` — never a blend. */
  coverage: Coverage;
  /**
   * Why the overall label is not simply that of every operator: "partial-live" when some operators are
   * live but others are scheduled-only or have no data (the answer is then "scheduled-only", never
   * "live"); null when every operator shares one label.
   */
  coverageReason: string | null;
  coverageNote: string;
  perOperator: OperatorCoverage[];
  realtimeProvenance: RealtimeProvenance[];
  staticProvenance: StaticProvenance;
}

export interface StopBoardResult extends Coverages {
  status: "ok" | "not-found";
  /** `operatorStopIds` (additive): this pole's stop id per publisher, first the one asked for (see StopCandidate.operatorStops). */
  stop: { stopId: string; name: string; platformIds: string[]; operatorStopIds?: string[] } | null;
  window: { from: string; to: string; minutes: number };
  /** (additive) Filters applied to departures and liveArrivals, when given. */
  filter?: { line: string | null; towards: string | null };
  departures: BoardRow[];
  /** Stop-level live predictions (e.g. TMB iBus), listed separately from scheduled rows. */
  liveArrivals: LiveStopArrival[];
  alerts: StopAlert[];
  /** (additive) Alerts on a line here naming a stop that could not be located; not placed at this stop. */
  unlocatedAlerts?: StopAlert[];
  /** Answer-level caveats, e.g. an expired static timetable (never reported as "no service"). */
  notes: string[];
  /** (additive) For a station without a timetable (access data only): stops with lines a short walk away. */
  walkTo?: WalkTo[];
  summary: string;
}

export interface WalkTo {
  stopId: string;
  name: string;
  lines: string[];
  /** From the ingest footpaths (straight-line estimate or published transfer time), rounded up to at least 1. */
  walkMinutes: number;
}

// --- location -------------------------------------------------------------------------------

export interface LocationRefusal {
  status: "location-permission-required" | "invalid-location" | "out-of-region";
  message: string;
  /** What the caller can do instead (place name / stop). */
  alternatives: string[];
  summary: string;
}

export interface NearbyStop {
  stopId: string;
  name: string;
  distanceM: number;
  walkingMinutes: number;
  operators: Array<{ operatorId: string | null; name: string | null }>;
  lines: Array<{ shortName: string | null; mode: TransitMode; operatorId: string | null }>;
  platformIds: string[];
  nextDepartures: BoardRow[];
}

export interface NearbyResult extends Coverages {
  status: "ok";
  radiusM: number;
  stops: NearbyStop[];
  /** Stops within the radius not listed (limit/work cap) or served by no line. */
  omitted: { beyondLimit: number; withoutService: number };
  liveArrivals: LiveStopArrival[];
  /** Answer-level caveats, e.g. an expired static timetable for operators in the area. */
  notes: string[];
  summary: string;
}

export interface OperatorAlerts {
  operatorId: string;
  name: string;
  coverage: Coverage;
  reason: string | null;
  detail: string;
  provenance: RealtimeProvenance | null;
  alerts: StopAlert[];
  /** (additive) The alert feed this entry comes from ("" when none applies). */
  feedId: string;
  /**
   * (additive) Alerts on a line serving the scope that name a stop which could not be located in the
   * timetable data, or that name a train not found in it at a stop / on a line of the scope
   * (`unresolved-trip:` in matchedBy), or a known train with no service date to identify its run
   * (`undated-trip:`): possibly relevant, never placed or widened, never dropped.
   */
  unlocatedAlerts: StopAlert[];
}

export interface AlertsResult extends Coverages {
  status: "ok" | "not-found";
  scope: { kind: "area"; radiusM: number; stopsConsidered: number } | { kind: "stop"; stopId: string; name: string };
  operators: OperatorAlerts[];
  summary: string;
}
