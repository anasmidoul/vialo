/**
 * Departure board: scheduled departures from the static store, overlaid with live data only where
 * a live source says something about THAT trip at THAT stop. Everything else stays scheduled-only,
 * with the reason. Delays are never defaulted; stale/degraded snapshots never produce live rows.
 */
import type { OperatorConfig } from "../config/types.js";
import { addDays, serviceDayStartEpoch, serviceTimeToEpoch, toLocal } from "../core/time.js";
import type { RealtimeProvenance } from "../core/types.js";
import type { RtSnapshot, RtStopArrival, RtStopTimeUpdate, RtTripUpdate } from "../realtime/types.js";
import type { RouteRow, ScheduledDeparture, StopRow } from "../store/types.js";
import { quoteAlert } from "../realtime/alert-text.js";
import { namesNothing, operatorAlerts, trainsOn } from "./alerts.js";
import { RequestContext, feedInfo } from "./context.js";
import type { BoardRow, DepartureStatus, LiveStopArrival, OperatorAlerts, OperatorCoverage, StopAlert, StopBoardResult, StopsDeps } from "./types.js";
import { REPLAY_LABEL, UNCONFIGURED, expiredNote, fmtDelay, freshness, isReplay, localTime, modeOf, operatorOf, stopFamily, stopOperatorIds, unconfiguredName } from "./util.js";

/** Look back this far so delayed trains scheduled shortly before `now` still show. */
const LOOKBACK_S = 30 * 60;
const MAX_ARRIVAL_CODES = 3;
/** Alerts briefed per group in the summary; every alert stays in alerts[] in full. */
const ALERT_BRIEF_MAX = 5;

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
};

const serves = (u: RtStopTimeUpdate) => u.scheduleRelationship === "SCHEDULED" || u.scheduleRelationship === "UNSCHEDULED";
const delayOf = (u: RtStopTimeUpdate) => u.departureDelay ?? u.arrivalDelay;

