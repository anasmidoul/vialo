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
import type { RtSnapshot, RtTripUpdate, RtVehiclePosition } from "../realtime/types.js";
import { operatorOf } from "../regions/operator-of.js";
import type { RouteRow, StaticStore, StopTimeRow, TripRow } from "../store/types.js";
import type { PositionClass, TrainFeedStatus, TrainLabel, TrainNoteCode, TrainPosition, TrainStopView, TrainView } from "./types.js";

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
  cancelled: boolean;
  scheduledTrip: boolean;
  vps: RtVehiclePosition[];
}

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
export function collectLive(store: StaticStore, inputs: OperatorLive[]): { accs: Map<string, Acc>; unmatched: Map<string, { tu: number; vp: number }> } {
  const accs = new Map<string, Acc>();
  const unmatched = new Map<string, { tu: number; vp: number }>();
  const acc = (live: OperatorLive, number: string, date: string): Acc => {
    const key = `${live.op.id}|${number}|${date}`;
    let a = accs.get(key);
    if (!a) accs.set(key, (a = { live, number, date, tripIds: new Set(), delay: null, cancelled: false, scheduledTrip: false, vps: [] }));
    return a;
  };
  for (const live of inputs) {
    const um = { tu: 0, vp: 0 };
    unmatched.set(live.op.id, um);
    if (live.tu?.coverage === "live") {
      for (const tu of live.tu.items) {
        const trip = tu.tripId ? store.getTrip(tu.tripId) : undefined;
        if (!trip?.shortName || !tu.startDate) {
          um.tu++;
          continue;
        }
        const a = acc(live, trip.shortName, tu.startDate);
        a.tripIds.add(trip.tripId);
        if (tu.scheduleRelationship === "CANCELED") a.cancelled = true;
        else a.scheduledTrip = true;
        const d = tu.tripDelay ?? tu.stopTimeUpdates.find((s) => s.arrivalDelay !== null || s.departureDelay !== null)?.arrivalDelay ?? null;
        if (d !== null && (a.delay === null || Math.abs(d) > Math.abs(a.delay))) a.delay = d;
      }
    }
    // Positions from a feed that is live, or only stale (kept and marked stale); never from one in doubt.
    const vpUsable = live.vp && (live.vp.coverage === "live" || live.vp.note.reason === "stale-feed");
    if (vpUsable) {
      for (const v of live.vp!.items) {
        if (v.lat === null || v.lon === null) continue;
        const trip = v.tripId ? store.getTrip(v.tripId) : undefined;
        if (!trip?.shortName || !v.startDate) {
          um.vp++;
          continue;
        }
        const a = acc(live, trip.shortName, v.startDate);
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
  acc: Pick<Acc, "delay" | "cancelled" | "scheduledTrip" | "vps" | "tripIds"> | null,
  opts: ViewOptions,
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
  const stopRows = main.stops;
  const first = stopRows[0]!;
  const last = stopRows[stopRows.length - 1]!;
  const tuLive = live.tu?.coverage === "live";
  const delay = acc && tuLive ? acc.delay : null;
  const d = delay ?? 0;
  const firstDep = ep(first.departureSeconds) + d;
  const lastArr = ep(last.arrivalSeconds) + d;
  const cancelled = !!acc && acc.cancelled && !acc.scheduledTrip;
  const state: TrainView["state"] = cancelled
    ? "cancelled"
    : nowEpoch < firstDep
      ? "not-started"
      : nowEpoch <= lastArr
        ? "running"
        : nowEpoch <= lastArr + trains.finishedGraceSeconds
          ? "arrived"
          : "finished";
  const delayLabel: TrainLabel = delay !== null ? "LIVE" : tuLive ? "NO LIVE DATA" : "SCHEDULED";
  const etaLabel: TrainLabel = delay !== null ? "LIVE ESTIMATE" : delayLabel;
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
  let nextIdx = stopRows.findIndex((s, i) => (i === 0 ? ep(s.departureSeconds) : ep(s.arrivalSeconds)) + d > nowEpoch);
  let nextSource: "timetable" | "vehicle-report" = "timetable";
  const vpTs = feedEpoch(live.vp);
  const vps = acc?.vps ?? [];
  const primaryVp =
    vps.find((v) => v.stopId !== null && nextIdx >= 0 && v.stopId === stopRows[nextIdx]!.stopId) ??
    vps.find((v) => v.stopId !== null && stopRows.some((s) => s.stopId === v.stopId)) ??
    vps[0];
  const vpAge = primaryVp ? (primaryVp.timestamp ?? vpTs) : null;
  const ageSeconds = vpAge !== null ? Math.max(0, nowEpoch - vpAge) : null;
  const vpFresh = !!primaryVp && live.vp?.coverage === "live" && ageSeconds !== null && ageSeconds <= trains.positionStaleAfterSeconds;
  if (state === "running" && vpFresh && primaryVp!.stopId) {
    const idx = stopRows.findIndex((s) => s.stopId === primaryVp!.stopId);
    if (idx > nextIdx) {
      nextIdx = idx;
      nextSource = "vehicle-report";
    }
  }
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
    const cls: PositionClass = vpFresh && (state === "running" || state === "not-started") ? "reported" : "stale";
    position = {
      lat: primaryVp.lat,
      lon: primaryVp.lon,
      class: cls,
      label: cls === "reported" ? "LIVE" : "NO LIVE DATA",
      source: live.cfg.positionSourceLabel,
      reportedAt: vpAge !== null ? localIso(vpAge, tz) : null,
      ageSeconds,
      reportedNextStopId: primaryVp.stopId,
      otherReports: vps
        .filter((v) => v !== primaryVp && v.lat !== null && v.lon !== null)
        .map((v) => ({ lat: v.lat!, lon: v.lon!, reportedNextStopId: v.stopId })),
    };
    if (cls === "stale") {
      if (state === "running" || state === "not-started") {
        note("position-old", `The last position report is ${ageSeconds ?? "?"} s old${live.vp?.coverage === "live" ? "" : " (the position feed is not live)"}: not a current position.`, ageSeconds ?? undefined);
      } else note("position-after-arrival", `The operator still reports a position, but the train is past its scheduled final arrival (${state}): not a current position.`);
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
  if (delay !== null) note("estimates", "Arrival estimates are the timetable plus the train's current delay (LIVE ESTIMATE), not operator predictions per station.");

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
    notes,
    noteCodes,
  };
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
        estimatedArrival: arr !== null && delay !== null ? localIso(arr + delay, tz) : null,
        estimatedDeparture: dep !== null && delay !== null ? localIso(dep + delay, tz) : null,
        passed: state === "arrived" || state === "finished" || (nextIdx >= 0 ? i < nextIdx : state !== "not-started"),
      };
    });
  }
  return view;
}

/** Two trips are segments of one run when they share a stop at the same scheduled time. */
function sameRun(a: StopTimeRow[], b: StopTimeRow[]): boolean {
  const times = new Map(a.map((s) => [s.stopId, s.departureSeconds]));
  return b.some((s) => times.get(s.stopId) === s.departureSeconds);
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

/** Every train with a live entry, plus per-operator feed status. */
export function buildTrains(
  region: RegionConfig,
  store: StaticStore,
  nowEpoch: number,
  inputs: OperatorLive[],
  opts: ViewOptions = { includeStops: false },
): { trains: TrainView[]; feeds: TrainFeedStatus[] } {
  const { accs, unmatched } = collectLive(store, inputs);
  const trains: TrainView[] = [];
  const leftovers = new Map<string, number>();
  for (const a of accs.values()) {
    const v = makeView(region, store, nowEpoch, a.live, a.number, a.date, a, opts);
    if (!v) {
      unmatched.get(a.live.op.id)!.tu++;
      continue;
    }
    if (v.state === "finished") leftovers.set(a.live.op.id, (leftovers.get(a.live.op.id) ?? 0) + 1);
    trains.push(v);
  }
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
  return { trains, feeds };
}
