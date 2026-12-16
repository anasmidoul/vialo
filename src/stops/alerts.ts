/** Service alerts relevant to a stop or to the area around a one-shot location. */
import { isServiceDate } from "../core/time.js";
import type { RtInformedEntity } from "../realtime/types.js";
import { RequestContext } from "./context.js";
import type { AlertsResult, LocationRefusal, OperatorAlerts, OperatorCoverage, StopAlert, StopsDeps } from "./types.js";
import { REPLAY_LABEL, UNCONFIGURED, checkLocation, entranceOperator, freshness, isReplay, localTime, operatorOf, pickText, stopFamily, unconfiguredAgencies, unconfiguredName } from "./util.js";
import type { RouteRow } from "../store/types.js";
import type { RealtimeFeedConfig, RegionConfig } from "../config/types.js";
import { namesNoLineStopOrTrain, operatorAlertFeeds, relevantAlertFeeds } from "../realtime/alert-feeds.js";
import { quoteAlert } from "../realtime/alert-text.js";

const MAX_ALERTS_PER_OPERATOR = 20;

/** What an area/stop is made of, for matching alert informed entities. */
export interface AlertScope {
  /** The stops, their station (parent_station) and, for a stop, its sibling platforms. */
  stopIds: Set<string>;
  routeIds: Set<string>;
  /**
   * The trips listed in the answer (a board's departures), each with the service date(s) of its listed
   * run(s): a trip-specific alert matches only these runs. null = no departure list (stop / area
   * alerts): a trip-specific alert at a stop in scope is listed with its date, labelled `trip:` (it
   * applies to that train's run on that date only, never to its whole line or every service day).
   */
  tripIds: Map<string, Set<string>> | null;
}

/**
 * How an informed entity concerns the scope: a match label (`trip:<id>[@stop:<id>]@date:<YYYYMMDD>`
 * for a train's run), `unresolved-trip:…` (a train id the timetable does not know) or `undated-trip:…`
 * (a known train but no service date to tell which day's run) at a stop or on a line in scope — both
 * kept and reported, never widened — or null. An unknown train naming no stop and no line, in a feed of
 * an operator serving the scope, is `unresolved-trip:<id>@no-stop-or-line`: applicability undetermined.
 */
export function matchEntity(deps: StopsDeps, scope: AlertScope, ie: RtInformedEntity): string | null {
  // GTFS-RT EntitySelector fields are AND-ed. A selector naming a trip applies to that trip only (at
  // that stop, when it names one) — never to every train of its line, even when the line is known.
  if (ie.rtTripId !== null) {
    const at = ie.stopId !== null ? `@stop:${ie.stopId}` : "";
    if (ie.tripId === null) {
      // Nothing to place it by: kept as unresolved (never dropped, never widened to the stop or line).
      if (ie.stopId === null && ie.routeId === null) return `unresolved-trip:${ie.rtTripId}@no-stop-or-line`;
      const near = ie.stopId !== null ? scope.stopIds.has(ie.stopId) : ie.routeId !== null && scope.routeIds.has(ie.routeId);
      return near ? `unresolved-trip:${ie.rtTripId}${at || `@route:${ie.routeId}`}` : null;
    }
    if (ie.stopId !== null && !scope.stopIds.has(ie.stopId)) return null;
    // A trip id names one run per service day: a run is identified only with a date (alert AND departure).
    const date = isServiceDate(ie.startDate) ? ie.startDate : null;
    if (scope.tripIds !== null) {
      const dates = scope.tripIds.get(ie.tripId);
      if (!dates) return null;
      if (date === null || ![...dates].some(isServiceDate)) return `undated-trip:${ie.tripId}${at}`;
      return dates.has(date) ? `trip:${ie.tripId}${at}@date:${date}` : null;
    }
    // No stop named and no departure list: only when the trip calls at a stop in scope.
    if (ie.stopId === null && !deps.store.tripStopTimes(ie.tripId).some((st) => scope.stopIds.has(st.stopId))) return null;
    return date === null ? `undated-trip:${ie.tripId}${at}` : `trip:${ie.tripId}${at}@date:${date}`;
  }
  // A selector naming a line AND a stop means "this line at that stop", so it matches only when BOTH
  // are in scope (never on the stop alone, never line-wide).
  if (ie.stopId && ie.routeId) return scope.stopIds.has(ie.stopId) && scope.routeIds.has(ie.routeId) ? `route:${ie.routeId}@stop:${ie.stopId}` : null;
  if (ie.stopId) return scope.stopIds.has(ie.stopId) ? `stop:${ie.stopId}` : null;
  if (ie.routeId && scope.routeIds.has(ie.routeId)) return `route:${ie.routeId}`;
  return null;
}

