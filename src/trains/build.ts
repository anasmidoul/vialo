/**
 * Builds numbered-train views from the timetable and the operators' live snapshots. Pure: no fetching
 * (src/trains/service.ts fetches), so recorded snapshots replay exactly in tests.
 *
 * Identity: a train is (operator, train number, service day). The number is the trip's public short
 * name; one train can be several timetable trips on one day (segment variants) and the live feed may
 * repeat one update for each of them: they are merged and the longest variant gives the stops.
 * Delay: the trip-level delay (or the first stop update's delay). Times derived from it are
 * LIVE ESTIMATE. Positions: the operator's vehicle report when fresh ("reported"), else an
 * interpolation between stations from timetable + delay ("estimated"); a report for a train that
 * has already arrived, or older than positionStaleAfterSeconds, is "stale".
 */
import type { OperatorConfig, RegionConfig, TrainOperatorConfig } from "../config/types.js";
import { serviceTimeToEpoch, toLocal } from "../core/time.js";
import { freshness, noLiveSource, tripUpdateTooOld, type OverlayBuildOptions } from "../realtime/overlay.js";
import type { RtSnapshot, RtTripUpdate, RtVehiclePosition } from "../realtime/types.js";
import { operatorOf } from "../regions/operator-of.js";
import type { RouteRow, StaticStore, StopTimeRow, TripRow } from "../store/types.js";
import type { PositionClass, StopService, TrainFeedStatus, TrainLabel, TrainNoteCode, TrainPosition, TrainStopView, TrainView } from "./types.js";

export interface OperatorLive {
  cfg: TrainOperatorConfig;
  op: OperatorConfig;
  tu: RtSnapshot<RtTripUpdate> | null;
  vp: RtSnapshot<RtVehiclePosition> | null;
}

/** ISO 8601 with the region's UTC offset, e.g. 2026-12-16T18:14:00+01:00. */
export function localIso(epoch: number, tz: string): string {
  const { date, seconds } = toLocal(epoch, tz);
  const wall = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))) / 1000 + seconds;
  const off = Math.round((wall - epoch) / 60);
  const sign = off < 0 ? "-" : "+";
  const hh = String(Math.floor(Math.abs(off) / 60)).padStart(2, "0");
  const mm = String(Math.abs(off) % 60).padStart(2, "0");
  return `${new Date(wall * 1000).toISOString().slice(0, 19)}${sign}${hh}:${mm}`;
}

