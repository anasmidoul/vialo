/**
 * Decoded GTFS-RT / stop-arrival payloads → normalized Rt* items + ResolutionStats.
 * Delays: from the feed's delay field, or derived (predicted − scheduled) from a MATCHED static
 * stop_time on the resolved start date; otherwise null. Never 0 by default.
 */
import { addDays } from "../core/time.js";
import type { RawStopArrival, RawStructuredAlert } from "./adapters/types.js";
import {
  parsePlatformHint,
  type DecodedFeed,
  type RawEntitySelector,
  type RawStopTimeUpdate,
  type RawTripDescriptor,
} from "./gtfs-rt-decode.js";
import { decodeTranslations, stripUnsafe, httpUrlsOnly, stripUnsafeTranslations } from "./text.js";
import {
  matchStopTime,
  StatsBuilder,
  type EntityResolver,
  type StructuredScopeResolver,
  type TimeHint,
  type TripResolution,
} from "./resolver.js";
import type {
  ResolutionStats,
  RtAlert,
  RtInformedEntity,
  RtStopArrival,
  RtStopTimeUpdate,
  RtTripUpdate,
  RtVehiclePosition,
  StopScheduleRelationship,
  TripScheduleRelationship,
} from "./types.js";

export interface Normalized<T> {
  items: T[];
  stats: ResolutionStats;
}

/** A derived delay beyond this is not a delay but a date/day mismatch (e.g. post-midnight trips). */
export const MAX_PLAUSIBLE_DERIVED_DELAY_S = 6 * 3600;
/**
 * A published delay within 6 h of minus (or plus) one whole day is a service-day mix-up, not a delay: just after
 * midnight Renfe Cercanías names the new day's trip for a train still on yesterday's run and publishes
 * -86,100 s for a train 5 min late (2050J22132C1, 2026-12-17 00:04). Such updates are moved to the other day.
 */
const DAY_S = 86_400;
const dayShift = (d: number | null): -1 | 0 | 1 => (d === null ? 0 : d <= -(DAY_S - MAX_PLAUSIBLE_DERIVED_DELAY_S) ? -1 : d >= DAY_S - MAX_PLAUSIBLE_DERIVED_DELAY_S ? 1 : 0);

export interface NormalizeOptions {
  /** Operator-specific regex (one capture group) extracting an informal platform from vehicle labels. */
  platformPattern?: RegExp | null;
  /** Alert text encoding of the feed (RealtimeFeedConfig.alertTextEncoding). */
  alertTextEncoding?: "plain" | "html-entities";
}

const TRIP_SR = new Set<TripScheduleRelationship>([
  "SCHEDULED",
  "ADDED",
  "UNSCHEDULED",
  "CANCELED",
  "DUPLICATE",
  "DELETED",
  "NEW",
  "REPLACEMENT",
]);
const STOP_SR = new Set<StopScheduleRelationship>(["SCHEDULED", "SKIPPED", "NO_DATA", "UNSCHEDULED"]);
const tripSr = (s: string): TripScheduleRelationship =>
  TRIP_SR.has(s as TripScheduleRelationship) ? (s as TripScheduleRelationship) : "UNKNOWN";
const stopSr = (s: string): StopScheduleRelationship =>
  STOP_SR.has(s as StopScheduleRelationship) ? (s as StopScheduleRelationship) : "UNKNOWN";

function hintsFrom(stus: RawStopTimeUpdate[], resolver: EntityResolver): TimeHint[] {
  const out: TimeHint[] = [];
  for (const s of stus) {
    const t = s.arrival?.time ?? s.departure?.time ?? null;
    if (t === null) continue;
    out.push({ stopId: resolver.resolveStop(s.stopId), stopSequence: s.stopSequence, time: t });
  }
  return out;
}

