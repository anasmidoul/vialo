/**
 * Builds the router's RealtimeOverlay (src/core/overlay.ts) from TripUpdate snapshots.
 * Only RESOLVED trips with a start date from LIVE snapshots contribute. A trip enters the overlay
 * only if it carries actual information (canceled, a skipped stop, a trip-level delay or at least one
 * non-null stop delay); a trip with nothing usable is left out, so the planner reads it as "no live
 * information", never as "on time". Stale / low-resolution / failed snapshots contribute nothing and are
 * reported through operators(); so does a trip whose own update is older than its feed's staleAfterSeconds.
 *
 * The overlay is the one per-trip reading of live data that every tool shares (stop_board consults it for
 * twins and doubted delays, plan_journey and check_journey_disruptions route and assess on it), so its rules
 * are the rules: an update beats a bare cancellation, the newest observation of a train wins across twins,
 * a delay train_status finds contradicted (withDelayDoubts) is not used, and when one twin's feed cancels the train
 * while the other's reports it running, neither is used (withDelayDoubts, "cancel-conflict").
 */
import type { RealtimeOverlay, TripRealtimeState } from "../core/overlay.js";
import type { RegionConfig } from "../config/types.js";
import type { StaticStore } from "../store/types.js";
import type { TrainView } from "../trains/types.js";
import type { RtSnapshot, RtTripUpdate } from "./types.js";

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

/**
 * (additive) Only when true: the live feed named this trip with an id from a newer daily timetable file than the
 * store's, and it was matched by train number (RtTripUpdate.matchedBy): the store's times for it come from the
 * previous file and may have changed. Kept through twins (the trip's own state) and doubts.
 */
interface OlderTimetable {
  timetableFromPreviousFile: true;
}

/** True when the trip's timetable times come from the previous daily file (see OlderTimetable). */
export function olderTimetableOf(state: TripRealtimeState | undefined): boolean {
  return (state as (TripRealtimeState & Partial<OlderTimetable>) | undefined)?.timetableFromPreviousFile === true;
}

/** Rider-facing note for a trip matched by train number (journeys; boards and train_status word it per language). */
export const OLDER_TIMETABLE_DETAIL = "Timetable times from the previous daily timetable file (the live feed matched this train by number): they may have changed.";

/** (additive) The trip-level delay (TripUpdate.delay): it holds from the first stop until the first stop entry. */
interface TripLevel {
  tripDelay: number;
}

/** The trip-level delay of a state, or null (read it with this: it is an additive field). */
export function tripDelayOf(state: TripRealtimeState): number | null {
  return (state as TripRealtimeState & Partial<TripLevel>).tripDelay ?? null;
}

/**
 * A trip's own update older than its feed's staleAfterSeconds is not live, even inside a current feed: the
 * prediction's own age decides, not the feed's. One rule for boards, the overlay and train_status.
 */
export function tripUpdateTooOld(tu: Pick<RtTripUpdate, "timestamp">, staleAfterSeconds: number | undefined, now: number | undefined): boolean {
  return tu.timestamp !== null && staleAfterSeconds !== undefined && now !== undefined && now - tu.timestamp > staleAfterSeconds;
}

export interface OverlayBuildOptions {
  /** Epoch seconds, with `staleAfter`: trip updates whose own timestamp is older than their feed's threshold are left out. */
  now?: number;
  staleAfter?: (feedId: string) => number | undefined;
}

/** The per-trip freshness rule (tripUpdateTooOld) with the region's feed thresholds. */
export const freshness = (region: Pick<RegionConfig, "realtimeFeeds">, now: number): OverlayBuildOptions => ({
  now,
  staleAfter: (id) => region.realtimeFeeds.find((f) => f.id === id)?.staleAfterSeconds,
});

