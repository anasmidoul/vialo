/**
 * Itinerary assessment against live data: the detection core of the disruption pillar.
 *
 * Given an already-planned itinerary and a (possibly newer) RealtimeOverlay, report per transit
 * leg what the live data says, and per transfer whether the connection still works once live times
 * are applied. Honesty rules:
 *  - a trip absent from the overlay is "unknown, scheduled-only": never "on time";
 *  - a transfer verdict of endangered/missed is only produced when at least one side of the
 *    transfer has a live prediction; with live data on neither side the verdict is "unknown";
 *  - the base is always the leg's SCHEDULED times, so assessing an itinerary that was planned with
 *    real-time does not double-count delays.
 */
import type { PlannerConfig } from "../config/types.js";
import type { RealtimeOverlay, TripRealtimeState } from "../core/overlay.js";
import { delayDoubtOf, doubtDetail, olderTimetableOf, overlayInputs } from "../realtime/overlay.js";
import type { StaticStore } from "../store/types.js";
import { delayDetail, ESTIMATE_REASON } from "./connections.js";
import { noTripFeedReason, platformChangeDetail, type TripFeedRegion } from "./csa.js";
import type { Itinerary, TransitLeg } from "./types.js";

/** |delay| below this is reported as on time. */
export const ON_TIME_TOLERANCE_SECONDS = 60;

export type LegLiveStatus =
  | "on-time"
  | "delayed"
  | "early"
  | "canceled"
  | "board-stop-skipped"
  | "alight-stop-skipped"
  /** Trip has no live information (absent from the overlay, or the feed has no prediction for these stops). */
  | "scheduled-only"
  /** The operator's live feed produced nothing usable (failed / stale / unavailable). */
  | "no-data";

export interface LegAssessment {
  legIndex: number;
  tripId: string;
  operatorId: string | null;
  status: LegLiveStatus;
  /** Live delay at boarding (departure side) / alighting (arrival side); null = no prediction. */
  departureDelaySeconds: number | null;
  arrivalDelaySeconds: number | null;
  /** Service-day seconds (relative to the leg's serviceDate): live when predicted, else null. */
  predictedDepartureSeconds: number | null;
  predictedArrivalSeconds: number | null;
  reason: string | null;
  detail: string;
  feedId: string | null;
  feedTimestamp: string | null;
  /** Non-null when that live time is an ESTIMATE (see LegRealtime.departureEstimate). */
  departureEstimate: string | null;
  arrivalEstimate: string | null;
  /** (additive) Only when true: the leg's timetable times come from the previous daily file (TransitLeg.timetableFromPreviousFile). */
  timetableFromPreviousFile?: true;
}

export type TransferVerdictLive = "ok" | "connection-endangered" | "connection-missed" | "leg-unusable" | "unknown";

export interface TransferAssessment {
  /** Indexes (into itinerary.legs) of the arriving and departing transit legs. */
  fromLegIndex: number;
  toLegIndex: number;
  /** Which sides of the transfer have live predictions. */
  basis: "live-both" | "live-arrival-only" | "live-departure-only" | "scheduled";
  walkSeconds: number;
  /** Gap between arrival and next departure, using live times where predicted (s). */
  gapSeconds: number;
  /** gap − walk: < 0 means the connection cannot be made. */
  slackSeconds: number;
  /** Required gap: max(walk, minTransferSeconds). */
  requiredSeconds: number;
  verdict: TransferVerdictLive;
  /** True when a live time used for this verdict is an estimate, not an exact prediction. */
  basedOnEstimates: boolean;
  detail: string;
}

export interface ItineraryAssessment {
  /** "disrupted": a leg is canceled/skipped or a connection is missed; "at-risk": a connection is
   *  endangered; "ok": every transit leg is live and every transfer holds; "partially-unknown":
   *  nothing wrong detected, but some legs have no live data. Never a blended score. */
  overall: "ok" | "at-risk" | "disrupted" | "partially-unknown";
  legs: LegAssessment[];
  transfers: TransferAssessment[];
  liveLegs: number;
  transitLegs: number;
  summary: string[];
}

const mins = (s: number) => `${Math.round(Math.abs(s) / 60)} min`;

function stopLabel(store: StaticStore, stopId: string): string {
  const s = store.getStop(stopId);
  return s ? `${s.name} (${stopId})` : stopId;
}

