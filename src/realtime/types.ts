/**
 * Normalized real-time model. Every operator adapter (standard GTFS-RT, Opendatasoft-hosted
 * GTFS-RT, keyed REST, token-gated aggregation...) produces these types, so the rest of the
 * system never sees operator-specific shapes.
 *
 * Honesty rules:
 *  - a snapshot ALWAYS carries coverage + note; provenance is null only when nothing was fetched;
 *  - resolved static ids are null when resolution failed — never guessed;
 *  - delays are null when not derivable — never defaulted to 0.
 */
import type { OperatorCoverageBaseline } from "../config/types.js";
import type { Coverage, CoverageNote, RealtimeProvenance } from "../core/types.js";

export type TripScheduleRelationship =
  | "SCHEDULED"
  | "ADDED"
  | "UNSCHEDULED"
  | "CANCELED"
  | "DUPLICATE"
  | "DELETED"
  | "NEW"
  | "REPLACEMENT"
  | "UNKNOWN";

export type StopScheduleRelationship = "SCHEDULED" | "SKIPPED" | "NO_DATA" | "UNSCHEDULED" | "UNKNOWN";

export interface RtStopTimeUpdate {
  /** Stop id as published by the feed. */
  rtStopId: string | null;
  /** Resolved static stop id, or null if unresolvable. */
  stopId: string | null;
  stopSequence: number | null;
  /** Predicted absolute times (epoch seconds) as published, or null. */
  arrivalTime: number | null;
  departureTime: number | null;
  /** Delay in seconds: from the feed's delay field, or derived (predicted − scheduled) when the
   *  operator publishes absolute times and the trip resolved; null otherwise. */
  arrivalDelay: number | null;
  departureDelay: number | null;
  /** How the delay was obtained. */
  delaySource: "feed" | "derived-from-schedule" | null;
  scheduleRelationship: StopScheduleRelationship;
  /**
   * (additive) The RT stop differs from the scheduled stop but shares its parent station (e.g. FGC
   * PE3 vs scheduled PE4): matched through the parent; `stopId` is the RT platform.
   */
  platformChanged?: boolean;
}

export interface RtTripUpdate {
  entityId: string;
  /** Trip id as published by the feed. */
  rtTripId: string | null;
  /** Resolved static trip id, or null if unresolvable. */
  tripId: string | null;
  /** Resolved static route id (via the static trip), or null. */
  routeId: string | null;
  /** Service date YYYYMMDD: from the feed if present, else inferred from the static trip (see `startDateSource`). */
  startDate: string | null;
  startDateSource: "feed" | "inferred" | null;
  scheduleRelationship: TripScheduleRelationship;
  /** TripUpdate.delay if published. */
  tripDelay: number | null;
  stopTimeUpdates: RtStopTimeUpdate[];
  vehicleLabel: string | null;
  /** Non-standard platform hint parsed from vehicle labels (e.g. Renfe "PLATF.(6)"), flagged as informal. */
  platformHint: string | null;
  timestamp: number | null;
  /**
   * (additive) Only when the feed's trip id is from a newer daily timetable file than the store's and the trip was
   * matched by train number (ResolutionConfig.datedTripId): the store's times for it come from the previous file.
   */
  matchedBy?: "train-number";
}

export interface LocalizedText {
  /** language code ("" when unspecified) → text */
  [lang: string]: string;
}

export interface RtInformedEntity {
  agencyId: string | null;
  rtRouteId: string | null;
  routeId: string | null;
  rtStopId: string | null;
  stopId: string | null;
  rtTripId: string | null;
  tripId: string | null;
  /**
   * The selector's own TripDescriptor.start_date (YYYYMMDD as published), or null when it gives none.
   * A trip id names one run per service day: without this date the run is not identified.
   */
  startDate: string | null;
  /** True if every id present in the selector resolved to a static entity. */
  resolved: boolean;
  /**
   * (additive) The resolved line of a selector whose STOP could not be located. Never used to match
   * (that would widen a stop-level notice to the whole line); only to tell that an alert on this line
   * names a stop that could not be placed, so answers can report it instead of hiding it.
   */
  unlocatedRouteId?: string | null;
}

export interface RtAlert {
  entityId: string;
  cause: string;
  effect: string;
  header: LocalizedText;
  description: LocalizedText;
  url: LocalizedText;
  /** Active periods as epoch seconds; empty = always active. */
  activePeriods: Array<{ start: number | null; end: number | null }>;
  informedEntities: RtInformedEntity[];
  /** (additive) The source's own classification codes, kept as published (non-GTFS-RT sources). */
  sourceCodes?: Record<string, string>;
}

