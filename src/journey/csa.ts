/**
 * In-process Connection Scan Algorithm (CSA) journey planner (M2 "Candidate C").
 *
 * Algorithm
 *  - Connections for [departSeconds, departSeconds + searchWindowSeconds] are fetched once from the
 *    store (already sorted by departure), real-time is applied by the connection builder, and the
 *    scan walks them once per round: O(rounds × connections) time, early-terminated as soon as a
 *    connection departs after the best known arrival at the destination.
 *  - Rounds (k-trip CSA, RAPTOR-style labels): round k only boards trips from stops reached with
 *    ≤ k−1 trips, so round k yields the earliest arrival using ≤ k trips. Rounds stop at
 *    maxTransfers + 1 trips or when a round improves nothing.
 *  - Trip-boarding flags: once a trip is boarded in a round, all its later connections are usable
 *    without a change penalty (staying on the same vehicle).
 *  - Pickup / drop-off (GTFS pickup_type, drop_off_type 1): a trip is never boarded where it does not
 *    pick up, and a ride never ends where it does not set down (riders stay aboard through such stops).
 *    On-request stops (2 phone the agency, 3 tell the driver) are used, and the leg says so (onRequest). Changing vehicles requires
 *    minTransferSeconds; a footpath after a ride costs max(walk, minTransferSeconds).
 *  - Footpaths (store.footpathsFrom) are relaxed one hop after every ride arrival and from sources.
 *  - Multiple sources/targets with access/egress walks: coordinates map to stops within
 *    accessRadiusM (store.nearbyStops); a parent station expands to its child platforms.
 *
 * Alternatives
 *  1. Pareto set over (arrival, number of trips) from the rounds of one scan.
 *  2. Re-run (same connection arrays, binary-searched start) with the departure moved to just after
 *     the earliest-arriving itinerary's departure, to find later departures.
 *  Results are deduplicated by (trip, board seq, alight seq) signature, filtered for dominance on
 *  (later departure, earlier arrival, fewer transfers), sorted by arrival, then cut to
 *  maxAlternatives.
 */
import type { OperatorConfig, PlannerConfig, RealtimeFeedConfig, StaticFeedConfig } from "../config/types.js";
import type { RealtimeOverlay, TripRealtimeState } from "../core/overlay.js";
import { serviceTimeToEpoch, walkMinutes } from "../core/time.js";
import { delayDoubtOf, doubtDetail, olderTimetableOf, overlayInputs, platformChangedAt } from "../realtime/overlay.js";
import { operatorOf } from "../regions/operator-of.js";
import { UserFacingError } from "../core/types.js";
import { CONN_NO_DROP_OFF, CONN_NO_PICKUP, planningBits, type ConnectionBatch, type ConnectionLayer, type ConnectionWindowOptions, type Footpath, type StaticStore, type StopTimeRow } from "../store/types.js";
import { buildConnections, delayDetail, ESTIMATE_REASON, lowerBound, RT_ARR_PREDICTED, RT_DEP_PREDICTED, type RoutingConnections } from "./connections.js";
import type {
  Itinerary,
  JourneyPlanner,
  Leg,
  LegRealtime,
  OnRequest,
  Place,
  PlanNote,
  PlanRequest,
  PlanResult,
  TransitLeg,
  WalkEnd,
  WalkLeg,
} from "./types.js";

const INF = 0x7fffffff;
/**
 * When real-time is applied, connections are fetched from this far before departSeconds so trips
 * scheduled earlier but running late into the window are seen. Delays larger than this on trips
 * scheduled before the window are not seen (documented limitation).
 */
export const REALTIME_LOOKBACK_SECONDS = 3600;
const DEFAULT_ALTERNATIVES = 3;

/** Source of connections departing in [from, to] on `date` (defaults to store.connectionsInWindow). */
export type FetchConnections = (date: string, fromSeconds: number, toSeconds: number, opts?: ConnectionWindowOptions) => ConnectionBatch;

/** Long-distance search (PlannerConfig.areas): the origin area is read until this long after the departure window. */
export const ORIGIN_AREA_SLACK_SECONDS = 2 * 3600;

/** Longest arrival horizon: under 24 h so one trip index never appears for two service days. */
export const MAX_ARRIVAL_HORIZON_SECONDS = 20 * 3600;

/** Region parts needed to tell whether an operator publishes trip-level real-time at all. */
export interface TripFeedRegion {
  operators: Array<Pick<OperatorConfig, "id" | "noRealtimeReason"> & { realtimeFeedIds?: string[] }>;
  realtimeFeeds?: Array<Pick<RealtimeFeedConfig, "id" | "kind" | "operatorId" | "entityScopes" | "scopeLabel">>;
}

/** Same wording as the stop board's unconfigured-operator status (src/stops/board.ts). */
export const UNCONFIGURED_OPERATOR_REASON =
  "No live data source for this operator (its agency is not configured for real-time data); times are scheduled only.";

/**
 * Non-null (a rider-facing reason) when the region config says this operator has NO trip-updates
 * feed, so its legs can only ever be scheduled. An operator the region does not configure at all
 * (null or unknown id) has no feed either. Null when it has one, or when the region declares no
 * real-time feeds (unknown).
 */
export function noTripFeedReason(region: TripFeedRegion, operatorId: string | null): string | null {
  if (!region.realtimeFeeds) return null;
  const op = operatorId === null ? undefined : region.operators.find((o) => o.id === operatorId);
  if (!op) return UNCONFIGURED_OPERATOR_REASON;
  const has = region.realtimeFeeds.some((f) => f.kind === "trip-updates" && (f.operatorId === op.id || (op.realtimeFeedIds ?? []).includes(f.id)));
  return has ? null : (op.noRealtimeReason ?? `${operatorId} publishes no trip-level real-time feed; its times are scheduled only.`);
}