/** A train that could not be identified (`unresolved-trip:` / `undated-trip:`): kept, never placed. */
const unplaced = (m: string) => /^(unresolved|undated)-trip:/.test(m);
/** matchedBy label of an alert that names no line, stop or train (e.g. network-wide). */
export const NO_LINE_OR_STOP = "no-line-or-stop-named";
export const namesNothing = (a: StopAlert) => a.matchedBy.includes(NO_LINE_OR_STOP);
const namesTrainsOnly = (matchedBy: string[]) => matchedBy.every((m) => m.startsWith("trip:") || unplaced(m));
/** Service dates of the train runs an alert names (`…@date:YYYYMMDD`), sorted. */
const datesOf = (matchedBy: string[]) => [...new Set(matchedBy.flatMap((m) => /@date:(\d{8})$/.exec(m)?.[1] ?? []))].sort();

/**
 * Alerts of one operator that name the scope, active within [now, horizon]: one entry per alert feed
 * that covers the scope (an operator with metro and bus alert feeds gets one entry per network, each
 * with its own coverage). Identical texts are merged.
 */
export async function operatorAlerts(ctx: RequestContext, opId: string, scope: AlertScope, now: number, horizon: number): Promise<OperatorAlerts[]> {
  const { deps } = ctx;
  const op = deps.region.operators.find((o) => o.id === opId)!;
  const all = operatorAlertFeeds(deps.region, opId);
  if (all.length <= 1) return [await feedAlerts(ctx, opId, all[0], op.name, scope, now, horizon)];
  const feeds = relevantAlertFeeds(deps.region, opId, scope);
  if (feeds.length === 0) {
    const detail = `None of ${op.name}'s alert feeds (${all.map((f) => f.scopeLabel ?? f.id).join(", ")}) covers these stops or lines. Absence of alerts here means nothing is known, not that service is normal.`;
    return [{ operatorId: opId, name: op.name, feedId: "", coverage: "no-data", reason: "no-feed-for-scope", detail, provenance: null, alerts: [], unlocatedAlerts: [] }];
  }
  return Promise.all(feeds.map((f) => feedAlerts(ctx, opId, f, `${op.name} — ${f.scopeLabel ?? f.id} alerts`, scope, now, horizon)));
}

