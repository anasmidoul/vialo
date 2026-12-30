/**
 * Departure board: scheduled departures from the static store, overlaid with live data only where
 * a live source says something about THAT trip at THAT stop. Everything else stays scheduled-only,
 * with the reason. Delays are never defaulted; stale/degraded snapshots never produce live rows.
 */
import type { OperatorConfig } from "../config/types.js";
import { addDays, serviceDayStartEpoch, serviceTimeToEpoch, toLocal } from "../core/time.js";
import type { RealtimeProvenance } from "../core/types.js";
import type { RtSnapshot, RtStopArrival, RtStopTimeUpdate, RtTripUpdate } from "../realtime/types.js";
import type { RouteRow, ScheduledDeparture, StopRow, StopTimeRow } from "../store/types.js";
import { quoteAlert } from "../realtime/alert-text.js";
import { outdatedFor, predictedAt } from "../realtime/carry.js";
import { namesNothing, operatorAlerts } from "./alerts.js";
import { RequestContext, feedInfo } from "./context.js";
import type { BoardRow, DataStatus, DepartureStatus, LiveStopArrival, OperatorAlerts, OperatorCoverage, StopAlert, StopBoardResult, StopsDeps, WalkTo } from "./types.js";
import { boardPhrases, type BoardPhrases } from "./phrases.js";
import { reportsTimetableGaps, timetableGapsAt, type ThinServiceNote, type TimetableGapNote } from "../store/gaps.js";
import { UNCONFIGURED, expiredFor, fmtDelay, isReplay, lineFilterOf, localTime, modeOf, operatorOf, publisher, samePole, shortOp, sortLines, stopFamily, stopOperatorIds, thinServiceNotes, unconfiguredName } from "./util.js";

/** Look back this far so delayed trains scheduled shortly before `now` still show. */
const LOOKBACK_S = 30 * 60;

export { CARRIED_UPDATE_MAX_AGE_SECONDS } from "../realtime/carry.js";
const MAX_ARRIVAL_CODES = 3;
/** Alerts briefed per group in the summary; every alert stays in alerts[] in full. */
const ALERT_BRIEF_MAX = 2;

const pct = (r: number) => `${Math.round(r * 100)}%`;

/** Live source state of one operator for this board. */
interface OperatorLive {
  op: OperatorConfig;
  feeds: OperatorCoverage["feeds"];
  /** Live, resolved TripUpdates keyed by tripId|serviceDate (only when the snapshot is live). */
  trips: Map<string, RtTripUpdate> | null;
  /** Why rows without live data are not live (operator-level part). */
  fallback: { code: string; text: string };
  liveArrivals: LiveStopArrival[];
  /** Stop-level sources only: provenance of the oldest live snapshot behind liveArrivals (for the summary's age). */
  liveProvenance?: RealtimeProvenance | null;
  /**
   * Stop-level sources only: per platform stop id, why a timetable row of a line WITHOUT a live
   * prediction there stays scheduled (its code was not covered or not requested, or the source had
   * nothing for that line). Rows of a line that does have a live prediction point at the live list.
   */
  stopLevel?: { liveKeys: Set<string>; requested: Set<string>; notRequested: { code: string; text: string }; perStop: Map<string, { code: string; text: string }> };
}

/** `stopId|line`: the key a stop-level live prediction and a timetable row share. */
const lineKey = (stopId: string, line: string | null) => `${stopId}|${line ?? ""}`;

/** Whether one of the operator's stop-arrivals feeds covers this stop id (the service's own feed choice). */
function arrivalFeedCovers(region: StopsDeps["region"], op: OperatorConfig, stopId: string): boolean {
  return region.realtimeFeeds.some(
    (f) => f.kind === "stop-arrivals" && op.realtimeFeedIds.includes(f.id) && (!f.stopIdPrefixes || f.stopIdPrefixes.some((p) => stopId.startsWith(p))),
  );
}

export interface BoardCore {
  rows: BoardRow[];
  liveArrivals: LiveStopArrival[];
  operators: Map<string, OperatorLive>;
  routes: Map<string, RouteRow>;
}

function liveShareReason(ctx: RequestContext, op: OperatorConfig, routeType: number): string {
  const b = ctx.status(op.id).baseline;
  const share = b?.liveShareByRouteType?.[String(routeType)] ?? b?.liveShareOfRunningService;
  const measured =
    share && share.rate !== null
      ? `${op.name} publishes live updates for ~${pct(share.rate)} of running ${modeOf(routeType)} trips (measured ${b?.measuredAt?.slice(0, 10)}, ${share.withUpdate}/${share.running}); `
      : `${op.name}'s live feed `;
  return `${measured}none for this trip — no live information, not known to be on time.`;
}

async function operatorLive(ctx: RequestContext, op: OperatorConfig, family: StopRow[], routes: RouteRow[]): Promise<OperatorLive> {
  const base = { op, feeds: [] as OperatorCoverage["feeds"], trips: null, liveArrivals: [] as LiveStopArrival[] };
  const tz = ctx.deps.region.timezone;
  // An empty prefix ("") is a valid un-prefixed join; only null means "trips unresolvable" (as in the resolver).
  if (op.resolution && op.resolution.tripIdPrefix !== null) {
    const snap = await ctx.tripUpdates(op.id);
    const info = feedInfo(snap, "trip-updates");
    if (snap.coverage !== "live") {
      return { ...base, feeds: [info], fallback: { code: snap.note.reason ?? snap.coverage, text: `Live data not usable: ${snap.note.detail}` } };
    }
    const trips = new Map<string, RtTripUpdate>();
    for (const t of snap.items) if (t.tripId && t.startDate) trips.set(`${t.tripId}|${t.startDate}`, t);
    return { ...base, feeds: [info], trips, fallback: { code: "no-update-for-trip", text: "" } };
  }
  // Row reasons below stay short: they repeat on every row. The operator's general notes (noRealtimeReason)
  // are in coverage_report, not on each row.
  if (op.resolution?.stopMatchByCode) {
    // One request per (code, stop): an operator may run several stop-level feeds whose stop codes overlap
    // (the feed is chosen by stop id); identical (feed, code) answers are only counted once below.
    const pairs = new Map<string, { code: string; stopId: string }>();
    for (const s of family) {
      if (s.stopCode && stopOperatorIds(ctx.deps.region, ctx.deps.store, s).has(op.id)) pairs.set(s.stopId, { code: s.stopCode, stopId: s.stopId });
    }
    if (pairs.size === 0) {
      return { ...base, fallback: { code: "no-stop-code", text: `This stop has no code for ${op.name}'s stop-level live source; its times are scheduled, not known to be on time.` } };
    }
    const familyIds = new Set(family.map((s) => s.stopId));
    const lineNames = new Set(routes.filter((r) => operatorOf(ctx.deps.region, r.routeId, ctx.deps.store)?.id === op.id).map((r) => r.shortName));
    // Codes no feed covers (a parent station's or an entrance's own code) are dropped BEFORE the cap, so
    // they never take a request slot from a platform a feed does cover.
    const all = [...pairs.values()];
    const coverable = all.filter((p) => arrivalFeedCovers(ctx.deps.region, op, p.stopId));
    const toFetch = (coverable.length > 0 ? coverable : all).slice(0, MAX_ARRIVAL_CODES);
    const requested = new Set(toFetch.map((p) => p.stopId));
    const skipped = coverable.filter((p) => !requested.has(p.stopId));
    const fetched = await Promise.all(toFetch.map(async (p) => ({ p, s: await ctx.stopArrivals(op.id, p.code, p.stopId) })));
    const seen = new Set<string>();
    const snaps: Array<RtSnapshot<RtStopArrival>> = [];
    // A stop no feed covers says nothing about the stops a feed does cover.
    const covered = fetched.filter((f) => f.s.note.reason !== "no-feed-for-stop");
    for (const { p, s } of covered.length > 0 ? covered : fetched.slice(0, 1)) {
      const key = `${s.feedId}|${p.code}`;
      if (seen.has(key)) continue;
      seen.add(key);
      snaps.push(s);
    }
    const feeds = snaps.map((s) => feedInfo(s, "stop-arrivals"));
    const live: LiveStopArrival[] = [];
    let liveProvenance: RealtimeProvenance | null = null;
    let unmatched = 0;
    for (const s of snaps) {
      if (s.coverage !== "live") continue;
      for (const a of s.items) {
        // Only predictions that provably belong to this stop and one of its lines.
        if (!a.stopId || !familyIds.has(a.stopId) || !lineNames.has(a.routeShortName)) {
          unmatched++;
          continue;
        }
        const t = a.predictedArrival !== null ? localTime(a.predictedArrival, tz) : null;
        live.push({
          operatorId: op.id,
          stopCode: a.sourceStopKey,
          stopId: a.stopId,
          routeShortName: a.routeShortName,
          destination: a.destination,
          predictedTime: t?.iso ?? null,
          predictedLocal: t?.hhmm ?? null,
          secondsToArrival: a.secondsToArrival,
          predictedArrivalSource: a.predictedArrivalSource,
          status: "live",
          dataStatus: "EN TIEMPO REAL",
          note: `Stop-level prediction (${s.provenance?.source ?? s.feedId}); not matched to a timetable trip. ${s.note.detail}`,
          sourceShapeUnverified: s.note.reason === "unverified-source-shape",
        });
        if (s.provenance && (!liveProvenance || s.provenance.fetchedAt < liveProvenance.fetchedAt)) liveProvenance = s.provenance;
      }
    }
    live.sort((a, b) => (a.secondsToArrival ?? Infinity) - (b.secondsToArrival ?? Infinity));
    const noPrediction = {
      code: "no-matching-live-predictions",
      text: `The live source returned no prediction for this line here${unmatched ? ` (${unmatched} prediction(s) could not be tied to this stop/line and are not shown)` : ""}; its times are scheduled, not known to be on time.`,
    };
    const why = (x: RtSnapshot<RtStopArrival>) =>
      x.coverage === "live" ? noPrediction : { code: x.note.reason ?? "no-live-data", text: `No live data: ${x.note.detail}` };
    // Each platform's own answer explains its rows: one platform's failure says nothing about another's.
    const perStop = new Map(fetched.map(({ p, s }) => [p.stopId, why(s)]));
    const failed = snaps.find((s) => s.coverage !== "live");
    const fallback = failed ? why(failed) : noPrediction;
    const stopLevel = {
      liveKeys: new Set(live.map((a) => lineKey(a.stopId!, a.routeShortName))),
      requested,
      notRequested: {
        code: "live-not-requested",
        text: `Not checked live: at most ${MAX_ARRIVAL_CODES} stop codes are requested per board${skipped.length ? ` (not requested: ${skipped.map((p) => p.code).join(", ")})` : ""}.`,
      },
      perStop,
    };
    return { ...base, feeds, liveArrivals: live, liveProvenance, fallback, stopLevel };
  }
  return { ...base, fallback: { code: "operator-has-no-realtime", text: op.noRealtimeReason ?? `${op.name} has no real-time source.` } };
}