export function hhmm(epoch: number, tz: string): string {
  const s = toLocal(epoch, tz).seconds;
  return `${String(Math.floor(s / 3600) % 24).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
}

export function productOf(cfg: TrainOperatorConfig, route: RouteRow | undefined): { product: string; category: TrainView["category"]; line: string | null; gtfsLabel: string | null } {
  const gtfsLabel = route?.shortName ?? null;
  const rule = route ? cfg.products.find((p) => new RegExp(p.routeIdPattern).test(route.routeId)) : undefined;
  const category = rule?.category ?? cfg.defaultCategory;
  return {
    product: rule?.product ?? gtfsLabel ?? "Train",
    category,
    line: category === "commuter" ? gtfsLabel : null,
    gtfsLabel,
  };
}

/**
 * Leg label for numbered trains of the region's train operators: product (+ line) + train number,
 * e.g. "AVE 03063" or "Cercanías C4 23566"; null for other legs (they keep their route name).
 */
export function trainLegLabel(region: RegionConfig, store: StaticStore): (leg: { routeId: string; operatorId: string | null; tripShortName?: string | null }) => string | null {
  return (leg) => {
    const cfg = region.trains?.operators.find((o) => o.operatorId === leg.operatorId);
    if (!cfg || !leg.tripShortName) return null;
    const p = productOf(cfg, store.getRoute(leg.routeId));
    return `${p.product}${p.line && p.line !== p.product ? ` ${p.line}` : ""} ${leg.tripShortName}`;
  };
}

interface Acc {
  live: OperatorLive;
  number: string;
  date: string;
  tripIds: Set<string>;
  delay: number | null;
  /** Where the delay was observed: scheduled seconds of that stop (null = not tied to a stop). */
  delayAtSeconds: number | null;
  /** The static stop of the stop update that gave the delay (where the feed last placed the train), if any. */
  delayStopId?: string | null;
  cancelled: boolean;
  scheduledTrip: boolean;
  vps: RtVehiclePosition[];
  /** Static stops the feed marks SKIPPED (the train will not call there). */
  skipped: Set<string>;
  /** An update matched this train by number to the previous daily timetable file (RtTripUpdate.matchedBy). */
  byNumber?: true;
}

/**
 * Past this, a stop the delay or a fresh vehicle report places the train at contradicts timetable + delay (seconds).
 * Renfe updates delays at stations, so a few minutes of lag between them is normal (2026-12-16: the LD update's
 * station was due at most 9 min ago for most trains still heading to it); 15 min is past that spread.
 */
const DELAY_CONFLICT_SECONDS = 900;

const feedEpoch = (s: RtSnapshot<unknown> | null): number | null =>
  s?.provenance?.feedTimestamp ? Math.floor(Date.parse(s.provenance.feedTimestamp) / 1000) : null;

// A built store never changes: service-day and route-operator answers are memoized per store. A commuter
// train number recurs in dozens of one-day services, so without this a snapshot repeats ~20k lookups.
const memo = new WeakMap<StaticStore, { active: Map<string, boolean>; op: Map<string, string | null> }>();
function memoOf(store: StaticStore) {
  let m = memo.get(store);
  if (!m) memo.set(store, (m = { active: new Map(), op: new Map() }));
  if (m.active.size > 200_000) m.active.clear(); // bounded: a few days of (service, date) pairs
  return m;
}

/** Trips of train `number` on `date` belonging to operator `opId`, longest first. */
export function trainVariants(region: RegionConfig, store: StaticStore, opId: string, number: string, date: string): Array<{ trip: TripRow; stops: StopTimeRow[] }> {
  const trips = store.tripsByShortName?.(number) ?? [];
  const m = memoOf(store);
  const active = (t: TripRow) => {
    const k = `${t.serviceId}|${date}`;
    let v = m.active.get(k);
    if (v === undefined) m.active.set(k, (v = store.isServiceActive(t.serviceId, date)));
    return v;
  };
  const op = (t: TripRow) => {
    let v = m.op.get(t.routeId);
    if (v === undefined) m.op.set(t.routeId, (v = operatorOf(region, t.routeId, store)?.id ?? null));
    return v;
  };
  return trips
    .filter((t) => active(t) && op(t) === opId)
    .map((trip) => ({ trip, stops: store.tripStopTimes(trip.tripId) }))
    .filter((v) => v.stops.length > 0)
    .sort((a, b) => b.stops.length - a.stops.length || (a.trip.tripId < b.trip.tripId ? -1 : 1));
}

/** Collect live entries per train. */
export function collectLive(
  store: StaticStore,
  inputs: OperatorLive[],
  twins = false,
  fresh: OverlayBuildOptions = {},
): { accs: Map<string, Acc>; unmatched: Map<string, { tu: number; vp: number }> } {
  const accs = new Map<string, Acc>();
  const unmatched = new Map<string, { tu: number; vp: number }>();
  const acc = (live: OperatorLive, number: string, date: string): Acc => {
    const key = `${live.op.id}|${number}|${date}`;
    let a = accs.get(key);
    if (!a) accs.set(key, (a = { live, number, date, tripIds: new Set(), delay: null, delayAtSeconds: null, cancelled: false, scheduledTrip: false, vps: [], skipped: new Set() }));
    return a;
  };
  for (const live of inputs) {
    const um = { tu: 0, vp: 0 };
    unmatched.set(live.op.id, um);
    if (live.tu?.coverage === "live") {
      const staleAfter = fresh.staleAfter?.(live.tu.feedId);
      for (const tu of live.tu.items) {
        // A trip's own update older than its feed's threshold is not live (as on boards and in the planner).
        if (tripUpdateTooOld(tu, staleAfter, fresh.now)) continue;
        const trip = tu.tripId ? store.getTrip(tu.tripId) : undefined;
        if (!trip?.shortName || !tu.startDate) {
          um.tu++;
          continue;
        }
        const a = acc(live, trip.shortName, tu.startDate);
        a.tripIds.add(trip.tripId);
        if (tu.matchedBy === "train-number") a.byNumber = true;
        if (tu.scheduleRelationship === "CANCELED") a.cancelled = true;
        else {
          a.scheduledTrip = true;
          for (const s of tu.stopTimeUpdates) if (s.scheduleRelationship === "SKIPPED" && s.stopId) a.skipped.add(s.stopId);
        }
        const stu = tu.stopTimeUpdates.find((s) => s.arrivalDelay !== null || s.departureDelay !== null);
        const d = tu.tripDelay ?? stu?.arrivalDelay ?? null;
        if (d !== null && (a.delay === null || Math.abs(d) > Math.abs(a.delay))) {
          a.delay = d;
          a.delayStopId = stu?.stopId ?? null;
          // Only trains with a twin compare observations (see makeView): look the stop up for those alone.
          a.delayAtSeconds = twins && stu?.stopSequence != null && store.trainTwins?.(trip.tripId).length
            ? (store.tripStopTimes(trip.tripId).find((s) => s.stopSequence === stu.stopSequence)?.arrivalSeconds ?? null)
            : null;
        }
      }
    }
    // Positions from a feed that is live, or only stale (kept and marked stale); never from one in doubt.
    const vpUsable = live.vp && (live.vp.coverage === "live" || live.vp.note.reason === "stale-feed");
    if (vpUsable) {
      // A position names the same run as the trip update for that trip id (whose day may have been corrected, see
      // normalize.ts dayShift): one train, not two.
      // Keyed by static and feed trip id: a run moved to the previous day may also have moved to that day's trip.
      const runDay = new Map(
        (live.tu?.coverage === "live" ? live.tu.items : []).flatMap((u) => (u.tripId && u.startDate ? [[u.tripId, u.startDate] as const, ...(u.rtTripId ? [[`rt:${u.rtTripId}`, u.startDate] as const] : [])] : [])),
      );
      for (const v of live.vp!.items) {
        if (v.lat === null || v.lon === null) continue;
        const trip = v.tripId ? store.getTrip(v.tripId) : undefined;
        if (!trip?.shortName || !v.startDate) {
          um.vp++;
          continue;
        }
        const a = acc(live, trip.shortName, runDay.get(trip.tripId) ?? runDay.get(`rt:${v.rtTripId}`) ?? v.startDate);
        a.tripIds.add(trip.tripId);
        a.vps.push(v);
      }
    }
  }
  return { accs, unmatched };
}

export interface ViewOptions {
  includeStops: boolean;
}

/** One train's view; `acc` null = no live entry for it (timetable only). */
export function makeView(
  region: RegionConfig,
  store: StaticStore,
  nowEpoch: number,
  live: OperatorLive,
  number: string,
  date: string,
  acc: (Pick<Acc, "delay" | "delayAtSeconds" | "cancelled" | "scheduledTrip" | "vps" | "tripIds"> & Partial<Pick<Acc, "skipped" | "delayStopId" | "byNumber">>) | null,
  opts: ViewOptions,
  /** Every train's live entries: lets a train without its own take its twin's (same physical train, other number). */
  all?: { accs: Map<string, Acc>; inputs: OperatorLive[] },
): TrainView | null {
  const tz = region.timezone;
  const trains = region.trains!;
  let variants = trainVariants(region, store, live.op.id, number, date);
  if (variants.length === 0 && acc) {
    variants = [...acc.tripIds]
      .map((id) => store.getTrip(id))
      .filter((t): t is TripRow => !!t)
      .map((trip) => ({ trip, stops: store.tripStopTimes(trip.tripId) }))
      .filter((v) => v.stops.length > 0);
  }
  // The trip the live data names is the train's run that day (one number can serve two runs).
  if (acc && acc.tripIds.size) {
    const named = variants.filter((v) => acc.tripIds.has(v.trip.tripId));
    if (named.length) {
      variants = [...named, ...variants.filter((v) => !named.includes(v) && sameRun(v.stops, named[0]!.stops))].sort((a, b) => b.stops.length - a.stops.length);
    }
  }
  const main = variants[0];
  if (!main) return null;
  const ep = (s: number) => serviceTimeToEpoch(date, s, tz);
  const twins = all ? twinTrains(region, store, variants, date, all.inputs) : [];
  const stopRows = main.stops;
  const first = stopRows[0]!;
  const last = stopRows[stopRows.length - 1]!;
  const tuLive = live.tu?.coverage === "live";
  const twinAcc = (t: (typeof twins)[number]) => all!.accs.get(`${t.live.op.id}|${t.number}|${date}`);
  const isCancelled = (a: Pick<Acc, "cancelled" | "scheduledTrip"> | null | undefined) => !!a && a.cancelled && !a.scheduledTrip;
  // One feed reports the train cancelled, its twin's feed reports it running (a live delay): two Renfe feeds about one
  // train disagree and neither says more (71874 on 2026-12-16: a bare LD cancellation, the Cercanías C5 on time with a
  // fresh position). Not picked: every tool says the cancellation is unclear and gives scheduled times (delayConflict).
  const twinLive = twins.map((t) => twinAcc(t)).filter((a): a is Acc => !!a && a.live.tu?.coverage === "live");
  const twinRunning = twinLive.find((a) => !isCancelled(a) && a.delay !== null);
  const ownCancelled = isCancelled(acc);
  const contested = ownCancelled ? twinRunning : tuLive && acc?.delay != null && twinLive.some(isCancelled) ? acc : undefined;
  const cancelled = ownCancelled && !contested;
  // A twin's live delay counts only while the twin's own part of the run is under way (it says nothing after it).
  // With both, the one observed further along the run is the newer (a tie goes to the preferred representation,
  // e.g. the Cercanías feed's); feeds can lag. A cancelled train takes none.
  type TwinAcc = { t: (typeof twins)[number]; a: ReturnType<typeof twinAcc> };
  const underWay = ({ t, a }: TwinAcc) =>
    !!a && !(a.cancelled && !a.scheduledTrip) &&
    nowEpoch >= ep(t.stops[0]!.departureSeconds) + (a.delay ?? 0) && nowEpoch <= ep(t.stops[t.stops.length - 1]!.arrivalSeconds) + (a.delay ?? 0);
  const twinNow = cancelled || contested
    ? undefined
    : twins
        .map((t) => ({ t, a: twinAcc(t) }))
        .filter((x) => underWay(x) && x.a!.live.tu?.coverage === "live" && x.a!.delay !== null)
        .sort((x, y) => (y.a!.delayAtSeconds ?? -Infinity) - (x.a!.delayAtSeconds ?? -Infinity) || Number(y.t.preferred) - Number(x.t.preferred))[0];
  const ownDelay = acc && tuLive && !contested ? acc.delay : null;
  const seen = (s: number | null | undefined) => s ?? -Infinity;
  const twinNewer = !!twinNow && (ownDelay === null || seen(twinNow.a!.delayAtSeconds) > seen(acc!.delayAtSeconds) || (seen(twinNow.a!.delayAtSeconds) === seen(acc!.delayAtSeconds) && twinNow.t.preferred));
  const feedDelay = twinNewer ? twinNow!.a!.delay : ownDelay;
  const d = feedDelay ?? 0;
  const firstDep = ep(first.departureSeconds) + d;
  const lastArr = ep(last.arrivalSeconds) + d;
  const state: TrainView["state"] = cancelled
    ? "cancelled"
    : nowEpoch < firstDep
      ? "not-started"
      : nowEpoch <= lastArr
        ? "running"
        : nowEpoch <= lastArr + trains.finishedGraceSeconds
          ? "arrived"
          : "finished";
  const route = store.getRoute(main.trip.routeId);
  const prod = productOf(live.cfg, route);
  const stopName = (id: string) => store.getStop(id)?.name ?? id;
  const notes: string[] = [];
  const noteCodes: TrainView["noteCodes"] = [];
  const note = (code: TrainNoteCode, text: string, n?: number) => {
    notes.push(text);
    noteCodes.push(n === undefined ? { code } : { code, n });
  };

  // Next stop: first stop not yet reached by timetable + delay; a fresh vehicle report naming a later
  // stop of this train moves it forward (the report says where the train is heading).
  const skipped = (!cancelled && acc?.skipped) || new Set<string>();
  // A stop the feed marks SKIPPED is never the next stop: the train does not call there.
  let nextIdx = stopRows.findIndex((s, i) => !skipped.has(s.stopId) && (i === 0 ? ep(s.departureSeconds) : ep(s.arrivalSeconds)) + d > nowEpoch);
  let nextSource: "timetable" | "vehicle-report" = "timetable";
  // Vehicle reports: the train's own, else a twin's while the twin's part of the run is under way.
  const twinVp = acc?.vps.length || cancelled
    ? undefined
    : [...(twinNow ? [twinNow] : []), ...twins.map((t) => ({ t, a: twinAcc(t) }))].find((x) => x.a?.vps.length && underWay(x));
  const vpLive = twinVp ? twinVp.a!.live : live;
  const vpTs = feedEpoch(vpLive.vp);
  const vps = acc?.vps.length ? acc.vps : (twinVp?.a!.vps ?? []);
  const primaryVp =
    vps.find((v) => v.stopId !== null && nextIdx >= 0 && v.stopId === stopRows[nextIdx]!.stopId) ??
    vps.find((v) => v.stopId !== null && stopRows.some((s) => s.stopId === v.stopId)) ??
    vps[0];
  const vpAge = primaryVp ? (primaryVp.timestamp ?? vpTs) : null;
  const ageSeconds = vpAge !== null ? Math.max(0, nowEpoch - vpAge) : null;
  const vpFresh = !!primaryVp && vpLive.vp?.coverage === "live" && ageSeconds !== null && ageSeconds <= trains.positionStaleAfterSeconds;
  // Doubt about the feed's delay (TrainView.delayConflict). The delay locates the train at the stop of the update
  // that gave it; Renfe Cercanías often repeats an old "on time at stop 2" long after the train left it.
  let conflict: TrainView["delayConflict"];
  let vpBehind = false;
  const obsStop = twinNewer ? twinNow!.a!.delayStopId : acc?.delayStopId;
  const obsIdx = obsStop ? stopRows.findIndex((s) => s.stopId === obsStop) : -1;
  // The update still predicts a stop the train should have reached (timetable + its delay) more than 15 min ago.
  const outdated = state === "running" && feedDelay !== null && obsIdx > 0 && nowEpoch - (ep(stopRows[obsIdx]!.arrivalSeconds) + d) > DELAY_CONFLICT_SECONDS;
  let vpJudged = false;
  if (state === "running" && vpFresh && primaryVp!.stopId) {
    const idx = stopRows.findIndex((s) => s.stopId === primaryVp!.stopId);
    // A fresh report on one of this train's stops, when it does not contradict the delay, confirms it.
    vpJudged = idx >= 0;
    // No stop left by timetable + delay (-1) is past the last one, not before the first.
    const ahead = nextIdx < 0 ? stopRows.length : nextIdx;
    if (idx > ahead && !skipped.has(stopRows[idx]!.stopId)) {
      nextIdx = idx;
      nextSource = "vehicle-report";
    } else if (feedDelay !== null && idx >= 0 && idx < ahead && nowEpoch - (ep(stopRows[idx]!.departureSeconds) + d) > DELAY_CONFLICT_SECONDS) {
      if (obsIdx > idx && !outdated) {
        // The delay was observed further along than the report: the report is the old one (e.g. a set still
        // reported at its origin while the other timetable's feed follows the train).
        vpBehind = true;
      } else {
        // The report and the delay cannot both be right: the delay is not used; the next stop is the reported one.
        const at = stopRows[idx]!;
        conflict = { reason: "position-behind", feedDelaySeconds: feedDelay, stopId: at.stopId, stopName: stopName(at.stopId), atLeastSeconds: nowEpoch - ep(at.departureSeconds) };
        nextIdx = idx;
        nextSource = "vehicle-report";
      }
    }
  }
  if (contested) {
    conflict = { reason: "cancel-conflict", feedDelaySeconds: contested.delay!, stopId: first.stopId, stopName: stopName(first.stopId), atLeastSeconds: null, ownFeedCancelled: ownCancelled };
  } else if (!conflict && outdated && !vpJudged) {
    const at = stopRows[obsIdx]!;
    conflict = { reason: "outdated-update", feedDelaySeconds: feedDelay!, stopId: at.stopId, stopName: stopName(at.stopId), atLeastSeconds: null, dueSecondsAgo: nowEpoch - (ep(at.arrivalSeconds) + d) };
  }
  // A leftover entry after the final arrival (+grace) says nothing live about the train.
  const delay = conflict || state === "finished" ? null : feedDelay;
  // A feed that is configured but not usable now (stale, failed, unresolvable) is NO LIVE DATA, as on stop_board.
  const feedDown = !!live.tu && live.tu.coverage !== "live" && !noLiveSource(live.tu.note.reason);
  const delayLabel: TrainLabel = delay !== null ? "LIVE" : tuLive || feedDown || twins.some((t) => t.live.tu?.coverage === "live") ? "NO LIVE DATA" : "SCHEDULED";
  const etaLabel: TrainLabel = delay !== null ? "LIVE ESTIMATE" : delayLabel;
  const nextStop =
    (state === "running" || state === "not-started") && nextIdx >= 0
      ? {
          stopId: stopRows[nextIdx]!.stopId,
          name: stopName(stopRows[nextIdx]!.stopId),
          scheduledArrival: localIso(ep(nextIdx === 0 ? stopRows[0]!.departureSeconds : stopRows[nextIdx]!.arrivalSeconds), tz),
          estimatedArrival: delay !== null ? localIso(ep(nextIdx === 0 ? stopRows[0]!.departureSeconds : stopRows[nextIdx]!.arrivalSeconds) + delay, tz) : null,
          label: etaLabel,
          source: nextSource,
        }
      : null;

  let position: TrainPosition | null = null;
  if (primaryVp && primaryVp.lat !== null && primaryVp.lon !== null) {
    const cls: PositionClass = vpFresh && !vpBehind && (state === "running" || state === "not-started") ? "reported" : "stale";
    position = {
      lat: primaryVp.lat,
      lon: primaryVp.lon,
      class: cls,
      label: cls === "reported" ? "LIVE" : "NO LIVE DATA",
      source: vpLive.cfg.positionSourceLabel,
      reportedAt: vpAge !== null ? localIso(vpAge, tz) : null,
      ageSeconds,
      reportedNextStopId: primaryVp.stopId,
      otherReports: vps
        .filter((v) => v !== primaryVp && v.lat !== null && v.lon !== null)
        .map((v) => ({ lat: v.lat!, lon: v.lon!, reportedNextStopId: v.stopId })),
    };
    if (cls === "stale") {
      if (vpBehind) note("position-behind", "The reported position is behind where the train's live delay places it (observed further along the run): not used as the current position.");
      else if (state === "running" || state === "not-started") {
        note("position-old", `The last position report is ${ageSeconds ?? "?"} s old${vpLive.vp?.coverage === "live" ? "" : " (the position feed is not live)"}: not a current position.`, ageSeconds ?? undefined);
      } else if (state === "cancelled") note("position-cancelled", "A position is still reported for this train, which the feed reports cancelled: not a current position of a running train.");
      else note("position-after-arrival", `The operator still reports a position, but the train is past its scheduled final arrival (${state}): not a current position.`);
    }
    if (cls === "reported" && state === "not-started") note("position-before-departure", "Reported before the scheduled departure (the train may be waiting at its origin).");
    if (position.otherReports.length) {
      note("several-positions", `The operator reports ${position.otherReports.length + 1} positions for this train number (coupled portions or segment variants); all are listed.`, position.otherReports.length + 1);
    }
  } else if (state === "running" && delay !== null) {
    position = interpolate(store, stopRows, ep, d, nowEpoch);
  }

  if (variants.length > 1) {
    note("variants", `This train runs as ${variants.length} timetable trips that day (segments of one run); the longest gives the stops, and one live update covers all of them.`, variants.length);
  }
  if (acc && state === "finished") note("leftover", "The operator's feed still lists this train after its scheduled arrival: a leftover entry, not live information.");
  if (skipped.size) note("skipped-stops", `The operator's feed says the train will not call at ${skipped.size} of its stops (marked skipped).`, skipped.size);
  if (conflict?.reason === "position-behind") {
    const m = Math.round(conflict.atLeastSeconds! / 60);
    note("delay-conflict", `The feed's delay (${Math.round(conflict.feedDelaySeconds / 60)} min) contradicts the train's reported position (${conflict.stopName}, which it should have left ${m} min ago): the delay is not used; if the position is right, the train is at least ${m} min late.`, m);
  } else if (conflict?.reason === "cancel-conflict") {
    note(
      "cancel-conflict",
      `The live feeds disagree: ${ownCancelled ? "this number's feed reports the train cancelled, its other number's feed reports it running" : "this number's feed reports the train running, its other number's feed reports it cancelled"} (the same train). Whether it runs is unclear: times are scheduled, not known to be on time.`,
    );
  } else if (conflict) {
    const m = Math.round(conflict.dueSecondsAgo! / 60);
    note("delay-outdated", `The feed's delay (${Math.round(conflict.feedDelaySeconds / 60)} min) comes with a prediction for ${conflict.stopName} that is ${m} min in the past: it is out of date and not used.`, m);
  }
  if (acc?.byNumber) note("older-timetable", "Timetable times from the previous daily timetable file (the live feed matched this train by number): they may have changed.");
  if (delay !== null) note("estimates", "Arrival estimates are the timetable plus the train's current delay (LIVE ESTIMATE), not operator predictions per station.");
  if ((delay !== null && delay !== ownDelay) || (twinVp && position && position.class !== "estimated")) {
    note("twin-live", "Live data from the same train under its other number (another timetable).");
  }

  const view: TrainView = {
    key: `${live.op.id}|${number}|${date}`,
    operatorId: live.op.id,
    operatorName: live.op.name,
    trainNumber: number,
    serviceDate: date,
    ...prod,
    origin: { stopId: first.stopId, name: stopName(first.stopId), scheduledDeparture: localIso(ep(first.departureSeconds), tz) },
    destination: { stopId: last.stopId, name: stopName(last.stopId), scheduledArrival: localIso(ep(last.arrivalSeconds), tz) },
    variants: variants.map((v, i) => ({
      tripId: v.trip.tripId,
      from: stopName(v.stops[0]!.stopId),
      to: stopName(v.stops[v.stops.length - 1]!.stopId),
      main: i === 0,
    })),
    state,
    delaySeconds: delay,
    delayLabel,
    nextStop,
    position,
    ...(conflict ? { delayConflict: conflict } : {}),
    ...(acc?.byNumber ? { timetableFromPreviousFile: true as const } : {}),
    notes,
    noteCodes,
  };
  if (twins.length) {
    view.alsoRunsAs = twins.map((t) => {
      const p = productOf(t.live.cfg, store.getRoute(t.trip.routeId));
      const a = twinAcc(t);
      const aLive = a?.live.tu?.coverage === "live";
      return {
        operatorId: t.live.op.id,
        trainNumber: t.number,
        product: p.product,
        line: p.line,
        from: stopName(t.stops[0]!.stopId),
        to: stopName(t.stops[t.stops.length - 1]!.stopId),
        cancelled: !!a && aLive && a.cancelled && !a.scheduledTrip,
        delaySeconds: a && aLive ? a.delay : null,
      };
    });
  }
  if (opts.includeStops) {
    view.stops = stopRows.map((s, i): TrainStopView => {
      const stop = store.getStop(s.stopId);
      const arr = i === 0 ? null : ep(s.arrivalSeconds);
      const dep = i === stopRows.length - 1 ? null : ep(s.departureSeconds);
      return {
        stopId: s.stopId,
        name: stop?.name ?? s.stopId,
        lat: stop?.lat ?? null,
        lon: stop?.lon ?? null,
        scheduledArrival: arr !== null ? localIso(arr, tz) : null,
        scheduledDeparture: dep !== null ? localIso(dep, tz) : null,
        // No estimate where the train will not call.
        estimatedArrival: arr !== null && delay !== null && !skipped.has(s.stopId) ? localIso(arr + delay, tz) : null,
        estimatedDeparture: dep !== null && delay !== null && !skipped.has(s.stopId) ? localIso(dep + delay, tz) : null,
        passed: state === "arrived" || state === "finished" || (nextIdx >= 0 ? i < nextIdx : state !== "not-started"),
        ...(skipped.has(s.stopId) ? { skipped: true as const } : {}),
        ...(dep !== null && s.pickupType ? { boarding: STOP_SERVICE[s.pickupType] } : {}),
        ...(arr !== null && s.dropOffType ? { alighting: STOP_SERVICE[s.dropOffType] } : {}),
      };
    });
  }
  return view;
}