/** Boarding / alighting ends of a leg where the live data predicts another platform of the same station. */
export function platformChanges(state: TripRealtimeState, fromSeq: number, toSeq: number): Array<"boarding" | "alighting"> {
  return [...(platformChangedAt(state, fromSeq) ? ["boarding" as const] : []), ...(platformChangedAt(state, toSeq) ? ["alighting" as const] : [])];
}

/** " Platform changed at the boarding stop …" sentence, or "" when none. */
export function platformChangeDetail(state: TripRealtimeState, fromSeq: number, toSeq: number): string {
  const c = platformChanges(state, fromSeq, toSeq);
  return c.length
    ? ` Platform changed at the ${c.map((e) => `${e} stop`).join(" and the ")}: the live data predicts another platform of the same station — check the station displays.`
    : "";
}

export interface CsaRegion extends TripFeedRegion {
  timezone: string;
  planner: PlannerConfig;
  operators: Array<Pick<OperatorConfig, "id" | "staticIdPrefixes" | "agencyIds" | "noRealtimeReason"> & { realtimeFeedIds?: string[] }>;
  /** Only scheduleKind is read (nominal times of frequency-run feeds); absent = every feed exact. */
  staticFeeds?: Array<Pick<StaticFeedConfig, "id" | "scheduleKind">>;
  fareUnavailableByOperator?: Record<string, { code: string; reason: string }>;
}

/** Endpoint stop with its walk time (access for sources, egress for targets). */
interface Endpoint {
  stop: number;
  walkSeconds: number;
}

/** Labels for one round. Pointers: enter/exit = ride connections (-1 none), walkFrom = stop walked from (-1 none). */
interface Labels {
  arr: Int32Array;
  arrRound: Uint8Array;
  arrEnter: Int32Array;
  arrExit: Int32Array;
  arrWalkFrom: Int32Array;
  arrWalk: Int32Array;
  ready: Int32Array;
  readyRound: Uint8Array;
  readyEnter: Int32Array;
  readyExit: Int32Array;
  readyWalkFrom: Int32Array;
  readyWalk: Int32Array;
}

function newLabels(n: number): Labels {
  return {
    arr: new Int32Array(n).fill(INF),
    arrRound: new Uint8Array(n),
    arrEnter: new Int32Array(n).fill(-1),
    arrExit: new Int32Array(n).fill(-1),
    arrWalkFrom: new Int32Array(n).fill(-1),
    arrWalk: new Int32Array(n),
    ready: new Int32Array(n).fill(INF),
    readyRound: new Uint8Array(n),
    readyEnter: new Int32Array(n).fill(-1),
    readyExit: new Int32Array(n).fill(-1),
    readyWalkFrom: new Int32Array(n).fill(-1),
    readyWalk: new Int32Array(n),
  };
}

function copyLabels(src: Labels): Labels {
  return {
    arr: src.arr.slice(),
    arrRound: src.arrRound.slice(),
    arrEnter: src.arrEnter.slice(),
    arrExit: src.arrExit.slice(),
    arrWalkFrom: src.arrWalkFrom.slice(),
    arrWalk: src.arrWalk.slice(),
    ready: src.ready.slice(),
    readyRound: src.readyRound.slice(),
    readyEnter: src.readyEnter.slice(),
    readyExit: src.readyExit.slice(),
    readyWalkFrom: src.readyWalkFrom.slice(),
    readyWalk: src.readyWalk.slice(),
  };
}

/** Raw journey: sequence of rides and walks before timing/annotation. */
type RawPart =
  | { kind: "ride"; enter: number; exit: number }
  | { kind: "walk"; from: number; to: number; seconds: number };

interface RawJourney {
  parts: RawPart[];
  originStop: number;
  destStop: number;
  arrival: number;
}

interface ScanResult {
  journeys: RawJourney[];
  scanned: number;
}