function normalizeStu(
  s: RawStopTimeUpdate,
  res: TripResolution | null,
  resolver: EntityResolver,
  stats: StatsBuilder,
): RtStopTimeUpdate {
  const stopId = resolver.resolveStop(s.stopId);
  stats.stop(s.stopId, stopId !== null);
  if (s.stopId !== null && stopId === null) stats.unresolved("stop-not-in-static");
  // The stop-update match rate measures STOP matching within RESOLVED trips; updates of unresolved
  // trips are already counted as trip failures and must not be blamed on stop matching twice.
  if (res?.ok) stats.stuTotal++;
  const sr = stopSr(s.scheduleRelationship);
  let matched = res?.ok ? matchStopTime(res.stopTimes, stopId, s.stopSequence) : null;
  let platformChanged = false;
  if (!matched && res?.ok && s.stopSequence === null) {
    matched = resolver.matchByParentStation(res.stopTimes, stopId);
    platformChanged = matched !== null;
  }
  if (matched) stats.stuMatched++;
  else if (res?.ok) stats.unresolved("stop-time-update-unmatched");

  let arrivalDelay: number | null = null;
  let departureDelay: number | null = null;
  let delaySource: RtStopTimeUpdate["delaySource"] = null;
  const servesStop = sr === "SCHEDULED" || sr === "UNSCHEDULED";
  if (servesStop) {
    const semantics = resolver.config?.delaySemantics ?? "delay-field";
    const feedArr = s.arrival?.delay ?? null;
    const feedDep = s.departure?.delay ?? null;
    if (semantics === "delay-field" && (feedArr !== null || feedDep !== null)) {
      arrivalDelay = feedArr;
      departureDelay = feedDep;
      delaySource = "feed";
    } else if (matched && res?.ok && matched.interpolated) {
      // The scheduled time here was interpolated at ingest (not published): a delay against it
      // would be partly invented, so none is derived.
      if ((s.arrival?.time ?? s.departure?.time ?? null) !== null) stats.unresolved("scheduled-time-interpolated");
    } else if (matched && res?.ok) {
      const arrT = s.arrival?.time ?? null;
      const depT = s.departure?.time ?? null;
      if (arrT !== null) arrivalDelay = arrT - resolver.scheduledEpoch(res.startDate, matched.arrivalSeconds);
      if (depT !== null) departureDelay = depT - resolver.scheduledEpoch(res.startDate, matched.departureSeconds);
      // A derived "delay" of hours is a service-day mismatch, not a delay: refuse it rather than report it.
      if (arrivalDelay !== null && Math.abs(arrivalDelay) > MAX_PLAUSIBLE_DERIVED_DELAY_S) {
        arrivalDelay = null;
        stats.unresolved("implausible-derived-delay");
      }
      if (departureDelay !== null && Math.abs(departureDelay) > MAX_PLAUSIBLE_DERIVED_DELAY_S) {
        departureDelay = null;
        stats.unresolved("implausible-derived-delay");
      }
      if (arrivalDelay !== null || departureDelay !== null) delaySource = "derived-from-schedule";
    }
  }
  return {
    rtStopId: s.stopId,
    stopId,
    stopSequence: s.stopSequence ?? matched?.stopSequence ?? null,
    arrivalTime: s.arrival?.time ?? null,
    departureTime: s.departure?.time ?? null,
    arrivalDelay,
    departureDelay,
    delaySource,
    scheduleRelationship: sr,
    ...(platformChanged ? { platformChanged: true } : {}),
  };
}

