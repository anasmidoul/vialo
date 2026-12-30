/**
 * Nearby stops from a ONE-SHOT, user-authorized location. The coordinates are only read inside this
 * call: they are not stored, logged, cached or echoed in the result.
 */
import { accessOnlyOperators, boardCore, operatorCoverages } from "./board.js";
import { toLocal } from "../core/time.js";
import { RequestContext } from "./context.js";
import { boardPhrases } from "./phrases.js";
import type { DepartureStatus, LocationRefusal, NearbyResult, NearbyStop, OperatorCoverage, StopsDeps } from "./types.js";
import { reportsTimetableGaps, timetableGapsAt } from "../store/gaps.js";
import { REPLAY_LABEL, checkLocation, expiredFor, isReplay, modeOf, operatorOf, sortLines, stopFamily, thinServiceNotes } from "./util.js";

const NEXT_DEPARTURES = 3;
/** Cap on station groups examined, so the call stays fast in dense areas. */
const MAX_GROUPS_EXAMINED = 40;

function mergeCoverages(all: OperatorCoverage[][]): OperatorCoverage[] {
  const by = new Map<string, OperatorCoverage>();
  for (const oc of all.flat()) {
    const prev = by.get(oc.operatorId);
    if (!prev) {
      by.set(oc.operatorId, { ...oc, feeds: [...oc.feeds], counts: { ...oc.counts } });
      continue;
    }
    for (const [k, v] of Object.entries(oc.counts)) prev.counts[k as DepartureStatus] = (prev.counts[k as DepartureStatus] ?? 0) + v;
    for (const f of oc.feeds) if (!prev.feeds.some((x) => x.feedId === f.feedId && x.detail === f.detail)) prev.feeds.push(f);
    // Conservative across stations: live only if live at every station that has departures; any live
    // part next to scheduled rows makes it scheduled-only, flagged partial-live.
    if (oc.coverage === "no-data") continue;
    if (prev.coverage === "no-data") {
      Object.assign(prev, { coverage: oc.coverage, reason: oc.reason, detail: oc.detail });
      continue;
    }
    if (prev.coverage === oc.coverage && prev.reason === oc.reason) continue;
    const anyLive = [prev, oc].some((x) => x.coverage === "live" || x.reason === "partial-live");
    if (!anyLive) continue; // both scheduled-only: keep the first reason
    Object.assign(prev, {
      coverage: "scheduled-only",
      reason: "partial-live",
      detail: `Partly live across nearby stops (${Object.entries(prev.counts).map(([k, v]) => `${v} ${k}`).join(", ")}); check each row's status.`,
    });
  }
  return [...by.values()];
}