/** k-round earliest-arrival CSA. Returns the best journey for each round that improved arrival. */
export function scanRounds(
  conns: RoutingConnections,
  startIdx: number,
  stopCount: number,
  tripCount: number,
  sources: Endpoint[],
  targets: Endpoint[],
  departSeconds: number,
  minTransfer: number | ((trip: number) => number),
  maxRounds: number,
  footpaths: (stop: number) => readonly Footpath[],
  /** Latest departure from the origin (boarding time minus the walk to it); none = any. */
  leaveOriginBy?: number,
): ScanResult {
  const egress = new Map<number, number>();
  for (const t of targets) egress.set(t.stop, Math.min(t.walkSeconds, egress.get(t.stop) ?? INF));

  // Round 0: sources and footpaths from them.
  const L0 = newLabels(stopCount);
  for (const s of sources) {
    const t = departSeconds + s.walkSeconds;
    if (t < L0.arr[s.stop]!) {
      L0.arr[s.stop] = t;
      L0.ready[s.stop] = t;
      L0.arrWalkFrom[s.stop] = -1;
      L0.readyWalkFrom[s.stop] = -1;
    }
  }
  for (const s of sources) {
    const t0 = L0.arr[s.stop]!;
    if (L0.arrWalkFrom[s.stop] !== -1) continue;
    for (const f of footpaths(s.stop)) {
      const t = t0 + f.seconds;
      if (t < L0.arr[f.toStop]!) {
        L0.arr[f.toStop] = t;
        L0.arrWalkFrom[f.toStop] = s.stop;
        L0.arrWalk[f.toStop] = f.seconds;
        L0.ready[f.toStop] = t;
        L0.readyWalkFrom[f.toStop] = s.stop;
        L0.readyWalk[f.toStop] = f.seconds;
      }
    }
  }

  const rounds: Labels[] = [L0];
  const journeys: RawJourney[] = [];
  let scanned = 0;
  let best = INF;
  const tripEnter = new Int32Array(tripCount);

  for (let k = 1; k <= maxRounds; k++) {
    const prev = rounds[k - 1]!;
    const L = copyLabels(prev);
    rounds.push(L);
    tripEnter.fill(-1);
    let improved = false;
    let bestStop = -1;
    for (let i = startIdx; i < conns.length; i++) {
      const dep = conns.depTime[i]!;
      if (dep >= best) break; // target pruning
      scanned++;
      const t = conns.trip[i]!;
      if (tripEnter[t] === -1) {
        const ds = conns.depStop[i]!;
        if (prev.ready[ds]! > dep) continue;
        // A first boarding after the departure window would let a later, faster train hide one leaving in time.
        if (leaveOriginBy !== undefined && L0.ready[ds]! < INF && dep - (L0.ready[ds]! - departSeconds) > leaveOriginBy) continue;
        if (conns.pd[i]! & CONN_NO_PICKUP) continue;
        tripEnter[t] = i;
      } else if (conns.depSeq[i]! < conns.depSeq[tripEnter[t]!]!) {
        continue; // never alight before the boarding stop, whatever order live times put them in
      }
      const a = conns.arrTime[i]!;
      const s = conns.arrStop[i]!;
      if (a >= L.arr[s]!) continue;
      if (conns.pd[i]! & CONN_NO_DROP_OFF) continue; // the trip stays boarded; it just sets nobody down at s
      improved = true;
      const enter = tripEnter[t]!;
      L.arr[s] = a;
      L.arrRound[s] = k;
      L.arrEnter[s] = enter;
      L.arrExit[s] = i;
      L.arrWalkFrom[s] = -1;
      const mt = typeof minTransfer === "number" ? minTransfer : minTransfer(t);
      if (a + mt < L.ready[s]!) {
        L.ready[s] = a + mt;
        L.readyRound[s] = k;
        L.readyEnter[s] = enter;
        L.readyExit[s] = i;
        L.readyWalkFrom[s] = -1;
      }
      const e = egress.get(s);
      if (e !== undefined && a + e < best) {
        best = a + e;
        bestStop = s;
      }
      for (const f of footpaths(s)) {
        const to = f.toStop;
        const ta = a + f.seconds;
        if (ta < L.arr[to]!) {
          L.arr[to] = ta;
          L.arrRound[to] = k;
          L.arrEnter[to] = enter;
          L.arrExit[to] = i;
          L.arrWalkFrom[to] = s;
          L.arrWalk[to] = f.seconds;
          const e2 = egress.get(to);
          if (e2 !== undefined && ta + e2 < best) {
            best = ta + e2;
            bestStop = to;
          }
        }
        const tr = a + Math.max(f.seconds, mt);
        if (tr < L.ready[to]!) {
          L.ready[to] = tr;
          L.readyRound[to] = k;
          L.readyEnter[to] = enter;
          L.readyExit[to] = i;
          L.readyWalkFrom[to] = s;
          L.readyWalk[to] = f.seconds;
        }
      }
    }
    if (bestStop !== -1) journeys.push(reconstruct(rounds, k, bestStop, best - egress.get(bestStop)!, conns));
    if (!improved) break;
  }
  return { journeys, scanned };
}

function reconstruct(rounds: Labels[], k: number, destStop: number, arrival: number, conns: RoutingConnections): RawJourney {
  const parts: RawPart[] = [];
  let stop = destStop;
  let side: "arr" | "ready" = "arr";
  let round = k;
  for (let guard = 0; guard < 4 * rounds.length + 4; guard++) {
    const view = rounds[round]!;
    const r = side === "arr" ? view.arrRound[stop]! : view.readyRound[stop]!;
    const L = rounds[r]!;
    const enter = side === "arr" ? L.arrEnter[stop]! : L.readyEnter[stop]!;
    const exit = side === "arr" ? L.arrExit[stop]! : L.readyExit[stop]!;
    const walkFrom = side === "arr" ? L.arrWalkFrom[stop]! : L.readyWalkFrom[stop]!;
    const walk = side === "arr" ? L.arrWalk[stop]! : L.readyWalk[stop]!;
    if (walkFrom !== -1) parts.unshift({ kind: "walk", from: walkFrom, to: stop, seconds: walk });
    if (enter === -1) {
      return { parts, originStop: walkFrom !== -1 ? walkFrom : stop, destStop, arrival };
    }
    parts.unshift({ kind: "ride", enter, exit });
    stop = conns.depStop[enter]!;
    side = "ready";
    round = r - 1;
  }
  throw new Error("CSA reconstruction did not terminate (label cycle)");
}

// ---------------------------------------------------------------------------------------------

export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function dayDiff(from: string, to: string): number {
  const d = (s: string) => Date.UTC(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)));
  return Math.round((d(to) - d(from)) / 86400000);
}

/**
 * Per store, per trip index: its change buffer after alighting, -1 = not looked up yet (two store lookups per trip).
 * Kept on the store, not the planner: a planner is built per request, the store lives until it is replaced. A store
 * serves one region, so the region's buffer rules are fixed for it.
 */
const bufferMemos = new WeakMap<StaticStore, Int32Array>();

export class CsaPlanner implements JourneyPlanner {
  readonly name = "csa";

  constructor(
    private readonly store: StaticStore,
    private readonly region: CsaRegion,
    private readonly fetchConnections: FetchConnections = (date, from, to, opts) => store.connectionsInWindow(date, from, to, opts),
  ) {}