const STOP_SERVICE: Record<number, StopService> = { 1: "none", 2: "phone-agency", 3: "tell-driver" };

/** Two trips are segments of one run when they share a stop at the same scheduled time. */
function sameRun(a: StopTimeRow[], b: StopTimeRow[]): boolean {
  const times = new Map(a.map((s) => [s.stopId, s.departureSeconds]));
  return b.some((s) => times.get(s.stopId) === s.departureSeconds);
}

/**
 * Twins of a train's trips running that day (StaticFeedConfig.trainIdentity): one entry per other numbered train
 * of a train operator, its longest trip.
 */
function twinTrains(
  region: RegionConfig,
  store: StaticStore,
  variants: Array<{ trip: TripRow }>,
  date: string,
  inputs: OperatorLive[],
): Array<{ live: OperatorLive; number: string; trip: TripRow; stops: StopTimeRow[]; preferred: boolean }> {
  if (!store.trainTwins || !region.staticFeeds.some((f) => f.trainIdentity)) return [];
  const own = new Set(variants.map((v) => v.trip.tripId));
  const m = memoOf(store);
  const best = new Map<string, { live: OperatorLive; number: string; trip: TripRow; stops: StopTimeRow[]; preferred: boolean }>();
  for (const v of variants) {
    for (const w of store.trainTwins(v.trip.tripId)) {
      if (own.has(w.tripId)) continue;
      const trip = store.getTrip(w.tripId);
      if (!trip?.shortName) continue;
      const k = `${trip.serviceId}|${date}`;
      let active = m.active.get(k);
      if (active === undefined) m.active.set(k, (active = store.isServiceActive(trip.serviceId, date)));
      if (!active) continue;
      const opId = operatorOf(region, trip.routeId, store)?.id;
      const live = inputs.find((i) => i.op.id === opId);
      if (!live) continue;
      const stops = store.tripStopTimes(trip.tripId);
      const key = `${live.op.id}|${trip.shortName}`;
      const prev = best.get(key);
      if (stops.length && (!prev || stops.length > prev.stops.length)) best.set(key, { live, number: trip.shortName, trip, stops, preferred: w.preferred });
    }
  }
  return [...best.values()].sort((a, b) => (a.trip.tripId < b.trip.tripId ? -1 : 1));
}

