/**
 * Numbered-train views (train_status). Region-neutral: operators, products and
 * wording of position sources come from RegionConfig.trains.
 *
 * Labels follow the rest of Vialo:
 *  - LIVE: a value the operator's feed published for this train now (its delay, its reported position).
 *  - LIVE ESTIMATE: derived from live data (scheduled time + the train's live delay; a position
 *    interpolated between stations from that delay).
 *  - SCHEDULED: timetable only (no live source for the operator is in use here: none, disabled, no credentials).
 *  - NO LIVE DATA: the live feed says nothing usable about this train (it works but omits it, or it is stale,
 *    failing or unresolvable now): timetable times, not known to be on time. The same split as stop_board.
 */
import type { CoverageNote, RealtimeProvenance } from "../core/types.js";

export type TrainLabel = "LIVE" | "LIVE ESTIMATE" | "SCHEDULED" | "NO LIVE DATA";

export type TrainRunState =
  /** Scheduled first departure still ahead. */
  | "not-started"
  /** Between scheduled (+delay) first departure and last arrival. */
  | "running"
  /** Past the scheduled (+delay) final arrival, within the grace period. */
  | "arrived"
  /** Past the final arrival by more than the grace period: any live entry left is a leftover. */
  | "finished"
  | "cancelled";

export type PositionClass =
  /** Reported by the operator's vehicle feed, fresh, for a running train. */
  | "reported"
  /** Interpolated between stations from the timetable and the live delay (no vehicle report). */
  | "estimated"
  /** A vehicle report that is old, or for a train that has already arrived. Not a current position. */
  | "stale";

export interface TrainStopView {
  stopId: string;
  name: string;
  lat: number | null;
  lon: number | null;
  /** ISO times (region-local offset) of the timetable. */
  scheduledArrival: string | null;
  scheduledDeparture: string | null;
  /** Scheduled + live delay; null without a live delay. Always a LIVE ESTIMATE, never a published prediction. */
  estimatedArrival: string | null;
  estimatedDeparture: string | null;
  passed: boolean;
  /** The operator's feed says the train will not call here (stop-level cancellation, GTFS-RT SKIPPED). */
  skipped?: true;
  /**
   * (additive) Timetable restrictions, only where they apply (never at the first stop for alighting or the last for
   * boarding): "none" = no boarding / no alighting here (GTFS pickup_type / drop_off_type 1), "phone-agency" / "tell-driver"
   * = on request (2 / 3).
   */
  boarding?: StopService;
  alighting?: StopService;
}

export type StopService = "none" | "phone-agency" | "tell-driver";

export interface TrainPosition {
  lat: number;
  lon: number;
  class: PositionClass;
  label: TrainLabel;
  /** "Reported position by <operator>" or a LIVE ESTIMATE description. Never "GPS". */
  source: string;
  /** When the operator reported it (feed header when vehicles carry no own time), ISO; null for estimates. */
  reportedAt: string | null;
  ageSeconds: number | null;
  /** The next stop the operator's vehicle report names (informal; may disagree with the timetable). */
  reportedNextStopId: string | null;
  /** Further reports for the same train (portions of a coupled train, segment variants). */
  otherReports: Array<{ lat: number; lon: number; reportedNextStopId: string | null }>;
}

export interface TrainView {
  /** Stable key: operator, train number, service date. */
  key: string;
  operatorId: string;
  operatorName: string;
  trainNumber: string;
  serviceDate: string;
  product: string;
  category: "high-speed" | "long-distance" | "regional" | "commuter";
  /** Line name for commuter trains (route short name), else null. */
  line: string | null;
  /** The timetable's own label for the route (GTFS route_short_name). */
  gtfsLabel: string | null;
  origin: { stopId: string; name: string; scheduledDeparture: string };
  destination: { stopId: string; name: string; scheduledArrival: string };
  /** Timetable trips of this train on this day (segment variants); `main` is the longest. */
  variants: Array<{ tripId: string; from: string; to: string; main: boolean }>;
  state: TrainRunState;
  /** Delay in seconds (positive = late) from the operator's live feed; null when there is none. */
  delaySeconds: number | null;
  delayLabel: TrainLabel;
  /** Next station not yet reached, with its arrival estimate. */
  nextStop: { stopId: string; name: string; scheduledArrival: string; estimatedArrival: string | null; label: TrainLabel; source: "timetable" | "vehicle-report" } | null;
  position: TrainPosition | null;
  /**
   * The same physical train under another number in another timetable that day (e.g. a regional that runs as a
   * Cercanías line on part of its route), with the part it covers. Lists of trains show such a train once.
   */
  alsoRunsAs?: Array<{
    operatorId: string;
    trainNumber: string;
    product: string;
    line: string | null;
    from: string;
    to: string;
    /** What that number's live feed says now: cancelled, and its delay (null = no live delay). Feeds can disagree. */
    cancelled: boolean;
    delaySeconds: number | null;
  }>;
  /**
   * The feed's delay is in doubt, so it is not used (delaySeconds null, NO LIVE DATA):
   *  - "position-behind": a fresh vehicle report names a stop the train should have left (timetable + that delay)
   *    more than 15 min ago; if the report is right, the train is at least `atLeastSeconds` late;
   *  - "outdated-update": the update that gave the delay still predicts a stop the train should have reached
   *    (timetable + that delay) `dueSecondsAgo` ago, more than 15 min: the feed has not followed the train;
   *  - "cancel-conflict": one live feed reports the train cancelled (a bare, trip-level cancellation) and the
   *    feed of its twin (same physical train, other number) reports it running with a delay: neither is picked
   *    (71874 on 2026-12-16); `feedDelaySeconds` is the running feed's, `ownFeedCancelled` says which one cancels.
   */
  delayConflict?: {
    reason: "position-behind" | "outdated-update" | "cancel-conflict";
    feedDelaySeconds: number;
    stopId: string;
    stopName: string;
    atLeastSeconds: number | null;
    dueSecondsAgo?: number;
    ownFeedCancelled?: boolean;
  };
  /**
   * (additive) Only when true: the live feed matched this train by number to a trip of the previous daily timetable
   * file (Renfe AV/LD renames trip ids daily; the store is one file behind): its timetable times may have changed.
   */
  timetableFromPreviousFile?: true;
  /** Every stop (single-train answers only). */
  stops?: TrainStopView[];
  /** English notes (the summary words them in the rider's language from noteCodes). */
  notes: string[];
  noteCodes: Array<{ code: TrainNoteCode; n?: number }>;
}

export type TrainNoteCode = "position-old" | "position-after-arrival" | "position-before-departure" | "several-positions" | "variants" | "leftover" | "estimates" | "twin-live" | "skipped-stops" | "delay-conflict" | "delay-outdated" | "position-behind" | "position-cancelled" | "cancel-conflict" | "older-timetable";

export interface TrainFeedStatus {
  operatorId: string;
  tripUpdates: CoverageNote;
  vehiclePositions: CoverageNote;
  provenance: RealtimeProvenance[];
  corrections: string[];
  /** Live entries that matched no timetable train (e.g. special trains added on the day). */
  unmatchedTripUpdates: number;
  unmatchedVehiclePositions: number;
  /** Live entries for trains already past their final arrival (+grace): leftovers, not shown as running. */
  leftoverEntries: number;
}

export interface TrainSnapshot {
  generatedAt: string;
  regionId: string;
  trains: TrainView[];
  feeds: TrainFeedStatus[];
  counts: { running: number; reported: number; estimated: number; stale: number; delayed: number; cancelled: number };
  disclaimer: string;
}