  /** Change buffer after alighting trip index `t` (PlannerConfig.transferBuffers, memoized per trip). */
  private transferBufferFn(tripCount: number): number | ((t: number) => number) {
    const cfg = this.region.planner;
    const rules = (cfg.transferBuffers ?? []).map((r) => ({ re: new RegExp(r.routeIdPattern), seconds: r.seconds }));
    if (rules.length === 0) return cfg.minTransferSeconds;
    let memo = bufferMemos.get(this.store);
    if (!memo || memo.length < tripCount) {
      const grown = new Int32Array(tripCount).fill(-1);
      if (memo) grown.set(memo);
      bufferMemos.set(this.store, (memo = grown));
    }
    return (t: number) => {
      let v = memo[t]!;
      if (v === -1) {
        const routeId = this.store.getTrip(this.store.tripIdOf(t))?.routeId ?? "";
        v = rules.find((r) => r.re.test(routeId))?.seconds ?? cfg.minTransferSeconds;
        memo[t] = v;
      }
      return v;
    };
  }

  /** Operator owning the first id that resolves (route agency_id, then id prefix; see regions/operator-of.ts). */
  operatorOf(...ids: string[]): string | null {
    for (const id of ids) {
      const op = operatorOf(this.region, id, this.store);
      if (op) return op.id;
    }
    return null;
  }

  async plan(req: PlanRequest): Promise<PlanResult> {
    const started = performance.now();
    if (!/^\d{8}$/.test(req.date)) throw new UserFacingError("invalid-date", `Invalid date '${req.date}' (expected YYYYMMDD).`);
    const cfg = this.region.planner;
    const notes: PlanNote[] = [];
    const applyRealtime = (req.applyRealtime ?? req.overlay !== undefined) && req.overlay !== undefined;
    if (req.applyRealtime === true && !req.overlay) {
      notes.push({ code: "realtime-not-applied", message: "Real-time was requested but no overlay was provided; the plan is scheduled-only." });
    } else if (req.overlay && !applyRealtime) {
      notes.push({ code: "realtime-not-applied", message: "Real-time overlay provided but not applied (applyRealtime: false); the plan is scheduled-only." });
    }
    const overlay = applyRealtime ? (req.overlay as RealtimeOverlay) : null;

    const emptyStats = (fetched = 0, routed = 0) => ({
      connectionsFetched: fetched,
      connectionsRouted: routed,
      connectionsScanned: 0,
      realtime: { tripsWithLiveState: 0, tripsCanceled: 0, tripsShifted: 0, skippedStopEvents: 0 },
      elapsedMs: performance.now() - started,
    });

    const sources = this.resolvePlace(req.from, "origin", notes);
    const targets = this.resolvePlace(req.to, "destination", notes);
    if (sources.length === 0 || targets.length === 0) {
      return { planner: this.name, itineraries: [], realtimeApplied: applyRealtime, notes, stats: emptyStats() };
    }
    const walkOnly = this.walkOnlyItinerary(req, applyRealtime);
    if (walkOnly) {
      notes.push({
        code: "walk-only-option",
        message: `Origin and destination are about ${walkMinutes(walkOnly.durationSeconds)} apart on foot (within ${cfg.accessRadiusM} m); walking is included as an option.`,
      });
    }

    const windowEnd = req.departSeconds + cfg.searchWindowSeconds;
    const area = this.areaScope(req);
    // A local search (both ends in one planning area, close together) needs no long arrival horizon.
    const horizon = Math.min(
      MAX_ARRIVAL_HORIZON_SECONDS,
      Math.max(cfg.searchWindowSeconds, req.arrivalHorizonSeconds ?? (area?.local ? cfg.searchWindowSeconds : (cfg.arrivalHorizonSeconds ?? cfg.searchWindowSeconds))),
    );
    const horizonEnd = req.departSeconds + horizon;
    const fetchFrom = overlay ? req.departSeconds - REALTIME_LOOKBACK_SECONDS : req.departSeconds;
    const separateHorizon = horizonEnd > windowEnd;
    const fetchTo = separateHorizon ? horizonEnd : windowEnd;
    let layers: ConnectionLayer[] | undefined;
    if (area?.local) layers = [{ areaMask: area.localMask, from: fetchFrom, to: fetchTo }];
    else if (area)
      layers = [
        // An origin outside the areas is a sparse zone: read over the whole horizon, so a coach boarded there is read to
        // its end even where it calls in no zone of the search (as when all of elsewhere was one destination layer).
        { areaMask: area.origin, from: fetchFrom, to: area.originInArea ? Math.min(fetchTo, windowEnd + ORIGIN_AREA_SLACK_SECONDS) : fetchTo },
        { national: true, from: fetchFrom, to: fetchTo },
        { areaMask: area.destination, from: req.departSeconds, to: fetchTo },
      ];
    const batch = this.fetchConnections(req.date, fetchFrom, fetchTo, {
      ...(separateHorizon ? { nextServiceDay: true } : {}),
      ...(layers ? { layers } : {}),
    });
    const { conns, stats: bstats } = buildConnections(this.store, batch, req.departSeconds, overlay);

    let tripCount = 0;
    for (let i = 0; i < conns.length; i++) if (conns.trip[i]! >= tripCount) tripCount = conns.trip[i]! + 1;
    const footpaths = (s: number) => this.store.footpathsFrom(s);

    const maxAlt = Math.max(1, req.maxAlternatives ?? DEFAULT_ALTERNATIVES);
    const maxRounds = cfg.maxTransfers + 1;
    const stopCount = this.store.stopCount();
    const found = new Map<string, Itinerary>();
    if (walkOnly) found.set("walk", walkOnly);
    let scanned = 0;
    let depart = req.departSeconds;
    const maxRuns = maxAlt + 2;
    const minTransfer = this.transferBufferFn(tripCount);
    let leftAfterWindow = 0;
    for (let run = 0; run < maxRuns && depart <= windowEnd; run++) {
      const start = lowerBound(conns.depTime, conns.length, depart);
      const res = scanRounds(conns, start, stopCount, tripCount, sources, targets, depart, minTransfer, maxRounds, footpaths, separateHorizon ? windowEnd : undefined);
      scanned += res.scanned;
      if (res.journeys.length === 0) break;
      let earliest: Itinerary | null = null;
      for (const j of res.journeys) {
        const it = this.toItinerary(j, sources, targets, req, conns, applyRealtime);
        // With a separate arrival horizon, a ride may start after the departure window: not offered.
        if (separateHorizon && it.departureSeconds > windowEnd) {
          leftAfterWindow++;
          continue;
        }
        const sig = it.legs
          .filter((l): l is TransitLeg => l.mode === "transit")
          .map((l) => `${l.tripId}@${l.serviceDate}:${l.fromStopSequence}-${l.toStopSequence}`)
          .join("|");
        if (!found.has(sig)) found.set(sig, it);
        if (!earliest || it.arrivalSeconds < earliest.arrivalSeconds) earliest = it;
      }
      if (!earliest) break;
      if (paretoFilter([...found.values()]).length >= maxAlt && run > 0) break;
      depart = Math.max(depart, earliest.departureSeconds) + 1;
    }

    const itineraries = paretoFilter([...found.values()])
      .sort((a, b) => a.arrivalSeconds - b.arrivalSeconds || a.transfers - b.transfers || b.departureSeconds - a.departureSeconds)
      .slice(0, maxAlt);
    if (itineraries.length === 0) {
      notes.push({
        code: "no-connection",
        message: separateHorizon
          ? `No connection found leaving within ${Math.round(cfg.searchWindowSeconds / 60)} min of the requested time and arriving within ${Math.round(horizon / 3600)} h (≤ ${cfg.maxTransfers} transfers).${leftAfterWindow ? " Later departures exist outside the departure window: ask again with a later time." : ""}`
          : `No connection found within the search window (${Math.round(cfg.searchWindowSeconds / 60)} min after departure, ≤ ${cfg.maxTransfers} transfers).`,
      });
    }
    if (separateHorizon) {
      notes.push({
        code: "search-horizon",
        message: `Searched departures within ${Math.round(cfg.searchWindowSeconds / 60)} min of the requested time and arrivals within ${Math.round(horizon / 3600)} h of it.`,
      });
    }
    const buffers = cfg.transferBuffers ?? [];
    const res = buffers.map((b) => new RegExp(b.routeIdPattern));
    // Stated only where it applied: a change after a ride on a buffered route (not every change in a region that has one).
    const buffered = (it: Itinerary) => {
      const rides = it.legs.filter((l): l is TransitLeg => l.mode === "transit");
      return rides.slice(0, -1).some((l) => res.some((re) => re.test(l.routeId)));
    };
    if (buffers.length && itineraries.some(buffered)) {
      notes.push({
        code: "transfer-buffer-assumption",
        message: `Change times are assumptions, not published minimums: ${buffers.map((b) => `${Math.round(b.seconds / 60)} min ${b.reason}`).join("; ")}; ${Math.round(cfg.minTransferSeconds / 60)} min otherwise.`,
      });
    }
    return {
      planner: this.name,
      itineraries,
      realtimeApplied: applyRealtime,
      notes,
      stats: {
        connectionsFetched: bstats.connectionsFetched,
        connectionsRouted: conns.length,
        connectionsScanned: scanned,
        realtime: {
          tripsWithLiveState: bstats.tripsWithLiveState,
          tripsCanceled: bstats.tripsCanceled,
          tripsShifted: bstats.tripsShifted,
          skippedStopEvents: bstats.skippedStopEvents,
        },
        elapsedMs: performance.now() - started,
      },
    };
  }

