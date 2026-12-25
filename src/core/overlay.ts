/**
 * RealtimeOverlay — what the journey planner needs from real-time data to recompute a plan.
 * Produced by src/realtime (from resolved TripUpdates), consumed by src/journey.
 * Only RESOLVED trips appear in an overlay; an absent trip means "no live information",
 * which the planner must treat as scheduled (and label as such), never as "on time".
 */
export interface TripRealtimeState {
  /** Static trip id. */
  tripId: string;
  /** Service date YYYYMMDD this state applies to. */
  serviceDate: string;
  canceled: boolean;
  /**
   * Delay (seconds) to apply from a given stop_sequence onward. Sorted by stopSequence ascending.
   * A delay applies to that stop and propagates downstream until the next entry.
   */
  delays: Array<{
    stopSequence: number;
    arrivalDelay: number | null;
    departureDelay: number | null;
    /** The update is too old to carry forward to later stops (src/realtime/carry.ts); it applies at its own stop only. */
    outdated?: true;
  }>;
  /** stop_sequences the vehicle will not serve. */
  skippedStopSequences: number[];
  operatorId: string;
  /** feedId + feed timestamp for provenance. */
  feedId: string;
  feedTimestamp: string | null;
}

export interface RealtimeOverlay {
  /** Real-time state of a trip on a date, or undefined if the trip has no (resolved) live data. */
  get(tripId: string, serviceDate: string): TripRealtimeState | undefined;
  /** Operators whose live data contributed to this overlay, with coverage and reason. */
  operators(): Array<{ operatorId: string; coverage: "live" | "scheduled-only" | "no-data"; reason: string | null }>;
}

export const EMPTY_OVERLAY: RealtimeOverlay = {
  get: () => undefined,
  operators: () => [],
};
