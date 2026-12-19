/**
 * Builds the router's RealtimeOverlay (src/core/overlay.ts) from TripUpdate snapshots.
 * Only RESOLVED trips with a start date from LIVE snapshots contribute. A trip enters the overlay
 * only if it carries actual information (canceled, a skipped stop, or at least one non-null
 * delay); a trip with nothing usable is left out, so the planner reads it as "no live information",
 * never as "on time". Stale / low-resolution / failed snapshots contribute nothing and are reported
 * through operators().
 */
import type { RealtimeOverlay, TripRealtimeState } from "../core/overlay.js";
import type { RealtimeProvenance } from "../core/types.js";
import { outdatedFor } from "./carry.js";
import type { RtSnapshot, RtStopTimeUpdate, RtTripUpdate } from "./types.js";

/**
 * One operator's TripUpdates input to an overlay, with full provenance and freshness. Overlays
 * built here expose them through an extra `inputs()` method (operators() keeps the core shape);
 * read them with overlayInputs().
 */
export interface OverlayInput {
  operatorId: string;
  coverage: "live" | "scheduled-only" | "no-data";
  reason: string | null;
  detail: string;
  feedId: string;
  /** Source label, including the "[REPLAY of recorded snapshot]" suffix in replay mode. */
  source: string | null;
  fetchedAt: string | null;
  feedTimestamp: string | null;
  ageSeconds: number | null;
  fromCache: boolean | null;
  /** (additive) Present only when an earlier complete snapshot is served in place of an incomplete one (holdLastCompleteSnapshot). */
  heldOver?: RealtimeProvenance["heldOver"];
}

/** Full per-operator provenance of an overlay (for overlays not built here: core fields, nulls elsewhere). */
export function overlayInputs(overlay: RealtimeOverlay): OverlayInput[] {
  const own = (overlay as RealtimeOverlay & { inputs?: () => OverlayInput[] }).inputs;
  if (own) return own();
  return overlay.operators().map((o) => ({
    ...o,
    detail: "",
    feedId: "",
    source: null,
    fetchedAt: null,
    feedTimestamp: null,
    ageSeconds: null,
    fromCache: null,
  }));
}

/** (additive) Stop sequences where the live data predicts another platform of the same station. */
interface PlatformChanges {
  platformChangedStopSequences: number[];
}

/** True when the live data for this trip predicts a different platform (same parent station) at `stopSequence`. */
export function platformChangedAt(state: TripRealtimeState, stopSequence: number): boolean {
  return (state as TripRealtimeState & Partial<PlatformChanges>).platformChangedStopSequences?.includes(stopSequence) === true;
}

/** With `carry`, an update too old to carry forward to later stops is marked `outdated` (the rule stop_board applies). */
export function buildOverlayFromSnapshots(
  snapshots: RtSnapshot<RtTripUpdate>[],
  carry?: { now: number; predictedAt: (tripId: string, serviceDate: string, u: RtStopTimeUpdate) => number | null },
): RealtimeOverlay & { inputs: () => OverlayInput[] } {
  const states = new Map<string, TripRealtimeState>();
  const ops: OverlayInput[] = [];
  for (const snap of snapshots) {
    const p = snap.provenance;
    ops.push({
      operatorId: snap.operatorId,
      coverage: snap.coverage,
      reason: snap.note.reason,
      detail: snap.note.detail,
      feedId: snap.feedId,
      source: p?.source ?? null,
      fetchedAt: p?.fetchedAt ?? null,
      feedTimestamp: p?.feedTimestamp ?? null,
      ageSeconds: p?.ageSeconds ?? null,
      fromCache: p?.fromCache ?? null,
      ...(p?.heldOver ? { heldOver: p.heldOver } : {}),
    });
    if (snap.coverage !== "live") continue;
    for (const tu of snap.items) {
      if (tu.tripId === null || tu.startDate === null) continue;
      const canceled = tu.scheduleRelationship === "CANCELED" || tu.scheduleRelationship === "DELETED";
      const delays = new Map<number, TripRealtimeState["delays"][number]>();
      const skipped = new Set<number>();
      const platformChanged = new Set<number>();
      for (const stu of tu.stopTimeUpdates) {
        if (stu.stopSequence === null || stu.stopId === null) continue;
        if (stu.platformChanged) platformChanged.add(stu.stopSequence);
        if (stu.scheduleRelationship === "SKIPPED") {
          skipped.add(stu.stopSequence);
          continue;
        }
        if (stu.arrivalDelay === null && stu.departureDelay === null) continue;
        const outdated = carry ? outdatedFor(carry.now, carry.predictedAt(tu.tripId, tu.startDate, stu), tu.timestamp) > 0 : false;
        delays.set(stu.stopSequence, {
          stopSequence: stu.stopSequence,
          arrivalDelay: stu.arrivalDelay,
          departureDelay: stu.departureDelay,
          ...(outdated ? { outdated: true as const } : {}),
        });
      }
      if (!canceled && delays.size === 0 && skipped.size === 0) continue;
      const key = `${tu.tripId}|${tu.startDate}`;
      if (states.has(key)) continue;
      const state: TripRealtimeState & PlatformChanges = {
        tripId: tu.tripId,
        serviceDate: tu.startDate,
        canceled,
        delays: [...delays.values()].sort((a, b) => a.stopSequence - b.stopSequence),
        skippedStopSequences: [...skipped].sort((a, b) => a - b),
        operatorId: snap.operatorId,
        feedId: snap.feedId,
        feedTimestamp: snap.provenance?.feedTimestamp ?? null,
        platformChangedStopSequences: [...platformChanged].sort((a, b) => a - b),
      };
      states.set(key, state);
    }
  }
  return {
    get: (tripId, serviceDate) => states.get(`${tripId}|${serviceDate}`),
    operators: () => ops.map((o) => ({ operatorId: o.operatorId, coverage: o.coverage, reason: o.reason })),
    inputs: () => ops.map((o) => ({ ...o })),
  };
}