export function buildOverlayFromSnapshots(snapshots: RtSnapshot<RtTripUpdate>[], opts: OverlayBuildOptions = {}): RealtimeOverlay & { inputs: () => OverlayInput[] } {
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
    });
    if (snap.coverage !== "live") continue;
    const staleAfter = opts.staleAfter?.(snap.feedId);
    for (const tu of snap.items) {
      if (tu.tripId === null || tu.startDate === null) continue;
      if (tripUpdateTooOld(tu, staleAfter, opts.now)) continue;
      const canceled = tu.scheduleRelationship === "CANCELED" || tu.scheduleRelationship === "DELETED";
      const delays = new Map<number, { stopSequence: number; arrivalDelay: number | null; departureDelay: number | null }>();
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
        delays.set(stu.stopSequence, {
          stopSequence: stu.stopSequence,
          arrivalDelay: stu.arrivalDelay,
          departureDelay: stu.departureDelay,
        });
      }
      // The trip-level delay holds before the first stop entry, as on stop boards and in train_status.
      const tripDelay = canceled ? null : tu.tripDelay;
      if (!canceled && delays.size === 0 && skipped.size === 0 && tripDelay === null) continue;
      const key = `${tu.tripId}|${tu.startDate}`;
      // One trip published both as a bare cancellation and as an update (Renfe AV/LD does): the update wins,
      // whatever the order, as on stop boards and in train_status.
      const prev = states.get(key);
      if (prev && !(prev.canceled && !canceled)) continue;
      const state: TripRealtimeState & PlatformChanges & Partial<TripLevel> & Partial<OlderTimetable> = {
        ...(tripDelay !== null ? { tripDelay } : {}),
        ...(tu.matchedBy === "train-number" ? { timetableFromPreviousFile: true as const } : {}),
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

/** (additive) The twin (same physical train) whose live data this state holds at the stops both serve. */
interface TwinSource {
  derivedFromTripId: string;
}

/**
 * Overlay that reads live data across twins (StaticFeedConfig.trainIdentity: the same physical train in another
 * feed), in both directions, at the stops both serve at the same scheduled time: the delay in force there, and skipped
 * stops. One train, one delay: the newest observation (furthest along the run) wins on the shared stops, whichever
 * feed it came from; Renfe's Cercanías feed, for one, often repeats "on time at stop 2" long after. Beyond the shared
 * stops the trip keeps its own data, and a twin's delay carries on downstream as any delay does (it is the same train).
 * A cancelled twin marks only the shared stops skipped, and only for a trip with no live data of its own.
 */
export function withTrainTwins<O extends RealtimeOverlay>(base: O, store: Pick<StaticStore, "trainTwins" | "tripStopTimes">, region: Pick<RegionConfig, "staticFeeds">): O {
  if (!store.trainTwins || !region.staticFeeds.some((f) => f.trainIdentity)) return base;
  const memo = new Map<string, TripRealtimeState | undefined>();
  const reached = (st: TripRealtimeState): number => {
    const stops = store.tripStopTimes(st.tripId);
    return Math.max(-Infinity, ...st.delays.map((d) => stops.find((x) => x.stopSequence === d.stopSequence)?.arrivalSeconds ?? -Infinity));
  };
  const get = (tripId: string, serviceDate: string): TripRealtimeState | undefined => {
    const key = `${tripId}|${serviceDate}`;
    if (memo.has(key)) return memo.get(key);
    const own = base.get(tripId, serviceDate);
    let found = own;
    // A trip's own cancellation stands. Otherwise the twin observed furthest along the run wins over the trip's own
    // data (a tie goes to a preferred twin, then to the trip's own); twins come preferred first, then by stop events
    // in common, so overlapping twins are chosen deterministically. A twin's cancellation counts only when the trip
    // has no live data of its own and no twin reports it running.
    if (!own?.canceled) {
      const ownAt = own ? reached(own) : -Infinity;
      const running: Array<{ src: TripRealtimeState; at: number }> = [];
      const canceled: TripRealtimeState[] = [];
      for (const w of store.trainTwins!(tripId)) {
        const src = base.get(w.tripId, serviceDate);
        if (!src) continue;
        if (src.canceled) canceled.push(src);
        else {
          const at = reached(src);
          if (!own || at > ownAt || (at === ownAt && w.preferred)) running.push({ src, at });
        }
      }
      // Newest first (stable: preferred, then most stops in common); the first with data on the shared stops wins.
      running.sort((a, b) => b.at - a.at);
      const tries = [...running.map((r) => r.src), ...(own ? [] : canceled)];
      for (const src of tries) {
        const m = mapTwinState(store, src, tripId, own);
        if (m) {
          found = m;
          break;
        }
      }
    }
    memo.set(key, found);
    return found;
  };
  return Object.assign(Object.create(base) as O, { get });
}

function mapTwinState(store: Pick<StaticStore, "tripStopTimes">, src: TripRealtimeState, tripId: string, own: TripRealtimeState | undefined): TripRealtimeState | undefined {
  const srcStops = store.tripStopTimes(src.tripId);
  const shared: Array<[number, number]> = [];
  for (const t of store.tripStopTimes(tripId)) {
    const s = srcStops.find((x) => x.stopId === t.stopId && (x.departureSeconds === t.departureSeconds || x.arrivalSeconds === t.arrivalSeconds));
    if (s) shared.push([s.stopSequence, t.stopSequence]);
  }
  if (shared.length === 0) return undefined;
  const delays: TripRealtimeState["delays"] = [];
  let prev: string | null = null;
  for (const [s, t] of shared) {
    const srcTrip = tripDelayOf(src);
    const eff = [...src.delays].reverse().find((d) => d.stopSequence <= s) ?? (srcTrip !== null ? { arrivalDelay: srcTrip, departureDelay: srcTrip } : undefined);
    if (!eff) continue;
    const sig = `${eff.arrivalDelay}|${eff.departureDelay}`;
    if (sig === prev) continue;
    prev = sig;
    delays.push({ stopSequence: t, arrivalDelay: eff.arrivalDelay, departureDelay: eff.departureDelay });
  }
  const skipped = shared.filter(([s]) => src.canceled || src.skippedStopSequences.includes(s)).map(([, t]) => t);
  if (delays.length === 0 && skipped.length === 0) return undefined;
  if (own) {
    // The newer copy's data on the whole shared stretch, the trip's own before and after it. The trip's own entries
    // inside the stretch are the older opinion (Renfe's Cercanías feed repeats "on time at stop 2" for trains long
    // past it), so they are not kept even before the twin's first entry: the train has passed those stops.
    const lo = shared[0]![1];
    const hi = shared[shared.length - 1]![1];
    const outside = own.delays.filter((d) => d.stopSequence < lo || d.stopSequence > hi);
    const state: TripRealtimeState & TwinSource = {
      ...own,
      delays: [...outside, ...delays].sort((a, b) => a.stopSequence - b.stopSequence),
      skippedStopSequences: [...new Set([...own.skippedStopSequences.filter((s) => s < lo || s > hi), ...skipped])].sort((a, b) => a - b),
      derivedFromTripId: src.tripId,
    };
    return state;
  }
  const state: TripRealtimeState & TwinSource = {
    tripId,
    serviceDate: src.serviceDate,
    canceled: false,
    delays,
    skippedStopSequences: skipped,
    operatorId: src.operatorId,
    feedId: src.feedId,
    feedTimestamp: src.feedTimestamp,
    derivedFromTripId: src.tripId,
  };
  return state;
}

/** Why a trip's live delay is not used: train_status found it contradicted (TrainView.delayConflict). */
export type DelayDoubt = NonNullable<TrainView["delayConflict"]>;

/** (additive) A state whose delays were removed because they are doubted. */
interface Doubted {
  delayDoubt: DelayDoubt;
}

/** The doubt that removed this state's delays, if any (withDelayDoubts). */
export function delayDoubtOf(state: TripRealtimeState | undefined): DelayDoubt | undefined {
  return (state as (TripRealtimeState & Partial<Doubted>) | undefined)?.delayDoubt;
}

/** Rider-facing reason a doubted delay is not used (journeys). */
export function doubtDetail(doubt: DelayDoubt): string {
  const late = Math.round(doubt.feedDelaySeconds / 60);
  if (doubt.reason === "cancel-conflict") {
    return "The live feeds for this train disagree: one reports it cancelled, the other (the same train under another number) running. Whether it runs is unclear; times are scheduled, not known to be on time.";
  }
  return doubt.reason === "position-behind"
    ? `The feed's delay (${late} min) contradicts the train's reported position (${doubt.stopName}): it is not used; times are scheduled, not known to be on time.`
    : `The feed's delay (${late} min) comes with a prediction for ${doubt.stopName} that is long past: it is out of date and not used; times are scheduled, not known to be on time.`;
}

/**
 * Overlay without the delays train_status does not use (a delay contradicted by the train's reported position, or
 * an update predicting a stop the train should have passed long ago), keyed tripId|serviceDate. Cancellations and
 * skipped stops stay, except where the feeds disagree on the cancellation itself ("cancel-conflict"): there the
 * trip is neither cancelled nor live. The state keeps the doubt (delayDoubtOf) so every tool can say why.
 */
export function withDelayDoubts<O extends RealtimeOverlay>(base: O, doubts: ReadonlyMap<string, DelayDoubt>): O {
  if (doubts.size === 0) return base;
  const get = (tripId: string, serviceDate: string): TripRealtimeState | undefined => {
    const st = base.get(tripId, serviceDate);
    const d = st ? doubts.get(`${tripId}|${serviceDate}`) : undefined;
    // Feeds that disagree on a cancellation (train_status "cancel-conflict"): neither the cancellation nor the delay.
    if (st && d?.reason === "cancel-conflict") {
      const { tripDelay: _t, ...rest } = st as TripRealtimeState & Partial<TripLevel>;
      const out: TripRealtimeState & Doubted = { ...rest, canceled: false, delays: [], skippedStopSequences: st.canceled ? [] : st.skippedStopSequences, delayDoubt: d };
      return out;
    }
    const doubt = st && !st.canceled && (st.delays.length || tripDelayOf(st) !== null) ? d : undefined;
    if (!doubt) return st;
    const { tripDelay: _t, ...rest } = st as TripRealtimeState & Partial<TripLevel>;
    const out: TripRealtimeState & Doubted = { ...rest, delays: [], delayDoubt: doubt };
    return out;
  };
  return Object.assign(Object.create(base) as O, { get });
}

/**
 * Reasons meaning "no live source for this operator is in use here" (HORARIO / SCHEDULED); any other non-live reason
 * (stale, failed or unresolvable feed) is SIN DATOS EN TIEMPO REAL (NO LIVE DATA). Shared by stop_board and train_status.
 */
const NO_LIVE_SOURCE: Readonly<Record<string, true>> = {
  "unknown-operator": true,
  "operator-has-no-realtime": true,
  "no-live-source-configured": true,
  "disabled-on-server": true,
  "missing-credentials": true,
  "endpoint-unverified": true,
  "operator-has-no-trip-feed": true,
  "trips-not-resolvable": true,
  "operator-has-no-resolution": true,
  "no-stop-code": true,
  "no-feed-for-stop": true,
  "live-listed-separately": true,
};

export const noLiveSource = (reason: string | null): boolean => reason !== null && Object.hasOwn(NO_LIVE_SOURCE, reason);