/** Name + id of a platform stop, for "platform changed" text. */
function platformName(ctx: RequestContext, stopId: string | null): string {
  if (!stopId) return "another platform";
  const s = ctx.deps.store.getStop(stopId);
  return s ? `${s.name} [${stopId}]` : stopId;
}

type Classified = Pick<BoardRow, "status" | "reasonCode" | "statusReason" | "delaySeconds" | "delaySource" | "propagatedFrom"> & {
  liveEpoch: number | null;
  /** Predicted platform stop id when the feed moved the departure to another platform of the station. */
  newPlatform?: string | null;
  /** carried-update-outdated only: listed until this time (timetable + last reported delay); never a predicted time. */
  listedUntil?: number;
};

const serves = (u: RtStopTimeUpdate) => u.scheduleRelationship === "SCHEDULED" || u.scheduleRelationship === "UNSCHEDULED";
const delayOf = (u: RtStopTimeUpdate) => u.departureDelay ?? u.arrivalDelay;

function classify(ctx: RequestContext, ol: OperatorLive | undefined, d: ScheduledDeparture, schedEpoch: number, routeType: number, line: string | null, now: number): Classified {
  const none = { delaySeconds: null, delaySource: null, propagatedFrom: null, liveEpoch: null } as const;
  if (!ol) {
    return { ...none, status: "scheduled-only", reasonCode: "unknown-operator", statusReason: "Scheduled only — no live data source for this operator (its agency is not configured for real-time data)." };
  }
  const sl = ol.stopLevel;
  if (sl) {
    // Stop-level source: the row stays scheduled; it points at the live list only when THIS line has a
    // live prediction at THIS platform, otherwise it says why this line has none.
    if (sl.liveKeys.has(lineKey(d.stopId, line))) {
      return {
        ...none,
        status: "scheduled-only",
        reasonCode: "live-listed-separately",
        statusReason: "Scheduled time. A live stop-level prediction for this line here is listed separately (liveArrivals); it cannot be matched one-to-one with timetable trips.",
      };
    }
    if (!sl.requested.has(d.stopId) && arrivalFeedCovers(ctx.deps.region, ol.op, d.stopId)) {
      return { ...none, status: "scheduled-only", reasonCode: sl.notRequested.code, statusReason: `Scheduled only. ${sl.notRequested.text}` };
    }
    const f = sl.perStop.get(d.stopId) ?? ol.fallback;
    return { ...none, status: "scheduled-only", reasonCode: f.code, statusReason: `Scheduled only. ${f.text}` };
  }
  const tu = ol.trips?.get(`${d.tripId}|${d.serviceDate}`);
  if (!ol.trips || !tu) {
    const text = ol.trips ? liveShareReason(ctx, ol.op, routeType) : ol.fallback.text;
    return { ...none, status: "scheduled-only", reasonCode: ol.fallback.code, statusReason: text };
  }
  if (tu.scheduleRelationship === "CANCELED" || tu.scheduleRelationship === "DELETED") {
    return { ...none, status: "canceled", reasonCode: "trip-canceled", statusReason: `${ol.op.name}'s live feed reports this trip as canceled.` };
  }
  // A fresh feed can carry an old update for one trip: the prediction's own age decides, not the feed's.
  const staleAfter = ctx.deps.region.realtimeFeeds.find((f) => f.kind === "trip-updates" && ol.op.realtimeFeedIds.includes(f.id))?.staleAfterSeconds;
  if (tu.timestamp !== null && staleAfter !== undefined && now - tu.timestamp > staleAfter) {
    return {
      ...none,
      status: "scheduled-only",
      reasonCode: "trip-update-stale",
      statusReason: `${ol.op.name}'s feed is current, but its last update for this trip is ${Math.round((now - tu.timestamp) / 60)} min old: not used as live.`,
    };
  }
  const stus = tu.stopTimeUpdates;
  // Without a stop_sequence, a stop-id match is only trusted when the trip visits that stop once
  // (the resolver's own rule): on loops (e.g. Portbou twice) the delay could land on the wrong visit.
  const exact = stus.find((u) =>
    u.stopSequence !== null
      ? u.stopSequence === d.stopSequence
      : u.stopId === d.stopId && ctx.deps.store.tripStopTimes(d.tripId).filter((st) => st.stopId === d.stopId).length === 1,
  );
  if (exact) {
    if (exact.scheduleRelationship === "SKIPPED") {
      return { ...none, status: "canceled-at-this-stop", reasonCode: "stop-skipped", statusReason: `${ol.op.name}'s live feed reports this trip will not stop here.` };
    }
    // Departure board: use a published DEPARTURE time; otherwise carry the delay onto the scheduled
    // departure. An arrival timestamp is never used as a departure time (dwell would be lost).
    const delay = serves(exact) ? delayOf(exact) : null;
    const depTime = serves(exact) ? exact.departureTime : null;
    if (depTime !== null || delay !== null) {
      const fromArrival = depTime === null && exact.departureDelay === null;
      return {
        status: "live",
        reasonCode: fromArrival ? "arrival-prediction-applied" : null,
        statusReason: `${exact.platformChanged ? `Platform changed: now ${platformName(ctx, exact.stopId)}. ` : ""}Live prediction for this trip at this stop (${exact.delaySource === "derived-from-schedule" ? "delay derived: predicted − scheduled" : "delay from the feed"}${fromArrival ? ", from arrival prediction applied to the scheduled departure" : ""}).`,
        delaySeconds: delay,
        delaySource: exact.delaySource,
        propagatedFrom: null,
        liveEpoch: depTime ?? schedEpoch + delay!,
        newPlatform: exact.platformChanged ? exact.stopId : null,
      };
    }
    return { ...none, status: "scheduled-only", reasonCode: "no-prediction-at-stop", statusReason: `${ol.op.name}'s feed lists this stop without a prediction.` };
  }
  const earlier = stus
    .filter((u) => u.stopSequence !== null && u.stopSequence < d.stopSequence && serves(u) && delayOf(u) !== null)
    .sort((a, b) => b.stopSequence! - a.stopSequence!)[0];
  // An outdated stop update is not replaced by the trip-level delay: Renfe sends both in the same report.
  const passedAgo = earlier ? outdatedFor(now, predictedAt(ctx.deps.store, ctx.deps.region.timezone, d.tripId, d.serviceDate, earlier), tu.timestamp) : 0;
  if (passedAgo > 0) {
    // The old delay only keeps a late train listed past its timetable time; it is never shown as a time or a delay.
    const lastDelay = delayOf(earlier!)!;
    return {
      ...none,
      status: "scheduled-only",
      reasonCode: "carried-update-outdated",
      statusReason: `${ol.op.name}'s feed still reports this trip at an earlier stop (sequence ${earlier!.stopSequence}) whose predicted time was ${Math.round(passedAgo / 60)} min ago: an outdated update, not carried forward as live.${lastDelay > 0 && schedEpoch < now ? " Its timetable time has passed; it stays listed while it may still be running late." : ""}`,
      ...(lastDelay > 0 ? { listedUntil: schedEpoch + lastDelay } : {}),
    };
  }
  const carried = earlier ? delayOf(earlier)! : tu.tripDelay;
  if (carried !== null) {
    return {
      status: "live-propagated",
      reasonCode: "delay-propagated",
      statusReason: earlier
        ? `Estimate: delay of ${fmtDelay(carried)} reported at an earlier stop (sequence ${earlier.stopSequence}${earlier.departureDelay === null ? ", from arrival prediction" : ""}) carried forward; no prediction for this stop itself.`
        : `Estimate: the feed's trip-level delay (${fmtDelay(carried)}) applied to the timetable.`,
      delaySeconds: carried,
      delaySource: earlier ? earlier.delaySource : "feed-trip-delay",
      propagatedFrom: earlier ? { stopId: earlier.stopId, stopSequence: earlier.stopSequence } : null,
      liveEpoch: schedEpoch + carried,
    };
  }
  return {
    ...none,
    status: "scheduled-only",
    reasonCode: "update-for-later-stops-only",
    statusReason: `${ol.op.name}'s feed has an update for this trip only at later stops; no live information for this stop.`,
  };
}

