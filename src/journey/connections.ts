/**
 * Connection builder: turns a store ConnectionBatch into the routable connection set, applying
 * real-time BEFORE the scan (so the router itself never needs to know about real-time).
 *
 * Real-time rules (applied only when an overlay is given and applyRealtime is on):
 *  - canceled trips: all connections removed;
 *  - delays: an overlay entry at stop_sequence s applies to s and propagates downstream until the
 *    next entry. At the entry's own stop, the departure side uses departureDelay (fallback
 *    arrivalDelay) and the arrival side uses arrivalDelay (fallback departureDelay). Downstream of
 *    an entry both sides use the departure delay the vehicle left with (fallback arrivalDelay).
 *    Entries with both delays null carry no information and are ignored. Upstream of the first
 *    usable entry there is no prediction: times stay scheduled and are flagged as such;
 *  - skipped stops: the vehicle passes but riders cannot board/alight. The two connections around
 *    a skipped stop are merged into one (prev → next) so riders already aboard ride through;
 *  - trips absent from the overlay keep scheduled times and are labelled scheduled-only later.
 *
 * Re-sorting: unaffected connections keep their (already sorted) order; only connections of trips
 * with live state are re-sorted (k log k) and merged back in one linear pass.
 */
import type { RealtimeOverlay, TripRealtimeState } from "../core/overlay.js";
import type { ConnectionBatch, StaticStore } from "../store/types.js";

/** Bit flags on RoutingConnections.rtFlags. */
export const RT_DEP_PREDICTED = 1;
export const RT_ARR_PREDICTED = 2;

/** Routable connections (parallel arrays sorted by effective depTime, query-date relative). */
export interface RoutingConnections {
  length: number;
  depStop: Int32Array;
  arrStop: Int32Array;
  /** Effective times (real-time if predicted, else scheduled). */
  depTime: Int32Array;
  arrTime: Int32Array;
  trip: Int32Array;
  depSeq: Int32Array;
  /** stop_sequence of the arrival stop; -1 = not computed (resolve via tripStopTimes). */
  arrSeq: Int32Array;
  schedDep: Int32Array;
  schedArr: Int32Array;
  rtFlags: Uint8Array;
  serviceDateOfTrip: Map<number, string>;
  /** Live state of trips present in the overlay (only when real-time was applied). */
  liveTrips: Map<number, TripRealtimeState>;
}

export interface BuildStats {
  connectionsFetched: number;
  tripsWithLiveState: number;
  tripsCanceled: number;
  tripsShifted: number;
  skippedStopEvents: number;
}