function assessLeg(
  leg: TransitLeg,
  legIndex: number,
  overlay: RealtimeOverlay,
  store: StaticStore,
  coverage: Map<string, { coverage: string; reason: string | null; detail: string }>,
  noTripFeed: (operatorId: string | null) => string | null,
): LegAssessment {
  const base = {
    legIndex,
    tripId: leg.tripId,
    operatorId: leg.operatorId,
    departureDelaySeconds: null,
    arrivalDelaySeconds: null,
    predictedDepartureSeconds: null,
    predictedArrivalSeconds: null,
    feedId: null,
    feedTimestamp: null,
    departureEstimate: null,
    arrivalEstimate: null,
  };
  const st: TripRealtimeState | undefined = overlay.get(leg.tripId, leg.serviceDate);
  if (!st) {
    const op = leg.operatorId ? coverage.get(leg.operatorId) : undefined;
    const noFeed = noTripFeed(leg.operatorId);
    if (!op && noFeed !== null) {
      return { ...base, status: "scheduled-only", reason: "operator-has-no-trip-feed", detail: noFeed };
    }
    if (op && op.coverage === "no-data") {
      return { ...base, status: "no-data", reason: op.reason ?? "operator-feed-no-data", detail: `No live data from ${leg.operatorId}${op.reason ? ` (${op.reason})` : ""}${op.detail ? `: ${op.detail}` : ""}; times are scheduled.` };
    }
    if (op && op.coverage !== "live") {
      // The operator's feed itself was not usable (clock skew, stale, expired timetable…): say why.
      return {
        ...base,
        status: "scheduled-only",
        reason: op.reason ?? "operator-scheduled-only",
        detail: `Live data from ${leg.operatorId} is not usable${op.reason ? ` (${op.reason})` : ""}${op.detail ? `: ${op.detail}` : ""}; times are scheduled only.`,
      };
    }
    return {
      ...base,
      status: "scheduled-only",
      reason: "trip-absent-from-overlay",
      detail: "No live information for this trip: scheduled times only, not a confirmation that it is on time.",
    };
  }
  const prov = { feedId: st.feedId, feedTimestamp: st.feedTimestamp, ...(olderTimetableOf(st) ? { timetableFromPreviousFile: true as const } : {}) };
  if (st.canceled) {
    return { ...base, ...prov, status: "canceled", reason: "trip-canceled", detail: `Trip ${leg.tripId} is reported canceled.` };
  }
  const skipped = new Set(st.skippedStopSequences);
  if (skipped.has(leg.fromStopSequence)) {
    return { ...base, ...prov, status: "board-stop-skipped", reason: "stop-skipped", detail: `The vehicle will not stop at ${stopLabel(store, leg.fromStopId)}: boarding there is impossible.` };
  }
  if (skipped.has(leg.toStopSequence)) {
    return { ...base, ...prov, status: "alight-stop-skipped", reason: "stop-skipped", detail: `The vehicle will not stop at ${stopLabel(store, leg.toStopId)}: alighting there is impossible.` };
  }
  const rows = store.tripStopTimes(leg.tripId);
  const dDet = delayDetail(st, leg.fromStopSequence, "dep", rows);
  const aDet = delayDetail(st, leg.toStopSequence, "arr", rows);
  const dd = dDet?.delay ?? null;
  const ad = aDet?.delay ?? null;
  const departureEstimate = dDet && dDet.basis !== "exact" ? ESTIMATE_REASON[dDet.basis] : null;
  const arrivalEstimate = aDet && aDet.basis !== "exact" ? ESTIMATE_REASON[aDet.basis] : null;
  const refEstimate = ad !== null ? arrivalEstimate : departureEstimate;
  const est = refEstimate
    ? ` (estimate, not an exact prediction: ${refEstimate === ESTIMATE_REASON["carried-forward"] ? "the delay reported at an earlier stop is assumed to persist" : refEstimate === ESTIMATE_REASON["trip-level"] ? "the feed's trip-level delay is applied to the timetable" : "the feed gave only the other (arrival/departure) delay for this stop"})`
    : "";
  const live = {
    ...base,
    ...prov,
    departureEstimate,
    arrivalEstimate,
    departureDelaySeconds: dd,
    arrivalDelaySeconds: ad,
    predictedDepartureSeconds: dd === null ? null : leg.scheduledDepartureSeconds + dd,
    predictedArrivalSeconds: ad === null ? null : Math.max(leg.scheduledArrivalSeconds + ad, leg.scheduledDepartureSeconds + (dd ?? 0)),
  };
  const ref = ad ?? dd;
  if (ref === null) {
    const doubt = delayDoubtOf(st);
    if (doubt) return { ...live, status: "scheduled-only", reason: "live-delay-contradicted", detail: doubtDetail(doubt) };
    return { ...live, status: "scheduled-only", reason: "no-prediction-for-leg-stops", detail: "The trip is in the live feed, but with no prediction for this leg's stops; times are scheduled." };
  }
  const reason = refEstimate ? "live-estimate" : null;
  const platform = platformChangeDetail(st, leg.fromStopSequence, leg.toStopSequence);
  if (ref >= ON_TIME_TOLERANCE_SECONDS) return { ...live, status: "delayed", reason, detail: `Running ${mins(ref)} late${est}.${platform}` };
  if (ref <= -ON_TIME_TOLERANCE_SECONDS) return { ...live, status: "early", reason, detail: `Running ${mins(ref)} early${est}.${platform}` };
  return { ...live, status: "on-time", reason, detail: `Live: on time${est}.${platform}` };
}

