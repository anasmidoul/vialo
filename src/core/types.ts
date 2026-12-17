/**
 * Core, region-agnostic domain types shared by every module.
 *
 * Honesty invariants encoded here (see README "Honesty contract"):
 *  - every real-time value carries a Coverage status and RealtimeProvenance;
 *  - scheduled values are a distinct type from live predictions, so they cannot be
 *    presented as live by accident;
 *  - missing values are `null` with a reason, never a fabricated number.
 */

/** Coverage/confidence status attached to every real-time answer. */
export type Coverage = "live" | "scheduled-only" | "no-data";

/** Provenance of a real-time payload. Timestamps are ISO-8601 UTC strings. */
export interface RealtimeProvenance {
  /** Operator id from region config, e.g. "renfe-rodalies", "fgc", "tmb". */
  operatorId: string;
  /** Real-time feed id from region config, e.g. "renfe-trip-updates". */
  feedId: string;
  /** Human-readable source, e.g. "Renfe GTFS-RT TripUpdates (gtfsrt.renfe.com)". */
  source: string;
  /** When this server fetched the payload (not when it was served from cache). */
  fetchedAt: string;
  /** The feed's own FeedHeader.timestamp (or API equivalent); null if the source has none. */
  feedTimestamp: string | null;
  /** Seconds between feedTimestamp and the moment the answer was produced; null if unknown. */
  ageSeconds: number | null;
  /** True if the payload came from the in-process TTL cache rather than a fresh fetch. */
  fromCache: boolean;
  /**
   * (additive) Set when the latest snapshot was incomplete and an earlier complete one is served instead
   * (holdLastCompleteSnapshot); fetchedAt, feedTimestamp and ageSeconds above describe the earlier one.
   */
  heldOver?: { latestFetchedAt: string; latestFeedTimestamp: string | null; latestTrips: number; heldTrips: number };
}

/** Provenance of static (scheduled) data. */
export interface StaticProvenance {
  regionId: string;
  /** Static feed ids and their versions (content hash + source date) that answered. */
  feeds: Array<{ feedId: string; version: string; sourceLastModified: string | null }>;
  /** Store build id (combined version). */
  storeVersion: string;
  ingestedAt: string;
}

/** Explicit reason accompanying a `scheduled-only` or `no-data` status. */
export interface CoverageNote {
  coverage: Coverage;
  /** Machine-readable reason, e.g. "missing-credentials", "unmapped-trip", "stale-feed", "operator-has-no-realtime". */
  reason: string | null;
  /** Natural-language explanation suitable for showing to a rider. */
  detail: string;
}

/** Local service-day time: seconds since local midnight of a service date (may exceed 86400). */
export interface ServiceTime {
  /** Service date, YYYYMMDD. */
  serviceDate: string;
  /** Seconds since local midnight of serviceDate; GTFS allows values >= 86400. */
  seconds: number;
}

export type Money = {
  /** Amount in minor units (cents) to avoid float drift. */
  cents: number;
  currency: string;
};

/** Thrown for user-facing, expected failures (bad input, unknown stop...). */
export class UserFacingError extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "UserFacingError";
  }
}