export interface RtVehiclePosition {
  entityId: string;
  rtTripId: string | null;
  tripId: string | null;
  lat: number | null;
  lon: number | null;
  rtStopId: string | null;
  stopId: string | null;
  currentStatus: string | null;
  timestamp: number | null;
  vehicleId: string | null;
  vehicleLabel: string | null;
  /** (additive) Non-standard platform hint parsed from the vehicle label (e.g. Renfe "PLATF.(6)"); informal. */
  platformHint: string | null;
  /** (additive) Service date of the resolved trip (present only when the trip resolved). */
  startDate?: string;
}

/** Stop-level arrival prediction from a non-GTFS-RT source (e.g. TMB iBus). */
export interface RtStopArrival {
  /** Stop key used by the source (e.g. TMB stop code). */
  sourceStopKey: string;
  stopId: string | null;
  routeShortName: string | null;
  destination: string | null;
  /** Seconds to arrival as published by the source at fetch time; null if absent. */
  secondsToArrival: number | null;
  /** Absolute predicted arrival (epoch s) if published, or fetch-time + secondsToArrival. */
  predictedArrival: number | null;
  predictedArrivalSource: "absolute" | "relative-to-fetch" | null;
  /** (additive) Direction as published by the source (e.g. 1/2); null/absent when it has none. */
  directionId?: number | null;
}

/** Measured resolution statistics for one snapshot (drives runtime confidence). */
export interface ResolutionStats {
  tripsTotal: number;
  tripsResolved: number;
  stopsTotal: number;
  stopsResolved: number;
  /** tripsResolved/tripsTotal, null when tripsTotal = 0. */
  tripResolutionRate: number | null;
  stopResolutionRate: number | null;
  // --- additive ---
  /** Stop-time updates of in-scope trips, and how many were matched to a stop_time of the resolved trip. */
  stopTimeUpdatesTotal: number;
  stopTimeUpdatesMatched: number;
  stopTimeUpdateMatchRate: number | null;
  /** Alert informed-entity selectors (alerts only; 0 otherwise). */
  informedEntitiesTotal: number;
  informedEntitiesResolved: number;
  informedEntityResolutionRate: number | null;
  /** Entities dropped before resolution because they are outside the region (national feeds). */
  outOfScope: number;
  /** Count of unresolved entities by reason, e.g. "trip-not-in-static", "service-inactive-on-start-date". */
  unresolvedReasons: Record<string, number>;
  /** (additive) Stop-only alert selectors whose stop is not in the store, so scope cannot be decided; treated as out of scope. */
  stopOnlyScopeUnknown?: number;
  /** (additive) Vehicle positions without a trip descriptor (cannot be tied to a timetable trip). */
  vehiclesWithoutTrip?: number;
}

// Coverage baselines are region configuration (RegionConfig.realtimeCoverageBaseline); re-exported here.
export type { OperatorCoverageBaseline, RealtimeCoverageBaseline as CoverageBaselineFile } from "../config/types.js";
/** "offline": a network feed exists but this process runs offline (TRANSIT_MCP_OFFLINE / offline option). */
export type FeedCapability = "available" | "requires-credentials" | "unverified" | "offline" | "none";

/** What real-time data an operator has, and how well it is measured to join to static data. */
export interface OperatorRealtimeStatus {
  operatorId: string;
  name: string;
  capabilities: Record<"trip-updates" | "alerts" | "vehicle-positions" | "stop-arrivals", FeedCapability>;
  feeds: Array<{
    feedId: string;
    kind: string;
    adapter: string;
    source: string;
    credentials: "not-required" | "present" | "missing";
    /** Env var names the user must set (never values). */
    credentialEnvVars: string[];
    /** (additive) Auth kind "login": the alternative credential sets (any one is enough), env var names only. */
    credentialSets?: string[][];
  }>;
  resolutionStrategy: string | null;
  /** online = live sources; offline = nothing fetched; replay = recorded snapshots served as feeds. */
  mode: "online" | "offline" | "replay";
  baseline: OperatorCoverageBaseline | null;
  noRealtimeReason: string | null;
  /** (additive) One line: the operator's live status on this server, without the measurement detail. */
  headline: string;
  /** Rider-facing summary citing the measured numbers. */
  summary: string;
}

export interface RtSnapshot<T> {
  feedId: string;
  operatorId: string;
  coverage: Coverage;
  note: CoverageNote;
  provenance: RealtimeProvenance | null;
  items: T[];
  resolution: ResolutionStats | null;
  /** (additive) Fetched URL with every query value redacted; null when nothing was fetched. */
  sourceUrl: string | null;
  /** (additive) Corrections the feed's adapter applied (e.g. a known clock offset); absent = none. */
  corrections?: string[];
}