  private placeCoord(p: Place): { lat: number; lon: number } | null {
    if (p.kind === "coord") return { lat: p.lat, lon: p.lon };
    const s = this.store.getStop(p.stopId);
    return s ? { lat: s.lat, lon: s.lon } : null;
  }

  /** Direct walk when origin and destination are within accessRadiusM (straight line). */
  private walkOnlyItinerary(req: PlanRequest, applyRealtime: boolean): Itinerary | null {
    const cfg = this.region.planner;
    const a = this.placeCoord(req.from);
    const b = this.placeCoord(req.to);
    if (!a || !b) return null;
    const d = haversineM(a.lat, a.lon, b.lat, b.lon);
    if (d > cfg.accessRadiusM) return null;
    const secs = Math.round((d * cfg.walkDetourFactor) / cfg.walkSpeedMps);
    const end = (p: Place): WalkEnd =>
      p.kind === "coord" ? { kind: "coord", lat: p.lat, lon: p.lon, ...(p.label !== undefined ? { label: p.label } : {}) } : { kind: "stop", stopId: p.stopId };
    const dep = req.departSeconds;
    const depE = serviceTimeToEpoch(req.date, dep, this.region.timezone);
    return {
      legs: [
        { mode: "walk", kind: "direct", from: end(req.from), to: end(req.to), durationSeconds: secs, durationSource: "estimated", departureSeconds: dep, arrivalSeconds: dep + secs, departureEpoch: depE, arrivalEpoch: depE + secs },
      ],
      departureSeconds: dep,
      arrivalSeconds: dep + secs,
      departureEpoch: depE,
      arrivalEpoch: depE + secs,
      durationSeconds: secs,
      transfers: 0,
      walkSeconds: secs,
      realtimeApplied: applyRealtime,
      legConfidence: [],
    };
  }

