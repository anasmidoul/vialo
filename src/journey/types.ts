/**
 * Journey planning contract. A `JourneyPlanner` is swappable (in-process CSA today; an external
 * planner could implement the same interface). Region-agnostic: no operator/product ids here.
 *
 * Time conventions:
 *  - `*Seconds` on an Itinerary / WalkLeg / PlanRequest: seconds since local midnight of the QUERY
 *    date (may be negative for trips of the previous service day, or >= 86400).
 *  - `scheduled*Seconds` / `realtime*Seconds` on a TransitLeg: GTFS service-day seconds relative to
 *    the leg's own `serviceDate` (so they can be matched against stop_times and fare timeframes).
 *  - `*Epoch`: Unix epoch seconds of the EFFECTIVE time (real-time when known, else scheduled).
 */
import type { RealtimeOverlay } from "../core/overlay.js";

export type Place =
  | { kind: "stop"; stopId: string }
  | { kind: "coord"; lat: number; lon: number; label?: string };

export interface PlanRequest {
  from: Place;
  to: Place;
  /** Query date YYYYMMDD (region timezone). */
  date: string;
  /** Earliest departure, seconds since local midnight of `date`. */
  departSeconds: number;
  /** Arrival horizon (s after departSeconds); default PlannerConfig.arrivalHorizonSeconds. */
  arrivalHorizonSeconds?: number;
  /** Itineraries to return (default 3). */
  maxAlternatives?: number;
  overlay?: RealtimeOverlay;
  /** Apply `overlay` before routing. Default: true when an overlay is given. */
  applyRealtime?: boolean;
}

/** Per-leg real-time status. Absent from the overlay ⇒ `scheduled-only`, never "on time". */
export type LegRealtimeStatus = "live" | "scheduled-only" | "canceled";

export interface LegRealtime {
  status: LegRealtimeStatus;
  /**
   * Machine-readable reason: null for a fully live leg; e.g. "realtime-not-applied",
   * "trip-absent-from-overlay", "no-prediction-at-boarding-stop", "no-prediction-at-alighting-stop".
   */
  reason: string | null;
  /** Human-readable explanation (operator coverage reason when known). */
  detail: string;
  /** Provenance of the live state, null when not live. */
  feedId: string | null;
  feedTimestamp: string | null;
  /**
   * Non-null when the live time at that leg end is an ESTIMATE, not a published prediction:
   * "carried-forward-from-earlier-stop" (delay of an earlier stop assumed to persist),
   * "trip-level-delay-applied" (the feed's trip-level delay applied to the timetable) or
   * "other-side-delay-applied" (e.g. an arrival-only update used for the departure).
   */
  departureEstimate: string | null;
  arrivalEstimate: string | null;
  /** (additive) Live data predicts another platform of the same station at this leg's boarding / alighting stop. */
  platformChanged?: Array<"boarding" | "alighting">;
}

export interface TransitLeg {
  mode: "transit";
  tripId: string;
  routeId: string;
  /** Derived from region config `operators[].staticIdPrefixes`; null if no prefix matches. */
  operatorId: string | null;
  routeShortName: string | null;
  /** (additive) Public trip number, e.g. a train number; null when the feed publishes none. */
  tripShortName?: string | null;
  headsign: string | null;
  /** Platform-level stop ids (resolvable to fare areas). */
  fromStopId: string;
  toStopId: string;
  fromStopSequence: number;
  toStopSequence: number;
  /** Service date (YYYYMMDD) of the trip — may be the day before the query date. */
  serviceDate: string;
  /** Service-day seconds relative to `serviceDate`. */
  scheduledDepartureSeconds: number;
  scheduledArrivalSeconds: number;
  /** Predicted times (service-day seconds); null when there is no live prediction for that stop. */
  realtimeDepartureSeconds: number | null;
  realtimeArrivalSeconds: number | null;
  realtime: LegRealtime;
  /** Effective (real-time if known, else scheduled) epoch seconds. */
  departureEpoch: number;
  arrivalEpoch: number;
  /** Stops the vehicle calls at strictly between boarding and alighting (skipped stops excluded). */
  intermediateStopCount: number;
  /** The timetable time itself is an estimate interpolated at ingest (the feed published none). */
  departureInterpolated: boolean;
  arrivalInterpolated: boolean;
  /** Only when true: the trip's feed runs by frequency (scheduleKind "headway-band"); its timetable times are nominal. */
  nominalTime?: true;
  /**
   * (additive) Only when the timetable serves a leg end on request (GTFS pickup_type / drop_off_type 2 or 3): the
   * rider must phone the operator in advance ("phone-agency") or tell the driver ("tell-driver") to board / alight.
   */
  onRequest?: { boarding?: OnRequest; alighting?: OnRequest };
  /**
   * (additive) Only when true: the live feed matched this train by number to a trip of the previous daily timetable
   * file (Renfe AV/LD renames trip ids daily; the store is one file behind): its timetable times may have changed.
   */
  timetableFromPreviousFile?: true;
}

export type OnRequest = "phone-agency" | "tell-driver";

export type WalkEnd = { kind: "stop"; stopId: string } | { kind: "coord"; lat: number; lon: number; label?: string };

export interface WalkLeg {
  mode: "walk";
  /** "direct": walk-only itinerary (origin and destination within accessRadiusM). */
  kind: "access" | "transfer" | "egress" | "direct";
  from: WalkEnd;
  to: WalkEnd;
  durationSeconds: number;
  /**
   * "published": the duration is an operator's published minimum transfer time (GTFS transfers.txt).
   * "estimated": straight-line distance × detour factor ÷ walking speed — not street-routed directions.
   */
  durationSource: "published" | "estimated";
  /** Query-date relative seconds. */
  departureSeconds: number;
  arrivalSeconds: number;
  departureEpoch: number;
  arrivalEpoch: number;
}

export type Leg = TransitLeg | WalkLeg;

/** Confidence of one transit leg (index into `legs`). Never blended into a single number. */
export interface LegConfidence {
  legIndex: number;
  status: LegRealtimeStatus;
  reason: string | null;
}

export interface Itinerary {
  legs: Leg[];
  /** Query-date relative seconds (effective times). */
  departureSeconds: number;
  arrivalSeconds: number;
  departureEpoch: number;
  arrivalEpoch: number;
  durationSeconds: number;
  /** Number of vehicle changes (transit legs − 1). */
  transfers: number;
  /** Total walking time (access + transfers + egress). */
  walkSeconds: number;
  /** True iff the overlay was applied when computing this itinerary (see legConfidence per leg). */
  realtimeApplied: boolean;
  legConfidence: LegConfidence[];
}

export interface PlanNote {
  /** e.g. "no-connection", "origin-no-nearby-stop", "unknown-origin-stop", "realtime-not-applied". */
  code: string;
  message: string;
}

export interface PlanStats {
  /** Connections in the fetched window (before real-time edits). */
  connectionsFetched: number;
  /** Connections routed over (after real-time edits). */
  connectionsRouted: number;
  /** Connections visited by the scan, summed over rounds and re-runs. */
  connectionsScanned: number;
  realtime: {
    tripsWithLiveState: number;
    tripsCanceled: number;
    tripsShifted: number;
    skippedStopEvents: number;
  };
  elapsedMs: number;
}

export interface PlanResult {
  planner: string;
  /** Deduplicated, Pareto-filtered, sorted by arrival. */
  itineraries: Itinerary[];
  realtimeApplied: boolean;
  notes: PlanNote[];
  stats: PlanStats;
}

export interface JourneyPlanner {
  name: string;
  plan(req: PlanRequest): Promise<PlanResult>;
}