export function assessItinerary(
  itinerary: Itinerary,
  overlay: RealtimeOverlay,
  store: StaticStore,
  planner: Pick<PlannerConfig, "minTransferSeconds">,
  region?: TripFeedRegion,
): ItineraryAssessment {
  const coverage = new Map(overlayInputs(overlay).map((o) => [o.operatorId, { coverage: o.coverage, reason: o.reason, detail: o.detail }]));
  const noTripFeed = (opId: string | null) => (region ? noTripFeedReason(region, opId) : null);
  const legs: LegAssessment[] = [];
  const transitIdx: number[] = [];
  itinerary.legs.forEach((l, i) => {
    if (l.mode !== "transit") return;
    legs.push(assessLeg(l, i, overlay, store, coverage, noTripFeed));
    transitIdx.push(i);
  });

  const transfers: TransferAssessment[] = [];
  for (let k = 0; k + 1 < transitIdx.length; k++) {
    const ai = transitIdx[k]!;
    const bi = transitIdx[k + 1]!;
    const a = itinerary.legs[ai] as TransitLeg;
    const b = itinerary.legs[bi] as TransitLeg;
    const la = legs[k]!;
    const lb = legs[k + 1]!;
    let walk = 0;
    for (let i = ai + 1; i < bi; i++) {
      const w = itinerary.legs[i]!;
      if (w.mode === "walk") walk += w.durationSeconds;
    }
    // Compare on the epoch axis (legs may have different service dates).
    const schedArrEpoch = a.arrivalEpoch - ((a.realtimeArrivalSeconds ?? a.scheduledArrivalSeconds) - a.scheduledArrivalSeconds);
    const schedDepEpoch = b.departureEpoch - ((b.realtimeDepartureSeconds ?? b.scheduledDepartureSeconds) - b.scheduledDepartureSeconds);
    const arrLive = la.predictedArrivalSeconds !== null;
    const depLive = lb.predictedDepartureSeconds !== null;
    const arr = schedArrEpoch + (arrLive ? la.predictedArrivalSeconds! - a.scheduledArrivalSeconds : 0);
    const dep = schedDepEpoch + (depLive ? lb.predictedDepartureSeconds! - b.scheduledDepartureSeconds : 0);
    const gap = dep - arr;
    const slack = gap - walk;
    const required = Math.max(walk, planner.minTransferSeconds);
    const basis: TransferAssessment["basis"] = arrLive && depLive ? "live-both" : arrLive ? "live-arrival-only" : depLive ? "live-departure-only" : "scheduled";
    let verdict: TransferVerdictLive;
    let detail: string;
    const unusable = [la, lb].find((l) => l.status === "canceled" || l.status === "board-stop-skipped" || l.status === "alight-stop-skipped");
    if (unusable) {
      verdict = "leg-unusable";
      detail = `Transfer depends on leg ${unusable.legIndex}, which is ${unusable.status}.`;
    } else if (basis === "scheduled") {
      verdict = "unknown";
      detail = `No live data on either side; scheduled gap ${mins(gap)} (need ${mins(required)}). Not assessed.`;
    } else if (slack < 0) {
      verdict = "connection-missed";
      detail = `With live times the gap is ${gap} s but the change needs ${walk} s of walking: connection missed.`;
    } else if (gap < required) {
      verdict = "connection-endangered";
      detail = `With live times the gap is ${gap} s, below the ${required} s needed to change: connection endangered.`;
    } else {
      verdict = "ok";
      detail = `With live times the gap is ${mins(gap)} (need ${mins(required)}).`;
    }
    const basedOnEstimates = (arrLive && la.arrivalEstimate !== null) || (depLive && lb.departureEstimate !== null);
    if (basedOnEstimates && verdict !== "leg-unusable" && verdict !== "unknown") {
      detail += " This relies on ESTIMATED live times (a delay reported at another stop or side is assumed), not exact predictions.";
    }
    if (basis === "live-arrival-only" || basis === "live-departure-only") {
      detail += ` Based on ${basis === "live-arrival-only" ? "a live arrival and a scheduled departure" : "a scheduled arrival and a live departure"}.`;
    }
    transfers.push({ fromLegIndex: ai, toLegIndex: bi, basis, walkSeconds: walk, gapSeconds: gap, slackSeconds: slack, requiredSeconds: required, verdict, basedOnEstimates, detail });
  }

  const liveLegs = legs.filter((l) => ["on-time", "delayed", "early", "canceled", "board-stop-skipped", "alight-stop-skipped"].includes(l.status)).length;
  const disrupted = legs.some((l) => ["canceled", "board-stop-skipped", "alight-stop-skipped"].includes(l.status)) || transfers.some((t) => t.verdict === "connection-missed");
  const atRisk = transfers.some((t) => t.verdict === "connection-endangered");
  const overall: ItineraryAssessment["overall"] = disrupted ? "disrupted" : atRisk ? "at-risk" : liveLegs === legs.length && legs.length > 0 ? "ok" : "partially-unknown";
  const summary = [
    ...legs.map((l) => `Leg ${l.legIndex} (${l.tripId}): ${l.status} — ${l.detail}`),
    ...transfers.map((t) => `Transfer leg ${t.fromLegIndex} → ${t.toLegIndex}: ${t.verdict} — ${t.detail}`),
  ];
  return { overall, legs, transfers, liveLegs, transitLegs: legs.length, summary };
}