  /**
   * Planning-area bits of the two ends (planningBits: areas, else zones, else elsewhere) and whether the search is
   * local: both ends share an area, or both lie outside the areas, and they are within localMaxKm. A local search
   * outside the areas reads all of elsewhere (every zone), as before zones; a long one reads only its ends' zones.
   * Undefined without areas or when an end has no coordinates.
   */
  private areaScope(req: PlanRequest): { origin: number; destination: number; originInArea: boolean; local: boolean; localMask: number } | undefined {
    const areas = this.region.planner.areas;
    if (!areas?.list.length) return undefined;
    const at = (p: Place): { lat: number; lon: number } | undefined => (p.kind === "stop" ? this.store.getStop(p.stopId) ?? undefined : { lat: p.lat, lon: p.lon });
    const o = at(req.from);
    const d = at(req.to);
    if (!o || !d) return undefined;
    const origin = planningBits(areas, o);
    const destination = planningBits(areas, d);
    const inAreas = (1 << areas.list.length) - 1;
    const elsewhere = ((1 << ((areas.zones?.length ?? 0) + 1)) - 1) << areas.list.length;
    const localMask = (origin & inAreas) === 0 && (destination & inAreas) === 0 ? elsewhere : origin & destination;
    return { origin, destination, originInArea: (origin & inAreas) !== 0, localMask, local: localMask !== 0 && haversineM(o.lat, o.lon, d.lat, d.lon) <= areas.localMaxKm * 1000 };
  }

  /** Map a Place to routable stop indexes with walk times. Adds a note when nothing matches. */
  private resolvePlace(place: Place, role: "origin" | "destination", notes: PlanNote[]): Endpoint[] {
    const out: Endpoint[] = [];
    if (place.kind === "stop") {
      const stop = this.store.getStop(place.stopId);
      if (!stop) {
        notes.push({ code: `unknown-${role}-stop`, message: `Unknown ${role} stop id '${place.stopId}'.` });
        return out;
      }
      const children = stop.locationType === 1 ? this.store.childStops(stop.stopId) : [];
      const ids = children.map((c) => c.stopId);
      // A station without platforms (e.g. a stops-only feed of stations and entrances) routes through its own footpaths.
      if (!children.some((c) => c.locationType === 0)) ids.push(stop.stopId);
      for (const id of ids) {
        const idx = this.store.stopIndexOf(id);
        if (idx !== undefined) out.push({ stop: idx, walkSeconds: 0 });
      }
      if (out.length === 0) {
        notes.push({ code: `${role}-stop-not-routable`, message: `${role} stop '${place.stopId}' has no routable platforms.` });
      }
      return out;
    }
    const cfg = this.region.planner;
    const near = this.store.nearbyStops(place.lat, place.lon, cfg.accessRadiusM, 50);
    for (const s of near) {
      if (s.locationType === 1) continue;
      const idx = this.store.stopIndexOf(s.stopId);
      if (idx === undefined) continue;
      out.push({ stop: idx, walkSeconds: Math.round((s.distanceM * cfg.walkDetourFactor) / cfg.walkSpeedMps) });
    }
    if (out.length === 0) {
      notes.push({
        code: `${role}-no-nearby-stop`,
        message: `No stop within ${cfg.accessRadiusM} m of the ${role} coordinate (${place.lat}, ${place.lon}).`,
      });
    }
    return out;
  }

  private toItinerary(
    j: RawJourney,
    sources: Endpoint[],
    targets: Endpoint[],
    req: PlanRequest,
    conns: RoutingConnections,
    applyRealtime: boolean,
  ): Itinerary {
    const tz = this.region.timezone;
    const qEpoch = (s: number) => serviceTimeToEpoch(req.date, s, tz);
    const stopEnd = (idx: number): WalkEnd => ({ kind: "stop", stopId: this.store.stopIdOf(idx) });
    const placeEnd = (p: Place): WalkEnd =>
      p.kind === "coord" ? { kind: "coord", lat: p.lat, lon: p.lon, ...(p.label !== undefined ? { label: p.label } : {}) } : { kind: "stop", stopId: p.stopId };

    // Build legs with timings: walks before the first ride are anchored backwards to its departure.
    const legs: Leg[] = [];
    const firstRide = j.parts.findIndex((p) => p.kind === "ride");
    const access = sources.find((s) => s.stop === j.originStop)?.walkSeconds ?? 0;
    const egress = Math.min(...targets.filter((t) => t.stop === j.destStop).map((t) => t.walkSeconds));
    let clock = 0;
    if (firstRide >= 0) {
      const ride = j.parts[firstRide] as Extract<RawPart, { kind: "ride" }>;
      clock = conns.depTime[ride.enter]!;
      for (let p = firstRide - 1; p >= 0; p--) clock -= (j.parts[p] as Extract<RawPart, { kind: "walk" }>).seconds;
      clock -= access;
    }
    const pushWalk = (kind: WalkLeg["kind"], from: WalkEnd, to: WalkEnd, seconds: number, source: WalkLeg["durationSource"]) => {
      if (seconds <= 0 && kind !== "transfer") return;
      const prev = legs[legs.length - 1];
      if (prev && prev.mode === "walk") {
        // Merge consecutive walks (e.g. footpath then egress).
        prev.to = to;
        prev.durationSeconds += seconds;
        if (source === "estimated") prev.durationSource = "estimated";
        prev.arrivalSeconds += seconds;
        prev.arrivalEpoch = qEpoch(prev.arrivalSeconds);
        if (kind === "egress") prev.kind = "egress";
      } else {
        legs.push({
          mode: "walk",
          kind,
          from,
          to,
          durationSeconds: seconds,
          durationSource: source,
          departureSeconds: clock,
          arrivalSeconds: clock + seconds,
          departureEpoch: qEpoch(clock),
          arrivalEpoch: qEpoch(clock + seconds),
        });
      }
      clock += seconds;
    };

    if (req.from.kind === "coord") pushWalk("access", placeEnd(req.from), stopEnd(j.originStop), access, "estimated");
    let rides = 0;
    for (const part of j.parts) {
      if (part.kind === "walk") {
        // The walk's seconds came from this very footpath row, so its flag says where they came from.
        const published = this.store.footpathsFrom(part.from).some((f) => f.toStop === part.to && f.published);
        pushWalk(rides === 0 ? "access" : "transfer", stopEnd(part.from), stopEnd(part.to), part.seconds, published ? "published" : "estimated");
      } else {
        const leg = this.transitLeg(part.enter, part.exit, req.date, conns, applyRealtime ? (req.overlay ?? null) : null);
        legs.push(leg);
        clock = conns.arrTime[part.exit]!;
        rides++;
      }
    }
    if (req.to.kind === "coord") pushWalk("egress", stopEnd(j.destStop), placeEnd(req.to), egress, "estimated");
    // A trailing footpath to a stop destination is an egress walk.
    const last = legs[legs.length - 1];
    if (last && last.mode === "walk" && last.kind === "transfer") last.kind = "egress";

    const first = legs[0]!;
    const end = legs[legs.length - 1]!;
    const depS = first.mode === "walk" ? first.departureSeconds : conns.depTime[(j.parts[firstRide] as { enter: number }).enter]!;
    const arrS = end.mode === "walk" ? end.arrivalSeconds : j.arrival;
    const legConfidence = legs.flatMap((l, legIndex) =>
      l.mode === "transit" ? [{ legIndex, status: l.realtime.status, reason: l.realtime.reason }] : [],
    );
    return {
      legs,
      departureSeconds: depS,
      arrivalSeconds: arrS,
      departureEpoch: qEpoch(depS),
      arrivalEpoch: qEpoch(arrS),
      durationSeconds: arrS - depS,
      transfers: Math.max(0, rides - 1),
      walkSeconds: legs.reduce((acc, l) => acc + (l.mode === "walk" ? l.durationSeconds : 0), 0),
      realtimeApplied: applyRealtime,
      legConfidence,
    };
  }