async function feedAlerts(
  ctx: RequestContext,
  opId: string,
  feed: RealtimeFeedConfig | undefined,
  name: string,
  scope: AlertScope,
  now: number,
  horizon: number,
): Promise<OperatorAlerts> {
  const { deps } = ctx;
  const tz = deps.region.timezone;
  const langs = deps.region.operatorLanguages?.[opId] ?? deps.region.languages ?? [];
  const op = deps.region.operators.find((o) => o.id === opId)!;
  const snap = await ctx.alerts(opId, feed?.id);
  const byText = new Map<string, StopAlert>();
  const unlocated = new Map<string, StopAlert>();
  // Board only: notices for trains at these stops that are not among the listed departures (not shown).
  const otherTrains = new Set<string>();
  if (snap.coverage !== "no-data") {
    for (const a of snap.items) {
      const periods = a.activePeriods;
      const overlaps = periods.length === 0 || periods.some((p) => (p.start ?? -Infinity) <= horizon && (p.end ?? Infinity) >= now);
      if (!overlaps) continue;
      const labels = [...new Set(a.informedEntities.map((ie) => matchEntity(deps, scope, ie)).filter((m): m is string => m !== null))];
      let matchedBy = labels.filter((m) => !unplaced(m));
      // Not placed here: on a line here at a stop that could not be located, or a train that could not be
      // identified (not in the timetable, or no service date) at a stop / on a line here. Kept, not widened.
      const lost = matchedBy.length === 0
        ? [
            ...labels,
            ...new Set(a.informedEntities.flatMap((ie) => (ie.unlocatedRouteId && scope.routeIds.has(ie.unlocatedRouteId) ? [`line-with-unlocated-stop:${ie.unlocatedRouteId}`] : []))),
            // Names no line, stop or train (e.g. network-wide): may concern any stop, so kept, never placed.
            ...(namesNoLineStopOrTrain(a.informedEntities) ? [NO_LINE_OR_STOP] : []),
          ]
        : [];
      if (matchedBy.length === 0 && lost.length === 0) {
        if (scope.tripIds !== null && a.informedEntities.some((ie) => ie.tripId !== null && ie.stopId !== null && scope.stopIds.has(ie.stopId))) otherTrains.add(a.entityId);
        continue;
      }
      const target = matchedBy.length ? byText : unlocated;
      if (matchedBy.length === 0) matchedBy = lost;
      const header = pickText(a.header, langs);
      const desc = pickText(a.description, langs);
      const key = `${header.text}|${desc.text}`;
      const prev = target.get(key);
      if (prev) {
        prev.mergedCount++;
        prev.tripSpecific &&= namesTrainsOnly(matchedBy);
        prev.serviceDates = [...new Set([...prev.serviceDates, ...datesOf(matchedBy)])].sort();
        prev.matchedBy = [...new Set([...prev.matchedBy, ...matchedBy])].slice(0, 10);
        continue;
      }
      const cause = a.cause && a.cause !== "UNKNOWN_CAUSE" ? a.cause : null;
      const effect = a.effect && a.effect !== "UNKNOWN_EFFECT" ? a.effect : null;
      target.set(key, {
        operatorId: opId,
        alertId: a.entityId,
        header: header.text,
        description: desc.text,
        language: header.lang ?? desc.lang,
        url: pickText(a.url, langs).text,
        cause,
        effect,
        causeEffectNote:
          cause === null && effect === null
            ? "The operator published no cause or effect (UNKNOWN/UNKNOWN): this is a free-text notice, not a classified disruption."
            : null,
        activePeriods: periods.map((p) => ({
          start: p.start === null ? null : localTime(p.start, tz).iso,
          end: p.end === null ? null : localTime(p.end, tz).iso,
        })),
        activeNow: periods.length === 0 || periods.some((p) => (p.start ?? -Infinity) <= now && (p.end ?? Infinity) >= now),
        matchedBy,
        mergedCount: 1,
        snapshotCoverage: snap.coverage,
        tripSpecific: namesTrainsOnly(matchedBy),
        serviceDates: datesOf(matchedBy),
      });
    }
  }
  const alerts = [...byText.values()].slice(0, MAX_ALERTS_PER_OPERATOR);
  const unlocatedAlerts = [...unlocated.values()].slice(0, MAX_ALERTS_PER_OPERATOR);
  const unnamed = [...unlocated.values()].filter(namesNothing).length;
  const lostNote =
    (unlocated.size - unnamed
      ? ` ${unlocated.size - unnamed} alert(s) on lines here name a stop that could not be located in the timetable data (or a train that could not be identified in it); they are listed under unlocatedAlerts, not placed.`
      : "") +
    (unnamed ? ` ${unnamed} alert(s) name no line and no stop (e.g. a network-wide notice): they may apply here and are listed under unlocatedAlerts, not placed.` : "");
  const undetermined = [...unlocated.values()].filter((a) => a.matchedBy.some((m) => m.endsWith("@no-stop-or-line"))).length;
  const undeterminedNote = undetermined
    ? ` ${undetermined} of them name a train not found in the timetable and no stop or line: whether they apply here cannot be determined.`
    : "";
  const base =
    snap.coverage === "no-data"
      ? `No alert data: ${snap.note.detail}${op.noRealtimeReason && !snap.note.detail.includes(op.noRealtimeReason) ? ` ${op.noRealtimeReason}` : ""} Absence of alerts here means nothing is known, not that service is normal.`
      : snap.coverage === "scheduled-only"
        ? `Alerts listed for reference only — the alert snapshot is not reliable as current: ${snap.note.detail}`
        : alerts.length
          ? `Live alert feed: ${byText.size} relevant alert text(s).`
          : "Live alert feed checked: no current alert names these stops or lines.";
  const otherNote = otherTrains.size ? ` ${otherTrains.size} more alert(s) at these stops apply only to specific trains that are not among the listed departures; not shown.` : "";
  const detail = base + lostNote + undeterminedNote + otherNote;
  return { operatorId: opId, name, feedId: snap.feedId, coverage: snap.coverage, reason: snap.note.reason, detail, provenance: snap.provenance, alerts, unlocatedAlerts };
}