/** Row reasons meaning "no live source for this operator is in use here" (HORARIO); any other non-live reason is SIN DATOS EN TIEMPO REAL. */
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

export function dataStatusOf(status: DepartureStatus, reasonCode: string | null): DataStatus {
  if (status === "live" || status === "canceled" || status === "canceled-at-this-stop") return "EN TIEMPO REAL";
  if (status === "live-propagated") return "ESTIMACIÓN EN VIVO";
  return reasonCode !== null && Object.hasOwn(NO_LIVE_SOURCE, reasonCode) ? "HORARIO" : "SIN DATOS EN TIEMPO REAL";
}

/** Case, accents and punctuation folded, for matching a `towards` place against stop names. */
const fold = (x: string) => ` ${x.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;

/** Optional board filters: an exact line (24 never matches N24) and a later stop of the trip (id or name). */
export interface BoardFilter {
  line?: string;
  towards?: string;
}

/** Shared by stopBoard and nearby. `family` = the stop plus its platforms. */
export async function boardCore(
  ctx: RequestContext,
  family: StopRow[],
  now: number,
  windowMinutes: number,
  limit: number,
  filter: BoardFilter = {},
): Promise<BoardCore> {
  const { store, region } = ctx.deps;
  const tz = region.timezone;
  const ids = family.map((s) => s.stopId);
  const routes = new Map(store.routesServingStops(ids).map((r) => [r.routeId, r]));
  // Window in service-day seconds, measured from the same anchor serviceTimeToEpoch uses (noon − 12 h),
  // so it stays aligned with departure times on DST-change days (wall-clock seconds would be 1 h off).
  const { date } = toLocal(now, tz);
  const sinceStart = (sd: string) => now - serviceDayStartEpoch(sd, tz);
  const seconds = sinceStart(date);
  const to = seconds + windowMinutes * 60;
  const queries: Array<[string, number, number]> = [[date, seconds - LOOKBACK_S, to]];
  if (to > 86_400) {
    const next = addDays(date, 1);
    const s2 = sinceStart(next);
    queries.push([next, Math.max(0, s2 - LOOKBACK_S), s2 + windowMinutes * 60]);
  }
  const seen = new Set<string>();
  const sched: Array<{ d: ScheduledDeparture; epoch: number }> = [];
  for (const [qd, from, until] of queries) {
    for (const d of store.departuresAtStops(ids, qd, from, until, 400)) {
      const k = `${d.tripId}|${d.serviceDate}|${d.stopSequence}`;
      if (d.isLastStop || seen.has(k)) continue;
      seen.add(k);
      // departuresAtStops returns seconds relative to the QUERY date (previous-day trips shifted).
      sched.push({ d, epoch: serviceTimeToEpoch(qd, d.departureSeconds, tz) });
    }
  }

  const opIds = new Set<string>();
  for (const r of routes.values()) {
    const op = operatorOf(region, r.routeId, store) ?? operatorOf(region, ids[0]!, store);
    if (op) opIds.add(op.id);
  }
  const operators = new Map<string, OperatorLive>();
  await Promise.all(
    region.operators
      .filter((o) => opIds.has(o.id))
      .map(async (o) => operators.set(o.id, await operatorLive(ctx, o, family, [...routes.values()]))),
  );

  const end = now + windowMinutes * 60;
  const takesLine = filter.line?.trim() ? lineFilterOf(store, filter.line) : null;
  const wantPlace = filter.towards?.trim() ? fold(filter.towards) : null;
  /** A trip can set riders down at one record of a place and end at another (Terrassa bus station, M5): the call where they can alight within a minute's walk. */
  const besideOf = (stopId: string, calls: StopTimeRow[]): StopTimeRow | undefined => {
    const near = new Set(store.footpathsFrom(store.stopIndexOf(stopId)!).filter((f) => f.seconds <= 60).map((f) => store.stopIdOf(f.toStop)));
    return calls.find((c) => !c.noAlighting && near.has(c.stopId));
  };
  /** The first later stop of the trip where riders can alight that is `towards` (its id, its station's id, or a name containing it). */
  const viaOf = (d: ScheduledDeparture): BoardRow["via"] | null => {
    const later = store.tripStopTimes(d.tripId).filter((st) => st.stopSequence > d.stopSequence);
    for (const st of later) {
      const s = store.getStop(st.stopId);
      if (!s) continue;
      if (st.stopId === filter.towards || s.parentStation === filter.towards || fold(s.name).includes(wantPlace!)) {
        const off = st.noAlighting ? besideOf(st.stopId, later) : st;
        if (off) return { stopId: off.stopId, name: store.getStop(off.stopId)?.name ?? s.name, scheduledLocal: localTime(serviceTimeToEpoch(d.serviceDate, off.arrivalSeconds, tz), tz).hhmm };
      }
    }
    return null;
  };
  // Stop-level predictions carry a line name, no route: the asked name itself, or a variant the filter takes here.
  const takesArrival = (name: string | null): boolean => {
    const n = (name ?? "").trim().toUpperCase();
    return n === filter.line!.trim().toUpperCase() || [...routes.values()].some((r) => (r.shortName ?? "").trim().toUpperCase() === n && takesLine!(r));
  };
  const rows: Array<BoardRow & { sortKey: number; repeatKey: string }> = [];
  // A repeated timetable copy of a departure whose live copy has already left is not listed: trip id per key.
  const gone = new Map<string, string>();
  /** Publishers write a line in their own case (e11.1, E11.1). */
  const busKey = (line: string, scheduledIso: string) => `${line.toUpperCase()}|${scheduledIso.slice(0, 16)}`;
  /** Publishers whose timetable says nobody can board a bus here, by busKey. */
  const setDownOnly = new Map<string, Set<string>>();
  for (const { d, epoch } of sched) {
    const route = routes.get(d.routeId) ?? store.getRoute(d.routeId);
    if (takesLine && !takesLine(route)) continue;
    const op = operatorOf(region, d.routeId, store) ?? operatorOf(region, d.stopId, store);
    const ol = op ? operators.get(op.id) : undefined;
    if (epoch > end) continue;
    if (d.noBoarding) {
      const k = busKey(route?.shortName ?? d.routeId, localTime(epoch, tz).iso);
      setDownOnly.set(k, (setDownOnly.get(k) ?? new Set()).add(publisher(d.stopId)));
      continue;
    }
    const c = classify(ctx, ol, d, epoch, route?.routeType ?? -1, route?.shortName ?? null, now);
    const dest = d.headsign ?? ctx.lastStopName(d.tripId);
    const trip = store.getTrip(d.tripId);
    const repeatKey = `${d.stopId}|${d.routeId}|${epoch}|${trip?.directionId ?? ""}|${dest ?? ""}`;
    if (c.liveEpoch !== null && c.liveEpoch < now) gone.set(repeatKey, d.tripId);
    const effective = c.liveEpoch ?? epoch;
    if (effective < now && !(c.listedUntil !== undefined && c.listedUntil >= now)) continue;
    const via = wantPlace !== null ? viaOf(d) : undefined;
    if (via === null) continue;
    const tu = ol?.trips?.get(`${d.tripId}|${d.serviceDate}`);
    const s = localTime(epoch, tz);
    const l = c.liveEpoch !== null ? localTime(c.liveEpoch, tz) : null;
    const interp = d.timeInterpolated === true;
    const nominal = region.staticFeeds.find((f) => f.id === trip?.feedId)?.scheduleKind === "headway-band";
    const repair = boardRepair(store, d);
    rows.push({
      operatorId: op?.id ?? null,
      routeId: d.routeId,
      routeShortName: route?.shortName ?? null,
      mode: modeOf(route?.routeType ?? -1),
      tripId: d.tripId,
      serviceDate: d.serviceDate,
      stopId: d.stopId,
      stopSequence: d.stopSequence,
      destination: dest,
      destinationSource: d.headsign ? "headsign" : dest ? "last-stop" : null,
      directionId: trip?.directionId ?? null,
      scheduledTime: s.iso,
      scheduledLocal: s.hhmm,
      liveTime: l?.iso ?? null,
      liveLocal: l?.hhmm ?? null,
      delaySeconds: c.delaySeconds,
      delaySource: c.delaySource,
      propagatedFrom: c.propagatedFrom,
      status: c.status,
      reasonCode: c.reasonCode,
      statusReason: interp && c.liveEpoch === null ? `${c.statusReason} Time is scheduled (estimated between timetable points).` : c.statusReason,
      platformHint: tu?.platformHint ? { value: tu.platformHint, informal: true, source: "operator vehicle label (non-standard)" } : null,
      platformChanged: !!c.newPlatform,
      livePlatformStopId: c.newPlatform ?? null,
      timeInterpolated: interp,
      scheduledLabel: nominal
        ? "scheduled (approximate: the service runs by frequency)"
        : interp
          ? "scheduled (estimated between timetable points)"
          : "scheduled",
      ...(nominal ? { nominalTime: true as const } : {}),
      ...(repair ? { timetableRepair: repair } : {}),
      dataStatus: dataStatusOf(c.status, c.reasonCode),
      minutes: Math.max(0, Math.floor((effective - now) / 60)),
      ...(via ? { via } : {}),
      sortKey: effective,
      repeatKey,
    });
  }
  // One bus published by two operators of the same pole (samePole) is listed once: same line, same
  // scheduled minute (copies differ in seconds and in destination wording, e.g. GEN vs Sagalés),
  // different stop record; the row with the most live information is kept.
  const rank = (r: BoardRow) => (r.dataStatus === "EN TIEMPO REAL" ? 0 : r.dataStatus === "ESTIMACIÓN EN VIVO" ? 1 : r.operatorId ? 2 : 3);
  // A trip the timetable repeats under another trip id with the same stops and times (626 copies in the
  // ATM feed) is one departure too. A live feed names one copy only, so the most live copy is kept
  // whichever it is. Trips that only share this departure (route variants) stay separate rows, except in a
  // feed that publishes one run per route (runsPublishedPerRoute): there the same start and end is one run.
  const patterns = new Map<string, string>();
  const pattern = (tripId: string) => {
    let p = patterns.get(tripId);
    if (p === undefined) {
      const st = store.tripStopTimes(tripId);
      const feedId = store.getTrip(tripId)?.feedId;
      // The start as a time of day and the other times from it: with the same absolute time here (repeatKey), a run a
      // timetable lists on two service days (24:35 and 00:35 the next day) is one departure. The start must agree too:
      // two buses of a loop line can be here at once, one on each call, with the same times after their own start.
      const t0 = st[0]?.departureSeconds ?? 0;
      p = region.staticFeeds.find((f) => f.id === feedId)?.runsPublishedPerRoute === true
        ? `run ${feedId} ${st[0]?.stopId}@${t0 % 86400}>${st.at(-1)?.stopId}`
        : `${t0 % 86400} ${st.map((t) => `${t.stopId}@${t.arrivalSeconds - t0}/${t.departureSeconds - t0}`).join(" ")}`;
      patterns.set(tripId, p);
    }
    return p;
  };
  const copyOf = (a: string, b: string) => a !== b && pattern(a) === pattern(b);
  const kept: typeof rows = [];
  const twins = new Map<string, number>();
  // Every kept row per departure key: copies are compared with each, not only with the last one kept.
  const repeats = new Map<string, number[]>();
  for (const r of rows) {
    const left = gone.get(r.repeatKey);
    if (left !== undefined && copyOf(left, r.tripId)) continue;
    const same = repeats.get(r.repeatKey) ?? [];
    const j = same.find((x) => copyOf(kept[x]!.tripId, r.tripId));
    if (j !== undefined) {
      if (rank(r) < rank(kept[j]!)) kept[j] = r;
      continue;
    }
    const k = `${r.routeShortName ?? r.routeId}|${r.scheduledTime.slice(0, 16)}`;
    // Another publisher's copy of a bus that only sets down here (the Generalitat's leaves that out) is no departure either.
    const closed = setDownOnly.get(busKey(r.routeShortName ?? r.routeId, r.scheduledTime));
    if (closed && !closed.has(publisher(r.stopId))) continue;
    const i = twins.get(k);
    if (i === undefined || kept[i]!.stopId === r.stopId) {
      twins.set(k, kept.length);
      repeats.set(r.repeatKey, [...same, kept.length]);
      kept.push(r);
    } else {
      repeats.set(r.repeatKey, [...same, i]);
      if (rank(r) < rank(kept[i]!)) kept[i] = r;
    }
  }
  kept.sort((a, b) => a.sortKey - b.sortKey || a.tripId.localeCompare(b.tripId));
  const listedLines = new Set(kept.map((r) => `${r.operatorId}|${r.routeShortName}`));
  // The limit never drops an operator: each one here keeps its next departure.
  const who = (r: BoardRow) => r.operatorId ?? `agency:${routes.get(r.routeId)?.agencyId ?? ""}`;
  const out = kept.slice(0, limit);
  const present = new Set(out.map(who));
  for (const r of kept.slice(limit)) {
    if (present.has(who(r))) continue;
    present.add(who(r));
    out.push(r);
  }
  out.sort((a, b) => a.sortKey - b.sortKey || a.tripId.localeCompare(b.tripId));
  return {
    rows: out.map(({ sortKey: _s, repeatKey: _k, ...r }) => r),
    // Stop-level predictions carry no trip: with `towards` only lines that go there per the timetable are kept.
    liveArrivals: [...operators.values()]
      .flatMap((o) => o.liveArrivals)
      .filter((a) => (takesLine === null || takesArrival(a.routeShortName)) && (wantPlace === null || listedLines.has(`${a.operatorId}|${a.routeShortName}`))),
    operators,
    routes,
  };
}

export function operatorCoverages(core: BoardCore): OperatorCoverage[] {
  const configured = [...core.operators.values()].map((ol): OperatorCoverage => {
    const rows = core.rows.filter((r) => r.operatorId === ol.op.id);
    const counts: Partial<Record<DepartureStatus, number>> = {};
    for (const r of rows) counts[r.status] = (counts[r.status] ?? 0) + 1;
    // Conservative: "live" only when EVERY row is a live prediction or a live cancellation. A scheduled
    // row is never covered by a separate stop-level live list. Estimates (live-propagated) and scheduled
    // rows make it "scheduled-only", flagged "partial-live" with counts when anything is live.
    const covered = (r: BoardRow) => r.status === "live" || r.status === "canceled" || r.status === "canceled-at-this-stop";
    const allLive = rows.length ? rows.every(covered) : ol.liveArrivals.length > 0;
    const anyLive = rows.some((r) => r.status !== "scheduled-only" && r.status !== "no-data") || ol.liveArrivals.length > 0;
    const firstSched = rows.find((r) => r.status === "scheduled-only");
    const countText = Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(", ");
    return {
      operatorId: ol.op.id,
      name: ol.op.name,
      coverage: allLive ? "live" : rows.length ? "scheduled-only" : "no-data",
      reason: allLive ? null : anyLive ? "partial-live" : (firstSched?.reasonCode ?? ol.fallback.code),
      detail: allLive
        ? rows.length
          ? "Every row is a live prediction or a cancellation from the live feed."
          : "No timetable departure in the window; only live stop-level predictions (liveArrivals)."
        : ol.stopLevel && ol.liveArrivals.length > 0
          ? `Partly live — every timetable row is scheduled; ${ol.liveArrivals.length} live stop-level prediction(s) are listed separately (liveArrivals), for these lines only: ${[...new Set(ol.liveArrivals.map((a) => a.routeShortName))].join(", ")}.`
          : anyLive
          ? `Partly live — check each row's status (${countText}); live-propagated rows are estimates.${firstSched ? ` Scheduled rows: ${firstSched.statusReason}` : ""}`
          : (firstSched?.statusReason ?? (ol.fallback.text || "No departures in the window.")),
      feeds: ol.feeds,
      counts,
    };
  });
  // Rows of agencies no configured operator owns: timetable only, never "no data".
  const orphan = core.rows.filter((r) => r.operatorId === null);
  if (orphan.length === 0) return configured;
  const counts: Partial<Record<DepartureStatus, number>> = {};
  for (const r of orphan) counts[r.status] = (counts[r.status] ?? 0) + 1;
  const agencies = [...new Set(orphan.map((r) => core.routes.get(r.routeId)?.agencyName).filter((a): a is string => !!a))].sort();
  return [
    ...configured,
    {
      operatorId: UNCONFIGURED,
      name: unconfiguredName(agencies),
      coverage: "scheduled-only",
      reason: "no-live-source-configured",
      detail: "no live data source for this operator (static timetable only).",
      feeds: [],
      counts,
    },
  ];
}