export function normalizeTripUpdates(
  feed: DecodedFeed,
  resolver: EntityResolver,
  nowEpoch: number,
  opts: NormalizeOptions = {},
): Normalized<RtTripUpdate> {
  const stats = new StatsBuilder();
  const items: RtTripUpdate[] = [];
  const ref = feed.timestamp ?? nowEpoch;
  for (const tu of feed.tripUpdates) {
    if (!resolver.tripInScope(tu.trip.tripId) || !resolver.routeInScope(tu.trip.routeId)) {
      stats.outOfScope++;
      continue;
    }
    let res = resolver.resolveTrip(tu.trip.tripId, tu.trip.startDate, tu.timestamp ?? ref, hintsFrom(tu.stopTimeUpdates, resolver));
    stats.trip(res.ok, res.ok ? undefined : res.reason);
    if (res.ok && res.matchedBy) stats.unresolved("trip-matched-by-train-number");
    const shift = dayShift(tu.delay ?? tu.stopTimeUpdates.find((x) => x.arrival?.delay != null)?.arrival?.delay ?? null);
    const fix = (d: number | null) => (d === null || shift === 0 ? d : d - shift * DAY_S);
    if (shift !== 0) stats.unresolved("delay-day-shifted");
    let startDate = res.ok ? res.startDate : tu.trip.startDate;
    if (shift !== 0 && res.ok) {
      const day = addDays(res.startDate, shift);
      // An inferred day already nearest to the train's run (the resolver's choice) is not moved again; the delay is still corrected.
      const keep = res.startDateSource === "inferred" && resolver.runDistance(res.stopTimes, res.startDate, ref) <= resolver.runDistance(res.stopTimes, day, ref);
      // Moved: that day's run of the same train, so boards and the planner (which match trip and day) find it too.
      const trip = keep ? null : resolver.sameRunOn(res.trip, day);
      if (!keep) startDate = day;
      if (trip && trip !== res.trip) res = { ...res, trip, stopTimes: resolver.stopTimes(trip.tripId) };
    }
    const stus = tu.stopTimeUpdates.map((s) => normalizeStu(s, res, resolver, stats));
    items.push({
      entityId: tu.entityId,
      rtTripId: tu.trip.tripId,
      tripId: res.ok ? res.trip.tripId : null,
      routeId: res.ok ? res.trip.routeId : null,
      startDate,
      startDateSource: res.ok ? res.startDateSource : tu.trip.startDate !== null ? "feed" : null,
      scheduleRelationship: tripSr(tu.trip.scheduleRelationship),
      tripDelay: fix(tu.delay),
      stopTimeUpdates: shift ? stus.map((x) => (x.delaySource === "feed" ? { ...x, arrivalDelay: fix(x.arrivalDelay), departureDelay: fix(x.departureDelay) } : x)) : stus,
      vehicleLabel: tu.vehicleLabel,
      platformHint: parsePlatformHint(tu.vehicleLabel, opts.platformPattern ?? null),
      timestamp: tu.timestamp,
      ...(res.ok && res.matchedBy ? { matchedBy: res.matchedBy } : {}),
    });
  }
  return { items, stats: stats.build() };
}

/**
 * Scope of one selector. Stop-only selectors: a stop found in the store is in scope iff it lies in
 * the region bbox (then it resolves). A stop NOT in the store has no coordinates (GTFS-RT selectors
 * carry none), so its scope cannot be decided: with `stopOnlyOutsideStoreIsOutOfScope` it is
 * "unknown" — dropped but counted separately; otherwise it stays in scope and counts as unresolved.
 */
function selectorScope(s: RawEntitySelector, resolver: EntityResolver): "in" | "out" | "unknown" {
  if (s.trip?.tripId) return resolver.tripInScope(s.trip.tripId) ? "in" : "out";
  if (s.trip?.routeId || s.routeId) return resolver.routeInScope(s.trip?.routeId ?? s.routeId) ? "in" : "out";
  if (s.stopId) {
    const st = resolver.resolveStop(s.stopId);
    if (st !== null) return resolver.stopInRegion(st) ? "in" : "out";
    return resolver.stopOnlyOutsideStoreIsOutOfScope ? "unknown" : "in";
  }
  return "in";
}

function resolveTripDescriptor(t: RawTripDescriptor | null, resolver: EntityResolver, ref: number): TripResolution | null {
  if (!t || t.tripId === null) return null;
  return resolver.resolveTrip(t.tripId, t.startDate, ref);
}