/** Position between the last station left and the next one, from timetable + delay (straight line). */
function interpolate(store: StaticStore, rows: StopTimeRow[], ep: (s: number) => number, d: number, now: number): TrainPosition | null {
  for (let i = 0; i < rows.length; i++) {
    const a = ep(rows[i]!.arrivalSeconds) + d;
    const dep = ep(rows[i]!.departureSeconds) + d;
    const here = store.getStop(rows[i]!.stopId);
    if (!here || !Number.isFinite(here.lat)) return null;
    if (now >= a && now <= dep) return estimated(here.lat, here.lon, `at ${here.name} per timetable + live delay`);
    const nxt = rows[i + 1];
    if (!nxt) break;
    const na = ep(nxt.arrivalSeconds) + d;
    if (now > dep && now < na) {
      const there = store.getStop(nxt.stopId);
      if (!there || !Number.isFinite(there.lat)) return null;
      const f = (now - dep) / Math.max(1, na - dep);
      return estimated(here.lat + (there.lat - here.lat) * f, here.lon + (there.lon - here.lon) * f, `between ${here.name} and ${there.name} per timetable + live delay (straight line)`);
    }
  }
  return null;
}

function estimated(lat: number, lon: number, how: string): TrainPosition {
  return {
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    class: "estimated",
    label: "LIVE ESTIMATE",
    source: `LIVE ESTIMATE: ${how}; no vehicle report`,
    reportedAt: null,
    ageSeconds: null,
    reportedNextStopId: null,
    otherReports: [],
  };
}