/** Every alert is quoted briefly on a board, marked when shortened; its full text stays in alerts[] (structuredContent) and service_alerts. */
const ALERT_BOARD_QUOTE_MAX = 200;

/** Age of each operator's primary live feed, for the summary. */
export function feedAges(core: BoardCore, prov: RealtimeProvenance[]): Map<string, number | null> {
  const ages = new Map<string, number | null>();
  for (const [opId, ol] of core.operators) {
    const p = prov.find((x) => x.feedId === ol.feeds[0]?.feedId);
    if (p) ages.set(opId, p.ageSeconds);
  }
  return ages;
}

/** The rider's language code (BCP-47): its summary phrases and labels (phrases.ts); structuredContent keeps its values. */
export type BoardLanguage = string;
/** next: time order. live: the rider asked for the next one in real time, so the next live prediction leads. */
export type BoardPrefer = "next" | "live";

const thinText = (P: BoardPhrases, n: ThinServiceNote): string => (n.kind === "thin" ? P.thinService(n.lines) : P.holidayNotInTimetable(n.lines));

export function boardSummary(
  deps: StopsDeps,
  now: number,
  stopName: string,
  core: BoardCore,
  cov: OperatorCoverage[],
  ages: Map<string, number | null>,
  alerts: StopAlert[],
  notes: string[],
  unlocated: StopAlert[] = [],
  alertFeeds: Array<Pick<OperatorAlerts, "name" | "coverage" | "reason" | "provenance" | "alerts">> = [],
  opts: {
    shown?: number;
    filter?: BoardFilter;
    windowMinutes?: number;
    prefer?: BoardPrefer;
    language?: BoardLanguage;
    noTimetableOperators?: string[];
    walkTo?: WalkTo[];
    timetableGaps?: TimetableGapNote[];
    thinService?: ThinServiceNote[];
  } = {},
): string {
  const P = boardPhrases(opts.language);
  const L = (d: DataStatus) => P.labels[d];
  const age = (p: RealtimeProvenance | null) => (!p ? null : p.ageSeconds !== null ? P.secondsOld(p.ageSeconds) : P.fetchedAgo(Math.max(0, Math.round(now - Date.parse(p.fetchedAt) / 1000))));
  const name = (opId: string) => cov.find((c) => c.operatorId === opId)?.name ?? opId;
  const tag = (opId: string | null, routeId: string) => (opId ? shortOp(name(opId)) : core.routes.get(routeId)?.agencyName || "");
  const mins = (m: number) => (m < 1 ? "<1 min" : `${m} min`);
  // A line name shared by two operators here keeps its operator ("GEN N62"); otherwise the line alone.
  const opsByLine = new Map<string, Set<string>>();
  for (const [ln, op] of [
    ...core.rows.map((r) => [r.routeShortName ?? r.routeId, r.operatorId ?? r.routeId] as const),
    ...core.liveArrivals.map((a) => [a.routeShortName ?? "", a.operatorId] as const),
  ]) opsByLine.set(ln, (opsByLine.get(ln) ?? new Set()).add(op));
  const lineName = (op: string, ln: string) => ((opsByLine.get(ln)?.size ?? 0) > 1 ? `${op} ${ln}` : ln);
  // Line and destination, then minutes (clock time), then the label: one line per departure, in time order.
  type Item = { epoch: number; opKey: string; line: string; text: string; row: BoardRow | null };
  const items: Item[] = [];
  for (const r of core.rows) {
    if (r.reasonCode === "live-listed-separately") continue; // its stop-level live prediction is listed instead
    const bus = r.mode === "bus" && deps.region.operators.some((o) => o.id === r.operatorId && o.labelBusRoutes) ? P.busRoute : "";
    const line = `${lineName(tag(r.operatorId, r.routeId), r.routeShortName ?? r.routeId)}${bus}${r.destination ? ` → ${r.destination}` : ""}`.trim();
    // The place asked for, with the time there; just the time when it is the destination itself.
    const via = r.via ? (r.via.name === r.destination ? P.there(r.via.scheduledLocal) : P.via(r.via.name, r.via.scheduledLocal)) : "";
    const canceled = r.status === "canceled" || r.status === "canceled-at-this-stop";
    // A delay under a minute is not worth a rider's attention; the exact seconds stay in delaySeconds.
    // Timetable time, reason codes and exact seconds stay in the row.
    const delayMin = r.delaySeconds !== null ? Math.round(Math.abs(r.delaySeconds) / 60) : 0;
    const late = r.delaySeconds !== null && Math.abs(r.delaySeconds) >= 60 ? (r.delaySeconds > 0 ? P.late(delayMin) : P.early(delayMin)) : null;
    const outdated = r.reasonCode === "carried-update-outdated";
    const passed = outdated && Date.parse(r.scheduledTime) / 1000 < now;
    const detail = outdated
      ? ` (${passed ? P.outdatedMayBeLate : P.outdatedUpdate})`
      : !late ? "" : r.dataStatus === "EN TIEMPO REAL" ? ` (${late})` : r.dataStatus === "ESTIMACIÓN EN VIVO" ? ` (${P.atEarlierStop(late)})` : "";
    const platform = r.platformChanged ? P.platformChanged(r.livePlatformStopId ?? "") : "";
    items.push({
      epoch: Date.parse(r.liveTime ?? r.scheduledTime) / 1000,
      opKey: r.operatorId ?? UNCONFIGURED,
      line: r.routeShortName ?? r.routeId,
      text: canceled
        ? `${line} · ${r.scheduledLocal} · ${r.status === "canceled" ? P.canceled : P.notHere}`
        : passed
          ? `${line}${via} · ${P.scheduledPassed(r.scheduledLocal)} · ${L(r.dataStatus)}${detail}`
          : `${line}${via} · ${mins(r.minutes)} (${r.liveLocal ?? r.scheduledLocal}) · ${L(r.dataStatus)}${detail}${platform}`,
      row: r,
    });
  }
  for (const a of core.liveArrivals) {
    const epoch = a.predictedTime ? Date.parse(a.predictedTime) / 1000 : a.secondsToArrival !== null ? now + a.secondsToArrival : null;
    if (epoch === null) continue;
    const unverified = a.sourceShapeUnverified ? P.sourceUnverified : "";
    items.push({
      epoch,
      opKey: a.operatorId,
      line: a.routeShortName ?? "",
      text: `${lineName(shortOp(name(a.operatorId)), a.routeShortName ?? "")}${a.destination ? ` → ${a.destination}` : ""} · ${mins(Math.max(0, Math.floor((epoch - now) / 60)))} (${a.predictedLocal ?? "?"}) · ${L("EN TIEMPO REAL")}${unverified}`,
      row: null,
    });
  }
  items.sort((x, y) => x.epoch - y.epoch);
  const want = opts.shown ?? 3;
  // "In real time": the next operator prediction for this stop leads, never a timetable or estimated time
  // (a cancellation is not a departure). Earlier departures without one are named after it, briefly.
  const isPrediction = (i: Item) => i.row === null || (i.row.dataStatus === "EN TIEMPO REAL" && i.row.status === "live");
  const lead = opts.prefer === "live" ? items.find(isPrediction) : undefined;
  const EARLIER_MAX = 2;
  // Cancellations before it stay in the "Canceled" line: the earlier ones are departures without a prediction.
  const canceledItem = (i: Item) => i.row !== null && (i.row.status === "canceled" || i.row.status === "canceled-at-this-stop");
  const earlierAll = lead ? items.slice(0, items.indexOf(lead)).filter((i) => !canceledItem(i)) : [];
  const earlier = earlierAll.slice(0, EARLIER_MAX);
  // The first `shown` (after the lead, if any), plus the next departure of every other operator here: no operator is dropped.
  const rest = lead ? items.slice(items.indexOf(lead) + 1, items.indexOf(lead) + want) : items.slice(0, want);
  const printed = () => [...(lead ? [lead] : []), ...earlier, ...rest];
  for (const k of new Set(items.map((i) => i.opKey))) {
    if (printed().some((i) => i.opKey === k)) continue;
    const first = items.find((i) => i.opKey === k)!;
    (earlierAll.includes(first) ? earlier : rest).push(first);
  }
  earlier.sort((x, y) => x.epoch - y.epoch);
  rest.sort((x, y) => x.epoch - y.epoch);
  const shown = printed().sort((x, y) => x.epoch - y.epoch);

  // Why departures have no live time, per line (never one status for a whole operator): the lines shown
  // without one, and lines here with no live time at all in the window (shown or not). Then feed ages.
  const isLive = (i: Item) => i.row === null || i.row.dataStatus === "EN TIEMPO REAL" || i.row.dataStatus === "ESTIMACIÓN EN VIVO";
  const opLabel = (i: Item) => (i.opKey === UNCONFIGURED ? tag(null, i.row!.routeId) : shortOp(name(i.opKey)));
  const ageOf = (k: string) => {
    const prov = core.operators.get(k)?.liveProvenance;
    return prov ? age(prov) : ages.get(k) != null ? P.secondsOld(ages.get(k)!) : null;
  };
  const reason = (i: Item) => {
    const code = i.row!.reasonCode;
    const old = code === "stale-feed" ? ageOf(i.opKey) : null;
    return `${(code && Object.hasOwn(P.why, code) ? P.why[code] : null) ?? (code ? P.whyOther(code) : P.noLiveData)}${old ? `: ${old}` : ""}`;
  };
  const shownOps = new Set(shown.map((i) => i.opKey));
  const notLive = new Map<string, Map<string, Set<string>>>(); // reason → operator → lines
  for (const i of items) {
    if (isLive(i) || !shownOps.has(i.opKey)) continue;
    const opItems = items.filter((j) => j.opKey === i.opKey);
    if (!shown.includes(i) && opItems.some((j) => j.line === i.line && isLive(j))) continue; // this line has live times
    const byOp = notLive.get(reason(i)) ?? new Map<string, Set<string>>();
    notLive.set(reason(i), byOp);
    byOp.set(opLabel(i), (byOp.get(opLabel(i)) ?? new Set()).add(i.line));
  }
  const cap = (xs: string[]) => `${xs.slice(0, 6).join(", ")}${xs.length > 6 ? ", …" : ""}`;
  const whyLines = [...notLive].map(([why, byOp]) => `${[...byOp].map(([op, ls]) => `${op} ${cap([...ls])}`).join("; ")} (${why})`);
  const feedAges = [...shownOps]
    .filter((k) => shown.some((i) => i.opKey === k && isLive(i)) && ageOf(k))
    .map((k) => `${shortOp(name(k))} ${ageOf(k)}${isReplay(deps.region, k) ? ` ${P.replay}` : ""}`);
  // Shown departures of frequency-run services without a live time: their timetable times are nominal.
  const nominalLines = new Map<string, Set<string>>();
  for (const i of shown) {
    if (!i.row?.nominalTime || i.row.liveTime !== null) continue;
    nominalLines.set(opLabel(i), (nominalLines.get(opLabel(i)) ?? new Set()).add(i.line));
  }
  const status = [
    ...(nominalLines.size ? [P.nominal([...nominalLines].map(([op, ls]) => `${op} ${cap([...ls])}`).join("; "))] : []),
    ...(whyLines.length ? [P.notLive(whyLines.join("; "))] : []),
    ...(feedAges.length ? [P.liveFeed(feedAges.join("; "))] : []),
  ];

  const head: string[] = [];
  const asked = opts.filter?.line?.trim();
  const takesLine = asked ? lineFilterOf(deps.store, asked) : null;
  if (shown.length === 0 && core.routes.size === 0 && opts.walkTo?.length && !opts.noTimetableOperators?.length) {
    // Not "no departure": this id has no line at all, and the departures are under the stops listed above.
    head.push(P.noOwnLines);
  } else if (shown.length === 0 && !(opts.noTimetableOperators?.length && core.routes.size === 0)) {
    const f = opts.filter ?? {};
    const linesHere = (): string => {
      const by = new Map<string, Set<string>>();
      for (const r of core.routes.values()) {
        const k = tag(operatorOf(deps.region, r.routeId, deps.store)?.id ?? null, r.routeId);
        by.set(k, (by.get(k) ?? new Set()).add(r.shortName ?? r.routeId));
      }
      return [...by].map(([k, v]) => `${k} ${[...v].join(", ")}`).join("; ");
    };
    const serves = takesLine ? [...core.routes.values()].some(takesLine) : true;
    head.push(
      !serves
        ? [
            opts.noTimetableOperators?.length
              ? P.lineNotInTimetable(f.line!, opts.noTimetableOperators.join(", "), linesHere() || P.noLinesInTimetable)
              : P.lineNotHere(f.line!, linesHere() || P.noLinesInTimetable),
            ...noTripLine(deps, f.line!).map(P.lineWithoutTrips),
          ].join(" ")
        : P.noDeparture(f.line, f.towards, opts.windowMinutes ?? 60, notes.length > 0),
    );
  }
  // A line filter that also took the line's lettered variants (C4 → C4a, C4b) says so.
  const variants = takesLine
    ? [...new Set(sortLines([...core.routes.values()].filter(takesLine)).map((r) => r.shortName!.trim()).filter((n) => n.toUpperCase() !== asked!.toUpperCase()))]
    : [];
  if (variants.length) head.unshift(P.lineVariants(asked!, variants.join(", ")));
  // Departures after the ones printed (earlier ones are counted in their own line, cancellations in theirs).
  const more = lead ? items.length - 1 - items.indexOf(lead) - rest.filter((i) => i.epoch >= lead.epoch).length : items.length - shown.length;
  const answer: string[] =
    opts.prefer !== "live" || items.length === 0
      ? []
      : lead
        ? [
            `${P.nextLive}${lead.text}`,
            ...(earlier.length
              ? [P.earlier(earlier.map((i) => i.text).join("; "), earlierAll.length - earlier.length)]
              : []),
          ]
        : [P.noLive(opts.filter?.line, opts.windowMinutes ?? 60)];
  // Cancellations are warnings: the ones not among the lines shown are still named, apart from trips that only skip this stop.
  const later = (status: BoardRow["status"]) => core.rows.filter((r) => r.status === status && !shown.some((i) => i.row === r)).map((r) => `${r.routeShortName ?? r.routeId} ${r.scheduledLocal}`).join(", ");
  const [canceledLater, skippedLater] = [later("canceled"), later("canceled-at-this-stop")];
  const tail = [...(canceledLater ? [P.canceledLater(canceledLater)] : []), ...(skippedLater ? [P.skippedLater(skippedLater)] : [])];
  const parts: string[] = [];
  // A trip-specific alert names the listed departure(s) it applies to (route + scheduled time).
  const tripNames = (a: StopAlert) => {
    const runs = new Set(a.matchedBy.filter((m) => m.startsWith("trip:")).map((m) => `${m.slice(5).split("@")[0]} ${/@date:(\d{8})$/.exec(m)?.[1]}`));
    const rows = core.rows.filter((r) => runs.has(`${r.tripId} ${r.serviceDate}`));
    return rows.length ? P.forDepartures(rows.map((r) => `${r.routeShortName ?? r.routeId} ${r.scheduledLocal}`).join(", "), rows.length) : P.forTrain(a.serviceDates);
  };
  // Only alerts from a live snapshot are presented as current; the rest are qualified.
  // One brief entry per alert (header, effect, lines); the full text stays in alerts[] (and service_alerts).
  // Whitespace collapsed: a quoted alert must not split the summary into paragraphs (and bury what follows).
  const lineNames = (a: StopAlert) => [
    ...new Set(a.matchedBy.flatMap((m) => (m.startsWith("route:") ? [m.slice(6).split("@")[0]!] : [])).map((id) => core.routes.get(id)?.shortName ?? id)),
  ];
  // Leading hashtags name the lines, which follow the quote: they would only take its room.
  const untagged = (s: string | null) => s && (s.replace(/^(\s*#\S+)+\s*/, "") || s);
  const quote = (a: StopAlert) => quoteAlert(untagged(a.header), a.header ? null : untagged(a.description), ALERT_BOARD_QUOTE_MAX, P.shortened);
  const text = (a: StopAlert) => {
    const bits = [a.effect ? P.effect(a.effect) : null, lineNames(a).length ? P.lines(lineNames(a).join(", ")) : null, a.tripSpecific ? tripNames(a) : null];
    const known = bits.filter(Boolean);
    // The header alone; a header-less alert is quoted by its description (its only text).
    return `${quote(a)}${known.length ? ` (${known.join("; ")})` : ""}`;
  };
  const list = (xs: StopAlert[], max = ALERT_BRIEF_MAX) => `${xs.slice(0, max).map(text).join("; ")}${xs.length > max ? P.andMore(xs.length - max) : ""}`;
  const current = alerts.filter((a) => a.snapshotCoverage === "live");
  const unverified = alerts.filter((a) => a.snapshotCoverage !== "live");
  if (current.length) {
    const replay = current.some((a) => isReplay(deps.region, a.operatorId)) ? ` ${P.replay}` : "";
    const alertAges = [...new Set(alertFeeds.filter((f) => f.coverage === "live" && f.alerts.length).map((f) => age(f.provenance)).filter((x) => x !== null))];
    parts.push(P.alertsCurrent(current.length, replay, alertAges.join(", "), list(current)));
  }
  if (unverified.length) {
    // Not verified: named by one header only (the rest are in alerts[] and service_alerts).
    const first = unverified[0]!;
    parts.push(P.alertsUnverified(unverified.length, quote(first)));
  }
  // Not placed here; qualified like located alerts when their snapshot is not live.
  const ref = (xs: StopAlert[]) => {
    const n = xs.filter((a) => a.snapshotCoverage !== "live").length;
    return n === 0 ? "" : P.notCurrent(n, n === xs.length);
  };
  const located = unlocated.filter((a) => !namesNothing(a));
  const unnamed = unlocated.filter(namesNothing);
  if (located.length) {
    parts.push(P.alertsLocated(located.length, ref(located), list(located)));
  }
  if (unnamed.length) {
    parts.push(P.alertsUnnamed(unnamed.length, ref(unnamed), list(unnamed)));
  }
  // An alert feed that is not live was not (reliably) checked: never let silence read as "no alerts".
  // One sentence for all of them (it used to repeat per feed).
  const unchecked = [...new Set(alertFeeds.filter((x) => x.coverage !== "live").map((f) => shortOp(f.name)))];
  if (unchecked.length) parts.push(P.alertsUnchecked(unchecked.join(", ")));
  // A short opening line (with the time the answer is for), the departures, then one closing line.
  const repairs = [...new Map(shown.flatMap((i) => (i.row?.timetableRepair ? [[`${i.line}|${i.row.timetableRepair.kind}|${i.row.timetableRepair.from.stopId}`, i] as const] : []))).values()]
    .slice(0, 2)
    .map((i) => {
      const r = i.row!.timetableRepair!;
      return r.kind === "call-excluded" || !r.to
        ? P.callExcluded(i.line) // a cut always has its `to` stop (boardRepair)
        : P.impossibleHop(i.line, r.from.name, r.from.scheduledLocal ?? "?", r.to.name, r.to.scheduledLocal ?? "?", r.km);
    });
  const gapLines = [
    ...(opts.timetableGaps ?? []).map((g) => P.weekdayGap(g.lines, g.weekdays, g.lastDate)),
    ...(opts.thinService ?? []).map((n) => thinText(P, n)),
  ];
  const closing = [...tail, ...status, ...repairs, ...gapLines, ...parts].join(" ");
  return [
    P.header(stopName, localTime(now, deps.region.timezone).hhmm),
    ...(opts.noTimetableOperators?.length ? [P.noTimetable(opts.noTimetableOperators.join(", "))] : []),
    ...(opts.walkTo?.length ? [P.walkTo(opts.walkTo.map((w) => `${w.name} [${w.stopId}] (${w.lines.slice(0, 6).join(", ")}${w.lines.length > 6 ? ", …" : ""}; ${w.walkMinutes} min)`).join("; "))] : []),
    ...notes,
    ...head,
    ...answer,
    ...(lead ? rest : shown).map((i) => `- ${i.text}`),
    ...(more > 0 ? [P.more(more, opts.windowMinutes ?? 60)] : []),
    ...(closing ? [closing] : []),
  ].join("\n");
}

export async function stopBoard(
  deps: StopsDeps,
  args: { stopId: string; now: number; windowMinutes?: number; limit?: number; line?: string; towards?: string; prefer?: BoardPrefer; language?: BoardLanguage },
): Promise<StopBoardResult> {
  const windowMinutes = Math.min(Math.max(args.windowMinutes ?? 60, 1), 360);
  const limit = Math.min(Math.max(args.limit ?? 20, 1), 100);
  const tz = deps.region.timezone;
  const ctx = new RequestContext(deps);
  const window = { from: localTime(args.now, tz).iso, to: localTime(args.now + windowMinutes * 60, tz).iso, minutes: windowMinutes };
  const stop = deps.store.getStop(args.stopId);
  if (!stop) {
    const cov = await ctx.coverages([]);
    return { status: "not-found", ...cov, stop: null, window, departures: [], liveArrivals: [], alerts: [], notes: [], summary: `Unknown stop id '${args.stopId}'. Use resolve_stop first to find a valid stop id.` };
  }
  const family = stopFamily(deps.region, deps.store, stop).map((id) => deps.store.getStop(id)!);
  const filter: BoardFilter = { ...(args.line?.trim() ? { line: args.line.trim() } : {}), ...(args.towards?.trim() ? { towards: args.towards.trim() } : {}) };
  const core = await boardCore(ctx, family, args.now, windowMinutes, limit, filter);
  const operatorStopIds = [stop.stopId, ...samePole(deps.region, deps.store, stop).map((s) => s.stopId)];

  const scope = {
    stopIds: new Set([...family.map((s) => s.stopId), ...(stop.parentStation ? [stop.parentStation] : [])]),
    routeIds: new Set(core.routes.keys()),
    // Trip → service date(s) of its listed run(s): a dated trip alert matches only that run.
    tripIds: core.rows.reduce((m, r) => m.set(r.tripId, (m.get(r.tripId) ?? new Set<string>()).add(r.serviceDate)), new Map<string, Set<string>>()),
  };
  const opAlerts = (await Promise.all([...core.operators.keys()].map((op) => operatorAlerts(ctx, op, scope, args.now, args.now + windowMinutes * 60)))).flat();
  const alerts = opAlerts.flatMap((o) => o.alerts);
  const unlocatedAlerts = opAlerts.flatMap((o) => o.unlocatedAlerts);
  const perOperator = operatorCoverages(core);
  for (const oc of perOperator) {
    for (const oa of opAlerts.filter((o) => o.operatorId === oc.operatorId)) {
      oc.feeds.push({ feedId: oa.feedId || (oa.provenance?.feedId ?? ""), kind: "alerts", coverage: oa.coverage, reason: oa.reason, detail: oa.detail });
    }
  }
  const cov = await ctx.coverages(perOperator);
  const ages = feedAges(core, cov.realtimeProvenance);
  const today = toLocal(args.now, tz).date;
  const expired = expiredFor(deps.region, deps.store, stopOperatorIds(deps.region, deps.store, stop), today);
  // Operators known here only from an access-data feed (e.g. Metro at a station or at a bus interchange): say why
  // they have no departures. With no line at all, point to stops with lines a short walk away; also for a station
  // record whose platforms the timetable does not link to it (CRTM Metro Ligero est_10_… vs par_10_…).
  const accessOnly = accessOnlyOperators(deps.region, deps.store, family, core.operators);
  const walkTo = core.routes.size === 0 && (accessOnly.length || (stop.locationType === 1 && family.some((s) => s.locationType === 2))) ? walkableStops(deps.store, stop) : [];
  const takesLine = filter.line ? lineFilterOf(deps.store, filter.line) : () => true;
  const noted = [...core.routes.values()].filter(takesLine);
  const gaps = reportsTimetableGaps(deps.region) ? timetableGapsAt(deps.store, new Set(noted.map((r) => r.routeId)), today) : [];
  const thin = thinServiceNotes(deps.region, deps.store, noted, today, expired, gaps);
  // The full reason (with dates) stays in structuredContent; the summary gets one line in the rider's language.
  const notes = [
    ...(expired.length ? [boardPhrases("en").expired(expired, today)] : []),
    ...accessOnly.map((o) => o.noRealtimeReason ?? `${o.name}: no timetable in the data.`),
    ...gaps.map((g) => boardPhrases("en").weekdayGap(g.lines, g.weekdays, g.lastDate)),
    ...thin.map((n) => thinText(boardPhrases("en"), n)),
  ];
  return {
    status: "ok",
    ...cov,
    stop: { stopId: stop.stopId, name: stop.name, platformIds: family.map((s) => s.stopId), ...(operatorStopIds.length > 1 ? { operatorStopIds } : {}) },
    window,
    ...(filter.line || filter.towards ? { filter: { line: filter.line ?? null, towards: filter.towards ?? null } } : {}),
    departures: core.rows,
    liveArrivals: core.liveArrivals,
    alerts,
    ...(unlocatedAlerts.length ? { unlocatedAlerts } : {}),
    notes,
    ...(gaps.length ? { timetableGaps: gaps } : {}),
    ...(walkTo.length ? { walkTo } : {}),
    summary: boardSummary(deps, args.now, stop.name, core, perOperator, ages, alerts, expired.length ? [boardPhrases(args.language).expired(expired, today)] : [], unlocatedAlerts, opAlerts, {
      // Three departures unless the caller asked for a number.
      shown: args.limit ?? 3,
      filter,
      windowMinutes,
      ...(args.prefer ? { prefer: args.prefer } : {}),
      ...(args.language ? { language: args.language } : {}),
      ...(accessOnly.length ? { noTimetableOperators: accessOnly.map((o) => o.name) } : {}),
      ...(walkTo.length ? { walkTo } : {}),
      ...(gaps.length ? { timetableGaps: gaps } : {}),
      ...(thin.length ? { thinService: thin } : {}),
    }),
  };
}

/** Up to 3 stops (distinct names) with lines, reachable on foot from `stop` through the ingest footpaths, nearest first. */
function walkableStops(store: StopsDeps["store"], stop: StopRow): WalkTo[] {
  const idx = store.stopIndexOf(stop.stopId);
  if (idx === undefined) return [];
  const out: WalkTo[] = [];
  const names = new Set<string>();
  for (const f of [...store.footpathsFrom(idx)].sort((a, b) => a.seconds - b.seconds)) {
    const s = store.getStop(store.stopIdOf(f.toStop));
    if (!s || names.has(s.name)) continue;
    const lines = [...new Set(sortLines(store.routesServingStops([s.stopId])).map((r) => r.shortName ?? r.routeId))];
    if (!lines.length) continue;
    names.add(s.name);
    out.push({ stopId: s.stopId, name: s.name, lines, walkMinutes: Math.max(1, Math.round(f.seconds / 60)) });
    if (out.length === 3) break;
  }
  return out;
}

/** Operators (by stop id prefix) of the stops of a family that come from a stopAccess "expose" feed and run no line here (`serving`); [] otherwise. */
export function accessOnlyOperators(region: StopsDeps["region"], store: StopsDeps["store"], family: StopRow[], serving: { has(operatorId: string): boolean }): OperatorConfig[] {
  const exposing = new Set((region.staticFeeds ?? []).filter((f) => f.stopAccess === "expose").map((f) => f.id));
  if (!family.some((s) => exposing.has(s.feedId))) return [];
  const ops = new Map<string, OperatorConfig>();
  for (const s of family) {
    if (!exposing.has(s.feedId)) continue;
    const op = operatorOf(region, s.stopId, store);
    if (op && !serving.has(op.id)) ops.set(op.id, op);
  }
  return [...ops.values()];
}

/** Published service-day seconds as HH:MM (past-midnight times wrap). */
const hhmm = (sec: number | null): string | null =>
  sec === null ? null : `${String(Math.floor(sec / 3600) % 24).padStart(2, "0")}:${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}`;

/** What a board row says about a run its feed's timetable repair touched (store/repair.ts), if anything here. */
function boardRepair(store: StopsDeps["store"], d: ScheduledDeparture): BoardRow["timetableRepair"] | undefined {
  const list = d.timetableRepairs;
  if (!list?.length) return undefined;
  const stop = (id: string, sec: number | null) => ({ stopId: id, name: store.getStop(id)?.name ?? id, scheduledLocal: hhmm(sec) });
  const here = list.find((r) => r.kind === "call-excluded" && r.fromStopId === d.stopId);
  if (here) return { kind: "call-excluded", from: stop(here.fromStopId, here.depSeconds), to: null, km: null };
  // The part a rider boards here ends before an impossible hop: say where.
  const ahead = list.find((r) => r.kind === "cut-after" && r.toStopId !== null);
  if (ahead) return { kind: "impossible-hop-ahead", from: stop(ahead.fromStopId, ahead.depSeconds), to: ahead.toStopId ? stop(ahead.toStopId, ahead.arrSeconds) : null, km: ahead.km };
  return undefined;
}

/** The line names asked for that the timetable lists without any trip (store/gaps.ts): [] or [line]. */
function noTripLine(deps: StopsDeps, line: string): string[] {
  if (!reportsTimetableGaps(deps.region)) return [];
  const want = line.trim().toUpperCase();
  return (deps.store.linesWithoutTrips?.() ?? []).some((l) => (l.shortName ?? "").trim().toUpperCase() === want) ? [line.trim()] : [];
}