export function normalizeAlerts(
  feed: DecodedFeed,
  resolver: EntityResolver,
  nowEpoch: number,
  opts: NormalizeOptions = {},
): Normalized<RtAlert> {
  const text = opts.alertTextEncoding === "html-entities" ? decodeTranslations : stripUnsafeTranslations;
  const stats = new StatsBuilder();
  const items: RtAlert[] = [];
  const ref = feed.timestamp ?? nowEpoch;
  for (const a of feed.alerts) {
    const scopes = a.informedEntities.map((s) => selectorScope(s, resolver));
    const scoped = a.informedEntities.filter((_, i) => scopes[i] === "in");
    const dropped = a.informedEntities.length - scoped.length;
    stats.stopOnlyScopeUnknown += scopes.filter((x) => x === "unknown").length;
    if (resolver.hasScope && scoped.length === 0) {
      stats.outOfScope++;
      continue;
    }
    stats.outOfScope += dropped;
    const informedEntities: RtInformedEntity[] = scoped.map((s) => {
      stats.ieTotal++;
      const rtRouteId = s.routeId ?? s.trip?.routeId ?? null;
      const tripRes = resolveTripDescriptor(s.trip, resolver, ref);
      const routeId = rtRouteId !== null ? resolver.resolveRoute(rtRouteId) : tripRes?.ok ? tripRes.trip.routeId : null;
      const stopId = resolver.resolveStop(s.stopId);
      if (s.stopId !== null) stats.stop(s.stopId, stopId !== null);
      const reasons: string[] = [];
      if (tripRes && !tripRes.ok) reasons.push(tripRes.reason);
      if (rtRouteId !== null && routeId === null) reasons.push("route-not-in-static");
      if (s.stopId !== null && stopId === null) reasons.push("stop-not-in-static");
      if (s.agencyId !== null && !s.trip && !rtRouteId && !s.stopId) reasons.push("agency-only-selector");
      const resolved = reasons.length === 0 && (tripRes !== null || rtRouteId !== null || s.stopId !== null);
      if (resolved) stats.ieResolved++;
      else for (const r of reasons.length ? reasons : ["empty-selector"]) stats.unresolved(r);
      return {
        agencyId: s.agencyId,
        rtRouteId,
        routeId,
        rtStopId: s.stopId,
        stopId,
        rtTripId: s.trip?.tripId ?? null,
        tripId: tripRes?.ok ? tripRes.trip.tripId : null,
        startDate: s.trip?.startDate ?? null,
        resolved,
      };
    });
    items.push({
      entityId: a.entityId,
      cause: a.cause,
      effect: a.effect,
      header: text(a.header),
      description: text(a.description),
      url: httpUrlsOnly(stripUnsafeTranslations(a.url)),
      activePeriods: a.activePeriods,
      informedEntities,
    });
  }
  return { items, stats: stats.build() };
}

export function normalizeVehiclePositions(
  feed: DecodedFeed,
  resolver: EntityResolver,
  nowEpoch: number,
  opts: NormalizeOptions = {},
): Normalized<RtVehiclePosition> {
  const stats = new StatsBuilder();
  const items: RtVehiclePosition[] = [];
  const ref = feed.timestamp ?? nowEpoch;
  for (const v of feed.vehiclePositions) {
    const rtTripId = v.trip?.tripId ?? null;
    if (!resolver.tripInScope(rtTripId) || !resolver.routeInScope(v.trip?.routeId ?? null)) {
      stats.outOfScope++;
      continue;
    }
    const res = resolveTripDescriptor(v.trip, resolver, v.timestamp ?? ref);
    if (res) stats.trip(res.ok, res.ok ? undefined : res.reason);
    else stats.vehiclesWithoutTrip++;
    if (res?.ok && res.matchedBy) stats.unresolved("trip-matched-by-train-number");
    const stopId = resolver.resolveStop(v.stopId);
    stats.stop(v.stopId, stopId !== null);
    items.push({
      entityId: v.entityId,
      rtTripId,
      tripId: res?.ok ? res.trip.tripId : null,
      lat: v.lat,
      lon: v.lon,
      rtStopId: v.stopId,
      stopId,
      currentStatus: v.currentStatus,
      timestamp: v.timestamp,
      vehicleId: v.vehicleId,
      vehicleLabel: v.vehicleLabel,
      platformHint: parsePlatformHint(v.vehicleLabel, opts.platformPattern ?? null),
      ...(res?.ok ? { startDate: res.startDate } : {}),
    });
  }
  return { items, stats: stats.build() };
}