/**
 * One view per physical train: of two views that are twins on the same day, the one whose run has more stops
 * stays (on a tie, the preferred representation, e.g. the Cercanías trip); it names the other in alsoRunsAs and
 * reads its live data when it has none of its own.
 */
export function dropTwinViews(store: StaticStore, trains: TrainView[]): void {
  const byKey = new Map(trains.map((v) => [v.key, v]));
  const size = (v: TrainView) => store.tripStopTimes(v.variants.find((x) => x.main)!.tripId).length;
  const preferredOver = (v: TrainView, w: TrainView) =>
    v.variants.some((x) => store.trainTwins?.(x.tripId).some((t) => t.preferred === false && w.variants.some((y) => y.tripId === t.tripId)));
  const drop = new Set<TrainView>();
  for (const v of trains) {
    for (const t of v.alsoRunsAs ?? []) {
      const w = byKey.get(`${t.operatorId}|${t.trainNumber}|${v.serviceDate}`);
      if (!w || drop.has(w) || drop.has(v)) continue;
      const keepV = size(v) > size(w) || (size(v) === size(w) && preferredOver(v, w));
      drop.add(keepV ? w : v);
    }
  }
  if (drop.size) trains.splice(0, trains.length, ...trains.filter((v) => !drop.has(v)));
}