/** Lines of agencies no configured operator owns: no alert source, stated as unknown (never "no disruption"). */
function unconfiguredAlerts(deps: StopsDeps, routes: RouteRow[]): OperatorAlerts[] {
  const agencies = unconfiguredAgencies(deps.region, deps.store, routes);
  if (agencies.length === 0) return [];
  return [
    {
      operatorId: UNCONFIGURED,
      name: unconfiguredName(agencies),
      coverage: "no-data",
      reason: "no-live-source-configured",
      detail: "No alert feed for these operators (static timetable only). Absence of alerts here means nothing is known, not that service is normal.",
      provenance: null,
      alerts: [],
      unlocatedAlerts: [],
      feedId: "",
    },
  ];
}

/** "for a specific train on 2026-12-11 only": a dated train alert never reads as every service day. */
export const trainsOn = (dates: string[]) =>
  `for a specific train${dates.length ? ` on ${dates.map((d) => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`).join(", ")}` : " (service day not identified)"} only`;

export function alertsSummary(region: RegionConfig, prefix: string, ops: OperatorAlerts[], now: number): string {
  const parts = ops.map((o) => {
    // An operator without an alert feed, or one whose feed gave nothing usable this time (fetch failed, no credentials).
    if (o.coverage === "no-data") return `${o.name}: ${o.feedId ? "alert feed not usable now" : "no alert feed available"} (${o.reason}) — unknown, not "no disruption".`;
    const stale = `${o.coverage === "scheduled-only" ? " (snapshot not reliable as current)" : ""}${isReplay(region, o.operatorId) ? ` ${REPLAY_LABEL}` : ""}`;
    const located = o.unlocatedAlerts.filter((a) => !namesNothing(a));
    const unnamed = o.unlocatedAlerts.filter(namesNothing);
    const lost =
      (located.length
        ? ` ${located.length} more alert(s) on lines here name a stop that could not be located, e.g. ${quoteAlert(located[0]!.header, located[0]!.description)} (stops and trains that could not be identified are kept under unlocatedAlerts, not placed).`
        : "") +
      (unnamed.length
        ? ` ${unnamed.length} more alert(s) name no line and no stop (e.g. a network-wide notice) and may apply here, e.g. ${quoteAlert(unnamed[0]!.header, unnamed[0]!.description)}.`
        : "");
    const age = freshness(o.provenance, now);
    const aged = age ? ` Alert snapshot ${age}.` : "";
    // A non-live snapshot may hold alerts whose selectors did not resolve, so "none matched" is all that is known.
    if (o.alerts.length === 0)
      return `${o.name}: ${o.coverage === "scheduled-only" || lost ? "no alert matched these stops or lines" : "no current alert"}${stale}.${lost}${aged}`;
    const first = o.alerts
      .slice(0, 2)
      .map((a) => `${quoteAlert(a.header, a.description)}${a.tripSpecific ? ` (${trainsOn(a.serviceDates)})` : ""}${a.causeEffectNote ? " (no cause/effect published)" : ""}`)
      .join("; ");
    return `${o.name}: ${o.alerts.length} alert(s)${stale}, e.g. ${first}.${lost}${aged}`;
  });
  return `${prefix} ${parts.join(" ")}`;
}

/**
 * One coverage row per operator. An operator with several alert feeds (metro, bus) is "live" only if
 * every feed consulted is; a mix is "scheduled-only" with reason "partial-live" and each feed's own
 * status in `feeds`, so the overall label never overstates.
 */
export function alertCoverages(region: RegionConfig, ops: OperatorAlerts[]): OperatorCoverage[] {
  const out: OperatorCoverage[] = [];
  for (const id of [...new Set(ops.map((o) => o.operatorId))]) {
    const mine = ops.filter((o) => o.operatorId === id);
    const feeds = mine.map((o) => ({ feedId: o.feedId || (o.provenance?.feedId ?? ""), kind: "alerts", coverage: o.coverage, reason: o.reason, detail: o.detail }));
    if (mine.length === 1) {
      const o = mine[0]!;
      out.push({ operatorId: id, name: o.name, coverage: o.coverage, reason: o.reason, detail: o.detail, feeds, counts: {} });
      continue;
    }
    const covs = new Set(mine.map((o) => o.coverage));
    const coverage = covs.size === 1 ? mine[0]!.coverage : covs.has("no-data") && !covs.has("live") && !covs.has("scheduled-only") ? "no-data" : "scheduled-only";
    const reason = covs.size === 1 ? mine[0]!.reason : covs.has("live") ? "partial-live" : (mine.find((o) => o.coverage !== "live")?.reason ?? null);
    out.push({
      operatorId: id,
      name: region.operators.find((o) => o.id === id)?.name ?? mine[0]!.name,
      coverage,
      reason,
      detail: mine.map((o) => `${o.name}: ${o.coverage} — ${o.detail}`).join(" | "),
      feeds,
      counts: {},
    });
  }
  return out;
}

export async function alertsNear(
  deps: StopsDeps,
  args: { lat?: number; lon?: number; radiusM?: number; consent?: boolean; now?: number },
): Promise<AlertsResult | LocationRefusal> {
  const refusal = checkLocation(deps.region, args);
  if (refusal) return refusal;
  const radiusM = Math.min(Math.max(args.radiusM ?? 800, 50), 2000);
  const now = args.now ?? Math.floor(Date.now() / 1000);
  const stops = deps.store.nearbyStops(args.lat!, args.lon!, radiusM, 400);
  const scope: AlertScope = { stopIds: new Set(), routeIds: new Set(), tripIds: null };
  const opIds = new Set<string>();
  for (const s of stops) {
    scope.stopIds.add(s.stopId);
    if (s.parentStation) scope.stopIds.add(s.parentStation);
    const op = operatorOf(deps.region, s.stopId, deps.store);
    if (op) opIds.add(op.id);
  }
  const areaRoutes = deps.store.routesServingStops([...scope.stopIds]);
  for (const r of areaRoutes) {
    scope.routeIds.add(r.routeId);
    const op = operatorOf(deps.region, r.routeId, deps.store);
    if (op) opIds.add(op.id);
  }
  const ctx = new RequestContext(deps);
  const ops = [
    ...(await Promise.all(deps.region.operators.filter((o) => opIds.has(o.id)).map((o) => operatorAlerts(ctx, o.id, scope, now, now + 3600)))).flat(),
    ...unconfiguredAlerts(deps, areaRoutes),
  ];
  const cov = await ctx.coverages(alertCoverages(deps.region, ops));
  const summary = stops.length
    ? alertsSummary(deps.region, `Disruptions within ${radiusM} m (${stops.length} stops, ${scope.routeIds.size} lines checked):`, ops, now)
    : `No public-transport stop within ${radiusM} m, so no alert applies. Try a larger radius or a place name.`;
  return { status: "ok", ...cov, scope: { kind: "area", radiusM, stopsConsidered: stops.length }, operators: ops, summary };
}

export async function alertsForStop(deps: StopsDeps, args: { stopId: string; now?: number }): Promise<AlertsResult> {
  const stop = deps.store.getStop(args.stopId);
  const ctx = new RequestContext(deps);
  if (!stop) {
    const cov = await ctx.coverages([]);
    return { status: "not-found", ...cov, scope: { kind: "stop", stopId: args.stopId, name: "" }, operators: [], summary: `Unknown stop id '${args.stopId}'. Use resolve_stop first to find a valid stop id.` };
  }
  const now = args.now ?? Math.floor(Date.now() / 1000);
  const ids = stopFamily(deps.region, deps.store, stop);
  if (stop.parentStation) ids.push(stop.parentStation);
  const stopRoutes = deps.store.routesServingStops(ids);
  const scope: AlertScope = { stopIds: new Set(ids), routeIds: new Set(stopRoutes.map((r) => r.routeId)), tripIds: null };
  // Every operator running a line here (agency-based when configured), else the stop's own prefix.
  const opIds = new Set([...scope.routeIds].map((r) => operatorOf(deps.region, r, deps.store)?.id).filter((x): x is string => !!x));
  if (opIds.size === 0) {
    const op = operatorOf(deps.region, stop.stopId, deps.store);
    if (op) opIds.add(op.id);
  }
  // A bus interchange that is also a Metro station (entrances from an access-data feed): Metro belongs here too.
  const viaEntrances = entranceOperator(deps.region, deps.store, stop.parentStation ?? stop.stopId);
  if (viaEntrances) opIds.add(viaEntrances.id);
  const ops = [
    ...(await Promise.all(deps.region.operators.filter((o) => opIds.has(o.id)).map((o) => operatorAlerts(ctx, o.id, scope, now, now + 3600)))).flat(),
    ...unconfiguredAlerts(deps, stopRoutes),
  ];
  const cov = await ctx.coverages(alertCoverages(deps.region, ops));
  return {
    status: "ok",
    ...cov,
    scope: { kind: "stop", stopId: stop.stopId, name: stop.name },
    operators: ops,
    summary: alertsSummary(deps.region, `Alerts for ${stop.name}:`, ops, now),
  };
}