export function normalizeStopArrivals(
  stopCode: string,
  arrivals: RawStopArrival[],
  resolver: EntityResolver,
  fetchedAtEpoch: number,
): Normalized<RtStopArrival> {
  const stats = new StatsBuilder();
  const stopId = resolver.resolveStop(stopCode);
  stats.stop(stopCode, stopId !== null);
  if (stopId === null) stats.unresolved("stop-code-not-unique-or-absent");
  const items: RtStopArrival[] = [];
  for (const a of arrivals) {
    // The source attributes this entry to another operator's namespace: never report it as this
    // operator's prediction (it is counted, not shown).
    if (a.foreignNamespace) {
      stats.unresolved(`other-operator-namespace:${a.foreignNamespace}`);
      continue;
    }
    items.push(toStopArrival(a));
  }
  return { items, stats: stats.build() };

  function toStopArrival(a: RawStopArrival): RtStopArrival {
    if (a.absoluteArrival !== null) {
      return {
        sourceStopKey: stopCode,
        stopId,
        routeShortName: a.routeShortName,
        destination: a.destination === null ? null : stripUnsafe(a.destination),
        secondsToArrival: a.absoluteArrival - fetchedAtEpoch,
        predictedArrival: a.absoluteArrival,
        predictedArrivalSource: "absolute",
        ...(a.directionId !== undefined ? { directionId: a.directionId } : {}),
      };
    }
    return {
      sourceStopKey: stopCode,
      stopId,
      routeShortName: a.routeShortName,
      destination: a.destination === null ? null : stripUnsafe(a.destination),
      secondsToArrival: a.secondsToArrival,
      predictedArrival: a.secondsToArrival !== null ? fetchedAtEpoch + a.secondsToArrival : null,
      predictedArrivalSource: a.secondsToArrival !== null ? "relative-to-fetch" : null,
      ...(a.directionId !== undefined ? { directionId: a.directionId } : {}),
    };
  }
}

/**
 * Structured (non-GTFS-RT) alerts → RtAlert. Every selector is resolved through the feed's entity
 * scopes; a selector counts as resolved only if every part it names (line, stop) resolved.
 * Unresolved parts stay null and are counted by reason.
 */
export function normalizeStructuredAlerts(alerts: RawStructuredAlert[], resolver: StructuredScopeResolver): Normalized<RtAlert> {
  const stats = new StatsBuilder();
  const items: RtAlert[] = alerts.map((a) => {
    const informedEntities: RtInformedEntity[] = a.selectors.map((sel) => {
      stats.ieTotal++;
      const reasons: string[] = [];
      if (!resolver.hasScope(sel.scope)) reasons.push("selector-scope-not-configured");
      const routeId = sel.routeShortName !== null ? resolver.route(sel.scope, sel.routeShortName) : null;
      if (sel.routeShortName !== null && routeId === null) reasons.push("route-not-in-static");
      const stopHit = sel.stopCode !== null || sel.stopName !== null ? resolver.stop(sel.scope, sel.stopCode, sel.stopName, routeId) : null;
      if (sel.stopCode !== null) stats.stop(`${sel.scope}:${sel.stopCode}`, stopHit !== null);
      if ((sel.stopCode !== null || sel.stopName !== null) && stopHit === null) reasons.push("stop-not-in-static");
      if (sel.routeShortName === null && sel.stopCode === null && sel.stopName === null) reasons.push("empty-selector");
      const resolved = reasons.length === 0;
      // A selector naming a stop that did not resolve must not widen into a line-wide entity:
      // the line is kept as published (rtRouteId) but not attached.
      const stopUnresolved = (sel.stopCode !== null || sel.stopName !== null) && stopHit === null;
      if (resolved) stats.ieResolved++;
      else for (const r of [...new Set(reasons)]) stats.unresolved(r);
      return {
        agencyId: null,
        rtRouteId: sel.routeShortName,
        routeId: stopUnresolved ? null : routeId,
        rtStopId: sel.stopCode,
        stopId: stopHit?.stopId ?? null,
        rtTripId: null,
        startDate: null,
        tripId: null,
        resolved,
        ...(stopUnresolved && routeId !== null ? { unlocatedRouteId: routeId } : {}),
      };
    });
    return {
      entityId: a.entityId,
      cause: a.cause,
      effect: a.effect,
      header: stripUnsafeTranslations(a.header),
      description: stripUnsafeTranslations(a.description),
      url: httpUrlsOnly(stripUnsafeTranslations(a.url)),
      activePeriods: a.activePeriods,
      informedEntities,
      sourceCodes: a.sourceCodes,
    };
  });
  return { items, stats: stats.build() };
}