export async function nearby(
  deps: StopsDeps,
  args: { lat?: number; lon?: number; radiusM?: number; limit?: number; consent?: boolean; now?: number },
): Promise<NearbyResult | LocationRefusal> {
  const refusal = checkLocation(deps.region, args, deps.coverageName);
  if (refusal) return refusal;
  const { store, region } = deps;
  const radiusM = Math.min(Math.max(args.radiusM ?? 500, 50), 2000);
  const limit = Math.min(Math.max(args.limit ?? 10, 1), 20);
  const now = args.now ?? Math.floor(Date.now() / 1000);

  // Group platforms under their station; group distance = its closest member.
  const groups = new Map<string, number>();
  for (const s of store.nearbyStops(args.lat!, args.lon!, radiusM, 400)) {
    const key = s.parentStation ?? s.stopId;
    if (!groups.has(key)) groups.set(key, s.distanceM);
  }
  const ctx = new RequestContext(deps);
  const picked: Array<{ stop: NearbyStop; cov: OperatorCoverage[]; live: NearbyResult["liveArrivals"] }> = [];
  let withoutService = 0;
  const noTimetable: NonNullable<NearbyResult["noTimetable"]> = [];
  let examined = 0;
  const pending: Array<Promise<void>> = [];
  // A pole published by several operators is listed once (its first record carries all of them: stopFamily).
  const listed = new Set<string>();
  for (const [id, distanceM] of groups) {
    if (picked.length >= limit || examined >= MAX_GROUPS_EXAMINED) break;
    if (listed.has(id)) continue;
    examined++;
    const station = store.getStop(id);
    if (!station) continue;
    const familyIds = stopFamily(region, store, station);
    for (const f of familyIds) listed.add(f);
    const routes = sortLines(store.routesServingStops(familyIds));
    const family = familyIds.map((x) => store.getStop(x)!);
    // Stations of operators known only from access data (Metro de Madrid): named, so their absence is not read as "no Metro here".
    const accessOnly = accessOnlyOperators(region, store, family, { has: (opId) => routes.some((r) => operatorOf(region, r.routeId, store)?.id === opId) });
    if (accessOnly.length) noTimetable.push({ stopId: id, name: station.name, distanceM: Math.round(distanceM), operatorIds: accessOnly.map((o) => o.id) });
    if (routes.length === 0) {
      withoutService++;
      continue;
    }
    const ops = new Map<string, { operatorId: string | null; name: string | null }>();
    for (const r of routes) {
      const op = operatorOf(region, r.routeId, store) ?? operatorOf(region, id, store);
      const key = op?.id ?? `agency:${r.agencyId}`;
      ops.set(key, { operatorId: op?.id ?? null, name: op?.name ?? `${r.agencyName || r.agencyId} (no live data configured)` });
    }
    const entry: NearbyStop = {
      stopId: id,
      name: station.name,
      distanceM: Math.round(distanceM),
      walkingMinutes: Math.max(1, Math.ceil((distanceM * region.planner.walkDetourFactor) / region.planner.walkSpeedMps / 60)),
      operators: [...ops.values()],
      lines: routes.map((r) => ({ shortName: r.shortName, mode: modeOf(r.routeType), operatorId: (operatorOf(region, r.routeId, store) ?? operatorOf(region, id, store))?.id ?? null })),
      platformIds: familyIds,
      nextDepartures: [],
    };
    const slot = { stop: entry, cov: [] as OperatorCoverage[], live: [] as NearbyResult["liveArrivals"] };
    picked.push(slot);
    pending.push(
      boardCore(ctx, family, now, 60, NEXT_DEPARTURES).then((core) => {
        slot.stop.nextDepartures = core.rows;
        slot.cov = operatorCoverages(core);
        slot.live = core.liveArrivals;
      }),
    );
  }
  await Promise.all(pending);
  const stops = picked.map((p) => p.stop);
  const cov = await ctx.coverages(mergeCoverages(picked.map((p) => p.cov)));
  const describe = (s: NearbyStop) => {
    const lines = [...new Set(s.lines.map((l) => `${l.mode} ${l.shortName ?? ""}`.trim()))].join(", ");
    const n = s.nextDepartures.find((r) => r.status !== "canceled" && r.status !== "canceled-at-this-stop");
    const next = n
      ? ` — next ${n.routeShortName ?? ""}${n.destination ? ` to ${n.destination}` : ""} at ${n.liveLocal ?? n.scheduledLocal} (${n.status === "live" ? "live" : n.status === "live-propagated" ? "live estimate" : n.scheduledLabel + " only"}${n.liveTime !== null && n.operatorId && isReplay(region, n.operatorId) ? ` ${REPLAY_LABEL}` : ""})`
      : " — no departure in the next hour";
    return `${s.name} (${lines}) ${s.distanceM} m, ~${s.walkingMinutes} min walk${next}`;
  };
  const opIds = new Set(stops.flatMap((s) => s.operators.map((o) => o.operatorId).filter((x): x is string => x !== null)));
  const today = toLocal(now, region.timezone).date;
  const ended = expiredFor(region, store, opIds, today);
  const P = boardPhrases("en");
  const routesHere = new Map(stops.flatMap((s) => store.routesServingStops(s.platformIds)).map((r) => [r.routeId, r]));
  const gaps = reportsTimetableGaps(region) ? timetableGapsAt(store, new Set(routesHere.keys()), today) : [];
  const notes = [
    ...(ended.length ? [P.expired(ended, today)] : []),
    ...gaps.map((g) => P.weekdayGap(g.lines, g.weekdays, g.lastDate)),
    ...thinServiceNotes(region, store, routesHere.values(), today, ended, gaps).map((n) => (n.kind === "thin" ? P.thinService(n.lines) : P.holidayNotInTimetable(n.lines))),
  ];
  const noTimetableText = [...new Set(noTimetable.flatMap((n) => n.operatorIds))]
    .map((opId) => {
      const at = noTimetable.filter((n) => n.operatorIds.includes(opId)).slice(0, 3);
      return ` ${region.operators.find((o) => o.id === opId)?.name ?? opId}: no valid timetable and no open live data, so no departures are listed for ${at.map((n) => `${n.name} [${n.stopId}] ${n.distanceM} m`).join(", ")}.`;
    })
    .join("");
  const summary = `${notes.map((n) => `${n} `).join("")}${
    stops.length
      ? `Closest public transport within ${radiusM} m: ${stops.slice(0, 5).map(describe).join("; ")}. ${cov.coverageNote}`
      : `No served stop within ${radiusM} m. Try a larger radius, or give a place or stop name.`
  }${noTimetableText}`;
  return {
    status: "ok",
    ...cov,
    radiusM,
    stops,
    omitted: { beyondLimit: Math.max(0, groups.size - examined), withoutService },
    ...(noTimetable.length ? { noTimetable } : {}),
    liveArrivals: picked.flatMap((p) => p.live),
    notes,
    summary,
  };
}