/** First index with depTime >= t (binary search; arrays are sorted). */
export function lowerBound(depTime: Int32Array, length: number, t: number): number {
  let lo = 0;
  let hi = length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((depTime[mid] as number) < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * How a live delay was obtained for one stop/side:
 *  - "exact": the feed published this side's delay for this stop;
 *  - "other-side": the feed published only the OTHER side for this stop (e.g. Renfe's arrival-only
 *    updates used for the departure) — an estimate;
 *  - "carried-forward": no entry for this stop; the delay of an earlier stop is assumed to persist
 *    — an estimate.
 */
export type DelayBasis = "exact" | "other-side" | "carried-forward";

/** Rider-facing reason codes for estimated predictions. */
export const ESTIMATE_REASON: Record<Exclude<DelayBasis, "exact">, string> = {
  "other-side": "other-side-delay-applied",
  "carried-forward": "carried-forward-from-earlier-stop",
};

/** Delay and its basis for a given stop_sequence and side, or null if no entry applies. */
export function delayDetail(state: TripRealtimeState, seq: number, side: "dep" | "arr"): { delay: number; basis: DelayBasis } | null {
  for (let i = state.delays.length - 1; i >= 0; i--) {
    const e = state.delays[i]!;
    if (e.stopSequence > seq) continue;
    if (e.stopSequence === seq) {
      const own = side === "dep" ? e.departureDelay : e.arrivalDelay;
      const other = side === "dep" ? e.arrivalDelay : e.departureDelay;
      if (own !== null) return { delay: own, basis: "exact" };
      if (other !== null) return { delay: other, basis: "other-side" };
      continue;
    }
    const d = e.departureDelay ?? e.arrivalDelay;
    if (d !== null) return { delay: d, basis: "carried-forward" };
  }
  return null;
}

/** Delay for a given stop_sequence and side, or null if no entry applies. */
export function delayAt(state: TripRealtimeState, seq: number, side: "dep" | "arr"): number | null {
  return delayDetail(state, seq, side)?.delay ?? null;
}

interface Tmp {
  depStop: number;
  arrStop: number;
  depTime: number;
  arrTime: number;
  trip: number;
  depSeq: number;
  arrSeq: number;
  schedDep: number;
  schedArr: number;
  rtFlags: number;
}

/**
 * Build routable connections from `batch`, dropping anything departing before `departSeconds`
 * (the batch may include a real-time look-back margin).
 */
export function buildConnections(
  store: StaticStore,
  batch: ConnectionBatch,
  departSeconds: number,
  overlay: RealtimeOverlay | null,
): { conns: RoutingConnections; stats: BuildStats } {
  const stats: BuildStats = {
    connectionsFetched: batch.length,
    tripsWithLiveState: 0,
    tripsCanceled: 0,
    tripsShifted: 0,
    skippedStopEvents: 0,
  };
  const liveTrips = new Map<number, TripRealtimeState>();
  if (overlay) {
    const seen = new Set<number>();
    for (let i = 0; i < batch.length; i++) {
      const t = batch.trip[i] as number;
      if (seen.has(t)) continue;
      seen.add(t);
      const sd = batch.serviceDateOfTrip.get(t);
      if (sd === undefined) continue;
      const st = overlay.get(store.tripIdOf(t), sd);
      if (st) liveTrips.set(t, st);
    }
  }
  stats.tripsWithLiveState = liveTrips.size;

  if (liveTrips.size === 0) {
    // Fast path: zero-copy views over the sorted batch.
    const start = lowerBound(batch.depTime, batch.length, departSeconds);
    const n = batch.length - start;
    const depTime = batch.depTime.subarray(start, batch.length);
    const arrTime = batch.arrTime.subarray(start, batch.length);
    return {
      conns: {
        length: n,
        depStop: batch.depStop.subarray(start, batch.length),
        arrStop: batch.arrStop.subarray(start, batch.length),
        depTime,
        arrTime,
        trip: batch.trip.subarray(start, batch.length),
        depSeq: batch.depSeq.subarray(start, batch.length),
        arrSeq: new Int32Array(n).fill(-1),
        schedDep: depTime,
        schedArr: arrTime,
        rtFlags: new Uint8Array(n),
        serviceDateOfTrip: batch.serviceDateOfTrip,
        liveTrips,
      },
      stats,
    };
  }

  // Split: unaffected indexes (kept in order) and per-trip lists for affected trips.
  const unaffected: number[] = [];
  const byTrip = new Map<number, number[]>();
  for (let i = 0; i < batch.length; i++) {
    const t = batch.trip[i] as number;
    if (liveTrips.has(t)) {
      let list = byTrip.get(t);
      if (!list) byTrip.set(t, (list = []));
      list.push(i);
    } else if ((batch.depTime[i] as number) >= departSeconds) {
      unaffected.push(i);
    }
  }

  const affected: Tmp[] = [];
  for (const [t, idxs] of byTrip) {
    const st = liveTrips.get(t)!;
    if (st.canceled) {
      stats.tripsCanceled++;
      continue;
    }
    idxs.sort((a, b) => (batch.depSeq[a] as number) - (batch.depSeq[b] as number));
    const seqs = store
      .tripStopTimes(store.tripIdOf(t))
      .map((s) => s.stopSequence)
      .sort((a, b) => a - b);
    const nextSeq = (seq: number, fallback: number): number => {
      const k = seqs.indexOf(seq);
      return k >= 0 && k + 1 < seqs.length ? (seqs[k + 1] as number) : fallback;
    };
    const skipped = new Set(st.skippedStopSequences);
    let shifted = false;
    let pending: Tmp | null = null;
    for (let j = 0; j < idxs.length; j++) {
      const i = idxs[j]!;
      const nextIdx = idxs[j + 1];
      const depSeq = batch.depSeq[i] as number;
      const arrSeq = nextSeq(depSeq, nextIdx !== undefined ? (batch.depSeq[nextIdx] as number) : -1);
      const dd = delayAt(st, depSeq, "dep");
      const ad = arrSeq >= 0 ? delayAt(st, arrSeq, "arr") : null;
      if ((dd !== null && dd !== 0) || (ad !== null && ad !== 0)) shifted = true;
      const schedDep = batch.depTime[i] as number;
      const schedArr = batch.arrTime[i] as number;
      const depTime = schedDep + (dd ?? 0);
      let c: Tmp = {
        depStop: batch.depStop[i] as number,
        arrStop: batch.arrStop[i] as number,
        depTime,
        arrTime: Math.max(depTime, schedArr + (ad ?? 0)),
        trip: t,
        depSeq,
        arrSeq,
        schedDep,
        schedArr,
        rtFlags: (dd !== null ? RT_DEP_PREDICTED : 0) | (ad !== null ? RT_ARR_PREDICTED : 0),
      };
      if (pending) {
        if (pending.arrSeq === c.depSeq) {
          // Ride through the skipped stop: board side of `pending`, alight side of `c`.
          c = { ...c, depStop: pending.depStop, depTime: pending.depTime, depSeq: pending.depSeq, schedDep: pending.schedDep, rtFlags: (pending.rtFlags & RT_DEP_PREDICTED) | (c.rtFlags & RT_ARR_PREDICTED) };
          c.arrTime = Math.max(c.arrTime, c.depTime);
        }
        pending = null;
      }
      if (c.arrSeq >= 0 && skipped.has(c.arrSeq)) {
        stats.skippedStopEvents++;
        pending = c; // cannot alight here; may be merged with the next connection
        continue;
      }
      if (skipped.has(c.depSeq)) continue; // cannot board at a skipped stop
      if (c.depTime < departSeconds) continue;
      affected.push(c);
    }
    if (shifted) stats.tripsShifted++;
  }
  affected.sort((a, b) => a.depTime - b.depTime);

  // Linear merge of the two sorted streams.
  const n = unaffected.length + affected.length;
  const out = {
    depStop: new Int32Array(n),
    arrStop: new Int32Array(n),
    depTime: new Int32Array(n),
    arrTime: new Int32Array(n),
    trip: new Int32Array(n),
    depSeq: new Int32Array(n),
    arrSeq: new Int32Array(n),
    schedDep: new Int32Array(n),
    schedArr: new Int32Array(n),
    rtFlags: new Uint8Array(n),
  };
  let u = 0;
  let a = 0;
  for (let k = 0; k < n; k++) {
    const ui = unaffected[u];
    const ac = affected[a];
    if (ac === undefined || (ui !== undefined && (batch.depTime[ui] as number) <= ac.depTime)) {
      const i = ui!;
      u++;
      out.depStop[k] = batch.depStop[i] as number;
      out.arrStop[k] = batch.arrStop[i] as number;
      out.depTime[k] = batch.depTime[i] as number;
      out.arrTime[k] = batch.arrTime[i] as number;
      out.trip[k] = batch.trip[i] as number;
      out.depSeq[k] = batch.depSeq[i] as number;
      out.arrSeq[k] = -1;
      out.schedDep[k] = batch.depTime[i] as number;
      out.schedArr[k] = batch.arrTime[i] as number;
      out.rtFlags[k] = 0;
    } else {
      a++;
      out.depStop[k] = ac.depStop;
      out.arrStop[k] = ac.arrStop;
      out.depTime[k] = ac.depTime;
      out.arrTime[k] = ac.arrTime;
      out.trip[k] = ac.trip;
      out.depSeq[k] = ac.depSeq;
      out.arrSeq[k] = ac.arrSeq;
      out.schedDep[k] = ac.schedDep;
      out.schedArr[k] = ac.schedArr;
      out.rtFlags[k] = ac.rtFlags;
    }
  }
  return {
    conns: { length: n, ...out, serviceDateOfTrip: batch.serviceDateOfTrip, liveTrips },
    stats,
  };
}

/**
 * Per-call memo of ONE connection window (no global cache): a request inside the held window is
 * served as a zero-copy slice of it; anything else is fetched and replaces it. `prefetch` widens the
 * held window up front when the caller knows a later request (e.g. a re-plan) will need more.
 */
export function windowMemo(store: StaticStore): {
  fetch: (date: string, from: number, to: number) => ConnectionBatch;
  prefetch: (date: string, from: number, to: number) => void;
  fetches: () => number;
} {
  let held: { version: string; date: string; from: number; to: number; batch: ConnectionBatch } | null = null;
  let count = 0;
  const load = (date: string, from: number, to: number) => {
    count++;
    held = { version: store.provenance().storeVersion, date, from, to, batch: store.connectionsInWindow(date, from, to) };
    return held;
  };
  const fetch = (date: string, from: number, to: number): ConnectionBatch => {
    const h =
      held && held.date === date && held.from <= from && to <= held.to && held.version === store.provenance().storeVersion ? held : load(date, from, to);
    const b = h.batch;
    const lo = lowerBound(b.depTime, b.length, from);
    const hi = lowerBound(b.depTime, b.length, to + 1);
    if (lo === 0 && hi === b.length) return b;
    const cut = (a: Int32Array) => a.subarray(lo, hi);
    return { ...b, length: hi - lo, depStop: cut(b.depStop), arrStop: cut(b.arrStop), depTime: cut(b.depTime), arrTime: cut(b.arrTime), trip: cut(b.trip), depSeq: cut(b.depSeq) };
  };
  return { fetch, prefetch: (date, from, to) => void load(date, from, to), fetches: () => count };
}