  private transitLeg(enter: number, exit: number, date: string, conns: RoutingConnections, overlay: RealtimeOverlay | null): TransitLeg {
    const applyRealtime = overlay !== null;
    const tz = this.region.timezone;
    const t = conns.trip[enter]!;
    const tripId = this.store.tripIdOf(t);
    const trip = this.store.getTrip(tripId);
    if (!trip) throw new Error(`Store inconsistency: trip '${tripId}' in connections but not in trips`);
    const route = this.store.getRoute(trip.routeId);
    const serviceDate = conns.serviceDateOfTrip.get(t) ?? date;
    const shift = dayDiff(serviceDate, date) * 86400; // query-relative → service-day seconds
    const stopTimes = this.store.tripStopTimes(tripId);
    const seqs = stopTimes.map((s) => s.stopSequence).sort((a, b) => a - b);
    const fromSeq = conns.depSeq[enter]!;
    let toSeq = conns.arrSeq[exit]!;
    if (toSeq < 0) {
      const k = seqs.indexOf(conns.depSeq[exit]!);
      toSeq = k >= 0 && k + 1 < seqs.length ? seqs[k + 1]! : conns.depSeq[exit]! + 1;
    }
    const live = conns.liveTrips.get(t);
    const skipped = new Set(live?.skippedStopSequences ?? []);
    const intermediateStopCount = seqs.filter((s) => s > fromSeq && s < toSeq && !skipped.has(s)).length;

    const depPred = (conns.rtFlags[enter]! & RT_DEP_PREDICTED) !== 0;
    const arrPred = (conns.rtFlags[exit]! & RT_ARR_PREDICTED) !== 0;
    const fromStopId = this.store.stopIdOf(conns.depStop[enter]!);
    const operatorId = this.operatorOf(trip.routeId, tripId, fromStopId);

    let realtime: LegRealtime;
    if (!applyRealtime) {
      realtime = { status: "scheduled-only", reason: "realtime-not-applied", detail: "Real-time was not applied to this plan.", feedId: null, feedTimestamp: null, departureEstimate: null, arrivalEstimate: null };
    } else if (!live) {
      const noFeed = noTripFeedReason(this.region, operatorId);
      const opReason = this.region.operators.find((o) => o.id === operatorId)?.noRealtimeReason ?? null;
      // The operator's feed itself was not usable (stale, failed, offline…): its reason, as check_journey_disruptions gives it.
      const feed = noFeed === null ? overlayInputs(overlay).find((o) => o.operatorId === operatorId && o.coverage !== "live") : undefined;
      realtime = feed
        ? {
            status: "scheduled-only",
            reason: feed.reason ?? "operator-scheduled-only",
            detail: `Live data from ${operatorId} is not usable${feed.reason ? ` (${feed.reason})` : ""}${feed.detail ? `: ${feed.detail}` : ""}; times are scheduled only.`,
            feedId: null,
            feedTimestamp: null,
            departureEstimate: null,
            arrivalEstimate: null,
          }
        : {
            status: "scheduled-only",
            reason: noFeed !== null ? "operator-has-no-trip-feed" : "trip-absent-from-overlay",
            detail: opReason ?? noFeed ?? "No live data for this trip; times are scheduled, not a confirmation that it is on time.",
            feedId: null,
            feedTimestamp: null,
            departureEstimate: null,
            arrivalEstimate: null,
          };
    } else if (live.canceled) {
      realtime = { status: "canceled", reason: "trip-canceled", detail: "The operator reports this trip as canceled.", feedId: live.feedId, feedTimestamp: live.feedTimestamp, departureEstimate: null, arrivalEstimate: null };
    } else if (!depPred && !arrPred) {
      // Live data for the trip, none for this leg (or its delay is rejected): scheduled, as check_journey_disruptions says.
      const doubt = delayDoubtOf(live);
      realtime = {
        status: "scheduled-only",
        reason: doubt ? "live-delay-contradicted" : "no-prediction-for-leg-stops",
        detail: doubt ? doubtDetail(doubt) : "The trip is in the live feed, but with no prediction for this leg's stops; times are scheduled.",
        feedId: live.feedId,
        feedTimestamp: live.feedTimestamp,
        departureEstimate: null,
        arrivalEstimate: null,
      };
      const changed = platformChanges(live, fromSeq, toSeq);
      if (changed.length) realtime.platformChanged = changed;
    } else {
      const est = (pred: boolean, seq: number, side: "dep" | "arr") => {
        const b = pred ? delayDetail(live, seq, side)?.basis : undefined;
        return b && b !== "exact" ? ESTIMATE_REASON[b] : null;
      };
      const departureEstimate = est(depPred, fromSeq, "dep");
      const arrivalEstimate = est(arrPred, toSeq, "arr");
      const reason = !depPred
        ? "no-prediction-at-boarding-stop"
        : !arrPred
          ? "no-prediction-at-alighting-stop"
          : departureEstimate || arrivalEstimate
            ? "live-estimate"
            : null;
      realtime = {
        status: "live",
        reason,
        detail: legLiveDetail(depPred, arrPred, departureEstimate, arrivalEstimate) + platformChangeDetail(live, fromSeq, toSeq),
        feedId: live.feedId,
        feedTimestamp: live.feedTimestamp,
        departureEstimate,
        arrivalEstimate,
      };
      const changed = platformChanges(live, fromSeq, toSeq);
      if (changed.length) realtime.platformChanged = changed;
    }
    const rowAt = (seq: number) => stopTimes.find((r) => r.stopSequence === seq);
    const depEff = conns.depTime[enter]! + shift;
    const arrEff = conns.arrTime[exit]! + shift;
    return {
      mode: "transit",
      tripId,
      routeId: trip.routeId,
      operatorId,
      routeShortName: route?.shortName ?? null,
      ...(trip.shortName ? { tripShortName: trip.shortName } : {}),
      headsign: trip.headsign,
      fromStopId,
      toStopId: this.store.stopIdOf(conns.arrStop[exit]!),
      fromStopSequence: fromSeq,
      toStopSequence: toSeq,
      serviceDate,
      scheduledDepartureSeconds: conns.schedDep[enter]! + shift,
      scheduledArrivalSeconds: conns.schedArr[exit]! + shift,
      realtimeDepartureSeconds: applyRealtime && live && depPred ? depEff : null,
      realtimeArrivalSeconds: applyRealtime && live && arrPred ? arrEff : null,
      realtime,
      departureEpoch: serviceTimeToEpoch(serviceDate, depEff, tz),
      arrivalEpoch: serviceTimeToEpoch(serviceDate, arrEff, tz),
      intermediateStopCount,
      departureInterpolated: rowAt(fromSeq)?.interpolated === true,
      arrivalInterpolated: rowAt(toSeq)?.interpolated === true,
      ...onRequestOf(rowAt(fromSeq), rowAt(toSeq)),
      ...(this.region.staticFeeds?.find((f) => f.id === trip.feedId)?.scheduleKind === "headway-band" ? { nominalTime: true as const } : {}),
      ...(applyRealtime && olderTimetableOf(live) ? { timetableFromPreviousFile: true as const } : {}),
    };
  }
}

