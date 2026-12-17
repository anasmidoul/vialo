import type { RealtimeFeedConfig } from "../../config/types.js";
import type { DecodedFeed } from "../gtfs-rt-decode.js";
import type { FetchLike } from "../http.js";

export interface AdapterContext {
  fetch: FetchLike;
  env: Record<string, string | undefined>;
  /** Epoch ms. */
  now: () => number;
  timeoutMs: number;
  maxBytes: number;
}

export interface AdapterRequest {
  /** Stop key for stop-arrival sources (e.g. TMB stop code). */
  stopCode?: string;
}

/** Stop-level arrival as parsed from a non-GTFS-RT source, before resolution. */
export interface RawStopArrival {
  routeShortName: string | null;
  destination: string | null;
  secondsToArrival: number | null;
  /** Epoch seconds if the source publishes an absolute time. */
  absoluteArrival: number | null;
  /**
   * Set when the source attributes the entry to ANOTHER operator's namespace than the feed's
   * operator (e.g. a shared stop listing other operators' buses). Such entries are counted and
   * dropped, never shown as the feed operator's predictions.
   */
  foreignNamespace?: string | null;
  /** Direction as published by the source (e.g. 1/2), when it has one. */
  directionId?: number | null;
}

/** One informed entity of a structured (non-GTFS-RT) alert, before resolution. */
export interface RawAlertSelector {
  /** Key into RealtimeFeedConfig.entityScopes (which static namespace the codes belong to). */
  scope: string;
  /** Line as the public knows it (joins on route short_name). */
  routeShortName: string | null;
  /** Stop / station code (joins on stop_code). */
  stopCode: string | null;
  /** Published stop name; used only to confirm a stop when the code does not join. */
  stopName: string | null;
}

/** A structured alert, in the normalized alert model's terms, before resolution. */
export interface RawStructuredAlert {
  entityId: string;
  /** GTFS-RT cause/effect names where the mapping is documented; the source's own codes are kept in `sourceCodes`. */
  cause: string;
  effect: string;
  sourceCodes: Record<string, string>;
  header: Record<string, string>;
  description: Record<string, string>;
  url: Record<string, string>;
  activePeriods: Array<{ start: number | null; end: number | null }>;
  selectors: RawAlertSelector[];
}

export type AdapterOutcome =
  | {
      ok: true;
      kind: "gtfs-rt";
      feed: DecodedFeed;
      fetchedAtMs: number;
      /** Redacted: never carries secrets. */
      sourceUrl: string;
      /** Corrections an operator-specific adapter applied to the decoded feed (empty/absent = none). */
      corrections?: string[];
      /** The HTTP Last-Modified of the file (epoch ms), when the server sent one. */
      lastModifiedMs?: number;
    }
  | {
      ok: true;
      kind: "stop-arrivals";
      arrivals: RawStopArrival[];
      /** Source's own timestamp (epoch s) or null when it has none. */
      feedTimestamp: number | null;
      fetchedAtMs: number;
      sourceUrl: string;
      /** Which documented response shape was recognized. */
      shape: string;
      /** Extra label for provenance, e.g. "response shape unverified against live API". */
      sourceQualifier: string | null;
      /** True when this response shape has been verified against a real keyed response. */
      verifiedLive?: boolean;
    }
  | {
      ok: true;
      kind: "structured-alerts";
      alerts: RawStructuredAlert[];
      /** Source's own data timestamp (epoch s) or null when it publishes none. */
      feedTimestamp: number | null;
      fetchedAtMs: number;
      sourceUrl: string;
      shape: string;
      sourceQualifier: string | null;
    }
  | {
      ok: false;
      /** Coverage reason: fetch-failed, missing-credentials, endpoint-unverified, unrecognized-response, decode-failed... */
      reason: string;
      detail: string;
      sourceUrl: string | null;
    };

export interface RealtimeAdapter {
  name: string;
  /** True if the source's response shape / endpoint has not been verified against the live API. */
  unverified: boolean;
  fetch(feed: RealtimeFeedConfig, ctx: AdapterContext, req: AdapterRequest): Promise<AdapterOutcome>;
}