function classify(ctx: RequestContext, ol: OperatorLive | undefined, d: ScheduledDeparture, schedEpoch: number, routeType: number, line: string | null): Classified {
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

/** Shared by stopBoard and nearby. `family` = the stop plus its platforms. */
export async function boardCore(
  ctx: RequestContext,
  family: StopRow[],
  now: number,
  windowMinutes: number,
  limit: number,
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
  const rows: Array<BoardRow & { sortKey: number }> = [];
  for (const { d, epoch } of sched) {
    const route = routes.get(d.routeId) ?? store.getRoute(d.routeId);
    const op = operatorOf(region, d.routeId, store) ?? operatorOf(region, d.stopId, store);
    const ol = op ? operators.get(op.id) : undefined;
    const c = classify(ctx, ol, d, epoch, route?.routeType ?? -1, route?.shortName ?? null);
    const effective = c.liveEpoch ?? epoch;
    if (epoch > end || effective < now) continue;
    const tu = ol?.trips?.get(`${d.tripId}|${d.serviceDate}`);
    const s = localTime(epoch, tz);
    const l = c.liveEpoch !== null ? localTime(c.liveEpoch, tz) : null;
    const dest = d.headsign ?? ctx.lastStopName(d.tripId);
    const interp = d.timeInterpolated === true;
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
      directionId: store.getTrip(d.tripId)?.directionId ?? null,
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
      scheduledLabel: interp ? "scheduled (estimated between timetable points)" : "scheduled",
      sortKey: effective,
    });
  }
  rows.sort((a, b) => a.sortKey - b.sortKey || a.tripId.localeCompare(b.tripId));
  return {
    rows: rows.slice(0, limit).map(({ sortKey: _s, ...r }) => r),
    liveArrivals: [...operators.values()].flatMap((o) => o.liveArrivals),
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

function describeRow(r: BoardRow, ages: Map<string, number | null>, opName: string, replay: boolean): string {
  const line = `${r.mode} ${r.routeShortName ?? r.routeId}${r.destination ? ` to ${r.destination}` : ""}`;
  const age = ages.get(r.operatorId ?? "");
  const feed = `${opName} feed${replay ? ` ${REPLAY_LABEL}` : ""}${age !== undefined && age !== null ? ` ${age} s old` : ""}`;
  switch (r.status) {
    case "live":
      return `${line} at ${r.liveLocal}${r.platformChanged ? ` — platform changed (now ${r.livePlatformStopId})` : ""} (live${r.reasonCode === "arrival-prediction-applied" ? " from arrival prediction" : ""}${r.delaySeconds !== null ? `, ${fmtDelay(r.delaySeconds)}` : ""}, scheduled ${r.scheduledLocal}, ${feed})`;
    case "live-propagated":
      return `${line} at ~${r.liveLocal} (estimate: ${fmtDelay(r.delaySeconds!)} reported at an earlier stop; scheduled ${r.scheduledLocal}, ${feed})`;
    case "canceled":
      return `${line} scheduled ${r.scheduledLocal} is CANCELED (${feed})`;
    case "canceled-at-this-stop":
      return `${line} scheduled ${r.scheduledLocal} will NOT stop here (${feed})`;
    default:
      return `${line} at ${r.scheduledLocal} (${r.scheduledLabel} only)`;
  }
}

/** Age of each operator's primary live feed, for the summary. */
export function feedAges(core: BoardCore, prov: RealtimeProvenance[]): Map<string, number | null> {
  const ages = new Map<string, number | null>();
  for (const [opId, ol] of core.operators) {
    const p = prov.find((x) => x.feedId === ol.feeds[0]?.feedId);
    if (p) ages.set(opId, p.ageSeconds);
  }
  return ages;
}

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
): string {
  const parts: string[] = [...notes];
  if (core.rows.length === 0) {
    parts.push(`No departures from ${stopName} in the requested window${notes.length ? " (see the timetable note above: this is not evidence of no service)" : ""}.`);
  }
  for (const oc of cov) {
    const rows = core.rows.filter((r) => (r.operatorId ?? UNCONFIGURED) === oc.operatorId);
    const next = rows.find((r) => r.status !== "canceled" && r.status !== "canceled-at-this-stop");
    if (next) parts.push(`Next ${describeRow(next, ages, oc.name, isReplay(deps.region, oc.operatorId))}.`);
    const canceled = rows.filter((r) => r.status === "canceled" || r.status === "canceled-at-this-stop");
    if (canceled.length) parts.push(`Canceled: ${canceled.map((r) => `${r.routeShortName ?? r.routeId} ${r.scheduledLocal}`).join(", ")}.`);
    const lines = [...new Set(rows.map((r) => `${r.mode} ${r.routeShortName ?? ""}`.trim()))].join(", ");
    const ol = core.operators.get(oc.operatorId);
    if (ol?.stopLevel && ol.liveArrivals.length > 0 && rows.length) {
      // Stop-level live list: timetable rows stay scheduled; say which lines have live predictions and which do not.
      const liveLines = [...new Set(ol.liveArrivals.map((a) => a.routeShortName))];
      const without = [...new Set(rows.filter((r) => r.reasonCode !== "live-listed-separately").map((r) => `${r.routeShortName ?? r.routeId}${r.reasonCode === "live-not-requested" ? " (not requested)" : ""}`))];
      parts.push(
        `${oc.name}: timetable times above are scheduled; live stop-level predictions are listed separately for ${liveLines.join(", ")} only${without.length ? `. No live prediction for: ${without.join(", ")}` : ""}.`,
      );
    } else if (oc.reason === "partial-live") {
      parts.push(`${oc.name}: partly live (${Object.entries(oc.counts).map(([k, v]) => `${v} ${k}`).join(", ")}); estimates and scheduled times are labelled per row.`);
    } else if (oc.coverage !== "live" && rows.length) {
      parts.push(`${lines} times are scheduled only — ${oc.detail}`);
    } else if (rows.some((r) => r.status === "scheduled-only")) {
      parts.push(`${rows.filter((r) => r.status === "scheduled-only").length} ${oc.name} departure(s) listed have no live update (scheduled only).`);
    }
  }
  const age = (p: RealtimeProvenance | null | undefined) => (p ? `, ${freshness(p, now)}` : "");
  for (const a of core.liveArrivals.slice(0, 3)) {
    parts.push(
      `Live ${a.routeShortName}${a.destination ? ` to ${a.destination}` : ""} in ${a.secondsToArrival !== null ? Math.round(a.secondsToArrival / 60) : "?"} min (stop-level prediction${age(core.operators.get(a.operatorId)?.liveProvenance)}${a.sourceShapeUnverified ? ", source format unverified" : ""}${isReplay(deps.region, a.operatorId) ? ` ${REPLAY_LABEL}` : ""}).`,
    );
  }
  // A trip-specific alert names the listed departure(s) it applies to (route + scheduled time).
  const tripNames = (a: StopAlert) => {
    const runs = new Set(a.matchedBy.filter((m) => m.startsWith("trip:")).map((m) => `${m.slice(5).split("@")[0]} ${/@date:(\d{8})$/.exec(m)?.[1]}`));
    const rows = core.rows.filter((r) => runs.has(`${r.tripId} ${r.serviceDate}`));
    return rows.length ? `for the ${rows.map((r) => `${r.routeShortName ?? r.routeId} ${r.scheduledLocal}`).join(", ")} departure${rows.length === 1 ? "" : "s"} only` : trainsOn(a.serviceDates);
  };
  // Only alerts from a live snapshot are presented as current; the rest are qualified.
  // One brief entry per alert (header, effect, lines); the full text stays in alerts[] (and service_alerts).
  // Whitespace collapsed: a quoted alert must not split the summary into paragraphs (and bury what follows).
  const lineNames = (a: StopAlert) => [
    ...new Set(a.matchedBy.flatMap((m) => (m.startsWith("route:") ? [m.slice(6).split("@")[0]!] : [])).map((id) => core.routes.get(id)?.shortName ?? id)),
  ];
  const text = (a: StopAlert) => {
    const bits = [a.effect ? a.effect.toLowerCase().replace(/_/g, " ") : null, lineNames(a).length ? `lines ${lineNames(a).join(", ")}` : null, a.tripSpecific ? tripNames(a) : null];
    const known = bits.filter(Boolean);
    // The header alone; a header-less alert is quoted by its description (its only text).
    return `${quoteAlert(a.header, a.header ? null : a.description)}${known.length ? ` (${known.join("; ")})` : ""}`;
  };
  const list = (xs: StopAlert[]) =>
    `${xs.slice(0, ALERT_BRIEF_MAX).map(text).join("; ")}${xs.length > ALERT_BRIEF_MAX ? `; and ${xs.length - ALERT_BRIEF_MAX} more` : ""} (full text in alerts[])`;
  const current = alerts.filter((a) => a.snapshotCoverage === "live");
  const unverified = alerts.filter((a) => a.snapshotCoverage !== "live");
  if (current.length) {
    const replay = current.some((a) => isReplay(deps.region, a.operatorId)) ? ` ${REPLAY_LABEL}` : "";
    const alertAges = [...new Set(alertFeeds.filter((f) => f.coverage === "live" && f.alerts.length).map((f) => freshness(f.provenance, now)).filter((x) => x !== null))];
    parts.push(`${current.length} alert(s) affect this stop or its lines${replay}${alertAges.length ? ` (alert snapshot ${alertAges.join(", ")})` : ""}: ${list(current)}.`);
  }
  if (unverified.length) {
    parts.push(`${unverified.length} alert(s) come from an alert snapshot not reliable as current (stale or unverifiable) and are listed for reference only: ${list(unverified)}.`);
  }
  // Not placed here; qualified like located alerts when their snapshot is not live.
  const ref = (xs: StopAlert[]) => {
    const n = xs.filter((a) => a.snapshotCoverage !== "live").length;
    return n === 0 ? "" : `; ${n === xs.length ? "" : `${n} of them `}from an alert snapshot not reliable as current (stale or unverifiable), listed for reference only`;
  };
  const located = unlocated.filter((a) => !namesNothing(a));
  const unnamed = unlocated.filter(namesNothing);
  if (located.length) {
    parts.push(`${located.length} alert(s) on a line here name a stop that could not be located in the timetable data, or a train that could not be identified in it (not placed at this stop)${ref(located)}: ${list(located)}.`);
  }
  if (unnamed.length) {
    parts.push(`${unnamed.length} alert(s) name no line and no stop (e.g. a network-wide notice) and may apply here (not placed at this stop)${ref(unnamed)}: ${list(unnamed)}.`);
  }
  // An alert feed that is not live was not (reliably) checked: never let silence read as "no alerts".
  for (const f of alertFeeds.filter((x) => x.coverage !== "live")) {
    parts.push(
      `${f.name}: alerts ${f.coverage === "no-data" ? "unavailable" : "not reliable as live"} (${f.reason ?? f.coverage}) — no alert listed here does not mean there are none.`,
    );
  }
  return `${stopName}: ${parts.join(" ")}`;
}

export async function stopBoard(
  deps: StopsDeps,
  args: { stopId: string; now: number; windowMinutes?: number; limit?: number },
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
  const family = stopFamily(deps.store, stop).map((id) => deps.store.getStop(id)!);
  const core = await boardCore(ctx, family, args.now, windowMinutes, limit);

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
  const expired = expiredNote(deps.region, deps.store, stopOperatorIds(deps.region, deps.store, stop), args.now);
  const notes = expired ? [expired] : [];
  return {
    status: "ok",
    ...cov,
    stop: { stopId: stop.stopId, name: stop.name, platformIds: family.map((s) => s.stopId) },
    window,
    departures: core.rows,
    liveArrivals: core.liveArrivals,
    alerts,
    ...(unlocatedAlerts.length ? { unlocatedAlerts } : {}),
    notes,
    summary: boardSummary(deps, args.now, stop.name, core, perOperator, ages, alerts, notes, unlocatedAlerts, opAlerts),
  };
}