const ON_REQUEST: Record<number, OnRequest> = { 2: "phone-agency", 3: "tell-driver" };

/** TransitLeg.onRequest from the timetable rows of the boarding and alighting stops (absent when both are regular). */
function onRequestOf(from: StopTimeRow | undefined, to: StopTimeRow | undefined): { onRequest?: TransitLeg["onRequest"] } {
  const boarding = ON_REQUEST[from?.pickupType ?? 0];
  const alighting = ON_REQUEST[to?.dropOffType ?? 0];
  return boarding || alighting ? { onRequest: { ...(boarding ? { boarding } : {}), ...(alighting ? { alighting } : {}) } } : {};
}

const ESTIMATE_TEXT: Record<string, string> = {
  "carried-forward-from-earlier-stop": "the delay reported at an earlier stop is assumed to persist",
  "trip-level-delay-applied": "the feed's trip-level delay is applied to the timetable",
  "other-side-delay-applied": "the feed gave only the other (arrival/departure) delay for this stop",
};

/** Rider-facing wording of a live leg: exact prediction vs estimate vs partly scheduled. */
function legLiveDetail(depPred: boolean, arrPred: boolean, depEst: string | null, arrEst: string | null): string {
  if (!depPred || !arrPred) return "Live trip, but the feed has no prediction for part of this leg; those times are scheduled.";
  if (!depEst && !arrEst) return "Live prediction from the operator feed.";
  const parts = [
    depEst ? `departure estimated (${ESTIMATE_TEXT[depEst] ?? depEst})` : null,
    arrEst ? `arrival estimated (${ESTIMATE_TEXT[arrEst] ?? arrEst})` : null,
  ].filter(Boolean);
  return `Live estimate, not an exact prediction: ${parts.join("; ")}.`;
}

/** Drop itineraries dominated on (later departure, earlier arrival, fewer transfers). */
export function paretoFilter(list: Itinerary[]): Itinerary[] {
  return list.filter(
    (a) =>
      !list.some(
        (b) =>
          b !== a &&
          b.departureSeconds >= a.departureSeconds &&
          b.arrivalSeconds <= a.arrivalSeconds &&
          b.transfers <= a.transfers &&
          (b.departureSeconds > a.departureSeconds || b.arrivalSeconds < a.arrivalSeconds || b.transfers < a.transfers),
      ),
  );
}