/** Every train with a live entry, plus per-operator feed status. */
export function buildTrains(
  region: RegionConfig,
  store: StaticStore,
  nowEpoch: number,
  inputs: OperatorLive[],
  opts: ViewOptions = { includeStops: false },
): { trains: TrainView[]; feeds: TrainFeedStatus[]; doubts: DelayDoubts } {
  const { accs, unmatched } = collectLive(store, inputs, region.staticFeeds.some((f) => f.trainIdentity), freshness(region, nowEpoch));
  const trains: TrainView[] = [];
  const leftovers = new Map<string, number>();
  for (const a of accs.values()) {
    const v = makeView(region, store, nowEpoch, a.live, a.number, a.date, a, opts, { accs, inputs });
    if (!v) {
      unmatched.get(a.live.op.id)!.tu++;
      continue;
    }
    if (v.state === "finished") leftovers.set(a.live.op.id, (leftovers.get(a.live.op.id) ?? 0) + 1);
    trains.push(v);
  }
  dropTwinViews(store, trains);
  const doubts = delayDoubtsOf(store, trains);
  trains.sort((x, y) => (x.trainNumber < y.trainNumber ? -1 : x.trainNumber > y.trainNumber ? 1 : x.serviceDate < y.serviceDate ? -1 : 1));
  const feeds: TrainFeedStatus[] = inputs.map((l) => ({
    operatorId: l.op.id,
    tripUpdates: l.tu?.note ?? { coverage: "no-data", reason: "no-feed", detail: `${l.op.name} has no trip-update feed.` },
    vehiclePositions: l.vp?.note ?? { coverage: "no-data", reason: "no-feed", detail: `${l.op.name} has no vehicle-position feed.` },
    provenance: [l.tu?.provenance, l.vp?.provenance].filter((p): p is NonNullable<typeof p> => !!p),
    corrections: [...(l.tu?.corrections ?? []), ...(l.vp?.corrections ?? [])],
    unmatchedTripUpdates: unmatched.get(l.op.id)?.tu ?? 0,
    unmatchedVehiclePositions: unmatched.get(l.op.id)?.vp ?? 0,
    leftoverEntries: leftovers.get(l.op.id) ?? 0,
  }));
  return { trains, feeds, doubts };
}

/** Trips (tripId|serviceDate) whose live delay train_status does not use, with why (TrainView.delayConflict). */
export type DelayDoubts = ReadonlyMap<string, NonNullable<TrainView["delayConflict"]>>;

/**
 * The trips of every train train_status shows with a contradicted delay, and its twins' trips (one physical train,
 * one verdict). Boards and the planner leave those delays out (realtime/overlay.ts withDelayDoubts), so no tool
 * shows a delay train_status rejects.
 */
function delayDoubtsOf(store: StaticStore, views: TrainView[]): DelayDoubts {
  const out = new Map<string, NonNullable<TrainView["delayConflict"]>>();
  for (const v of views) {
    if (!v.delayConflict) continue;
    for (const x of v.variants) {
      out.set(`${x.tripId}|${v.serviceDate}`, v.delayConflict);
      for (const w of store.trainTwins?.(x.tripId) ?? []) out.set(`${w.tripId}|${v.serviceDate}`, v.delayConflict);
    }
  }
  return out;
}
