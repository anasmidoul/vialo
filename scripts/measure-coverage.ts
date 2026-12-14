/**
 * M1 — measured real-time coverage against the REAL static store (LIVE network; not part of tests).
 *
 *   tsx scripts/measure-coverage.ts --region <id> [--snapshots 3] [--interval 150] [--data data] [--dry-run]
 *                                   [--operators a,b]
 *
 * Measurable operators are derived from the region config: those with a resolution config and a
 * TripUpdates feed on a verified transport. For each it takes several live snapshots and measures:
 *  - trip / stop / stop-time-update resolution rates of TripUpdates,
 *  - alert informed-entity resolution rate,
 *  - live share of running service: of the operator's static trips scheduled to be running at fetch
 *    time, the fraction that carries a (resolved) TripUpdate.
 * Writes src/regions/<id>.coverage-baseline.json (committed; the region config imports it as
 * `realtimeCoverageBaseline`), recording the store version and static feed hashes measured on.
 * Other operators are recorded as unverified / no-realtime with their config reasons.
 *
 * --operators a,b measures only those operators and MERGES them into the existing baseline file,
 * keeping every other operator's entry (and the file's measuredAt/storeVersion) as recorded. It
 * refuses to merge when the open store's static feed hashes differ from the file's feedVersions
 * (the numbers would then describe different timetables): re-measure everything instead.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { toLocal } from "../src/core/time.js";
import { RealtimeService } from "../src/realtime/service.js";
import type { CoverageBaselineFile, OperatorCoverageBaseline, RtSnapshot, RtTripUpdate } from "../src/realtime/types.js";
import { getRegion } from "../src/regions/index.js";
import { openCurrentStore } from "../src/store/index.js";
import type { StaticStore } from "../src/store/types.js";

const args = process.argv.slice(2);
const arg = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const SNAPSHOTS = Number(arg("snapshots", "3"));
const INTERVAL_S = Number(arg("interval", "150"));
const DATA_DIR = arg("data", "data");
const DRY = args.includes("--dry-run");
const REGION_ID = arg("region", "");
const ONLY = arg("operators", "")
  .split(",")
  .map((x) => x.trim())
  .filter((x) => x.length > 0);
if (!REGION_ID) {
  console.error("usage: tsx scripts/measure-coverage.ts --region <id> [--snapshots N] [--interval S] [--data DIR] [--dry-run]");
  process.exit(2);
}
const region = getRegion(REGION_ID);
const OUT = fileURLToPath(new URL(`../src/regions/${region.id}.coverage-baseline.json`, import.meta.url));
const store: StaticStore = openCurrentStore(region.id, DATA_DIR, { stopNameVocabulary: region.stopNameVocabulary ?? null });
const feedsOf = (opId: string) => {
  const op = region.operators.find((o) => o.id === opId)!;
  return region.realtimeFeeds.filter((f) => op.realtimeFeedIds.includes(f.id) || f.operatorId === op.id);
};
const MEASURABLE = region.operators
  .filter(
    (o) =>
      o.resolution !== null &&
      o.resolution.tripIdPrefix !== null &&
      feedsOf(o.id).some((f) => f.kind === "trip-updates" && f.adapter === "gtfs-rt" && f.transport.kind !== "unverified"),
  )
  .map((o) => o.id);
const MEASURED = MEASURABLE.filter((id) => ONLY.length === 0 || ONLY.includes(id));
for (const id of ONLY) {
  if (!MEASURABLE.includes(id)) {
    console.error(`--operators: '${id}' is not a measurable operator of region '${region.id}'.`);
    process.exit(2);
  }
}
console.log(`[${region.id}] measuring: ${MEASURED.join(", ") || "(none)"}`);

interface Acc {
  snapshots: number;
  trips: [number, number];
  stops: [number, number];
  stus: [number, number];
  ies: [number, number];
  live: [number, number];
  byType: Map<string, [number, number]>;
  notes: string[];
}
const acc = new Map<string, Acc>(
  MEASURED.map((id) => [id, { snapshots: 0, trips: [0, 0], stops: [0, 0], stus: [0, 0], ies: [0, 0], live: [0, 0], byType: new Map(), notes: [] }]),
);

/** Static trips of `prefixes` scheduled to be running at epoch `t` → Map<tripId, serviceDate>. */
function runningTrips(t: number, prefixes: string[]): Map<string, string> {
  const { date, seconds } = toLocal(t, region.timezone);
  const batch = store.connectionsInWindow(date, seconds - 5 * 3600, seconds + 5 * 3600);
  const span = new Map<number, { first: number; last: number }>();
  for (let i = 0; i < batch.length; i++) {
    const trip = batch.trip[i]!;
    const s = span.get(trip);
    const dep = batch.depTime[i]!;
    const arr = batch.arrTime[i]!;
    if (!s) span.set(trip, { first: dep, last: arr });
    else {
      if (dep < s.first) s.first = dep;
      if (arr > s.last) s.last = arr;
    }
  }
  const out = new Map<string, string>();
  for (const [idx, s] of span) {
    if (s.first > seconds || s.last < seconds) continue;
    const id = store.tripIdOf(idx);
    if (!prefixes.some((p) => id.startsWith(p))) continue;
    out.set(id, batch.serviceDateOfTrip.get(idx) ?? date);
  }
  return out;
}

const rows: string[] = [];
const fmt = (n: number, d: number) => `${n}/${d} (${d === 0 ? "n/a" : ((100 * n) / d).toFixed(1) + "%"})`;

for (let i = 0; i < SNAPSHOTS; i++) {
  if (i > 0) await new Promise((r) => setTimeout(r, INTERVAL_S * 1000));
  // Fresh service per snapshot: no cache carry-over. Real network, never offline.
  const svc = new RealtimeService(region, store, { env: { ...process.env, TRANSIT_MCP_OFFLINE: undefined }, offline: false });
  for (const opId of MEASURED) {
    const op = region.operators.find((o) => o.id === opId)!;
    const a = acc.get(opId)!;
    const tu: RtSnapshot<RtTripUpdate> = await svc.tripUpdates(opId);
    const al = await svc.alerts(opId);
    const nowS = Math.floor(Date.now() / 1000);
    if (tu.coverage === "no-data" || !tu.resolution) {
      a.notes.push(`snapshot ${i + 1}: TripUpdates no-data (${tu.note.reason})`);
      console.warn(`[${opId}] snapshot ${i + 1}: TU no-data: ${tu.note.reason} — ${tu.note.detail}`);
      continue;
    }
    a.snapshots++;
    const r = tu.resolution;
    a.trips[0] += r.tripsResolved;
    a.trips[1] += r.tripsTotal;
    a.stops[0] += r.stopsResolved;
    a.stops[1] += r.stopsTotal;
    a.stus[0] += r.stopTimeUpdatesMatched;
    a.stus[1] += r.stopTimeUpdatesTotal;
    if (al.resolution) {
      a.ies[0] += al.resolution.informedEntitiesResolved;
      a.ies[1] += al.resolution.informedEntitiesTotal;
      if (al.coverage !== "live") a.notes.push(`snapshot ${i + 1}: alerts ${al.coverage} (${al.note.reason}; feed time ${al.provenance?.feedTimestamp ?? "?"})`);
    } else a.notes.push(`snapshot ${i + 1}: alerts no-data (${al.note.reason})`);
    // Live share at the feed's own timestamp (what the feed describes), falling back to now.
    const feedT = tu.provenance?.feedTimestamp ? Math.floor(Date.parse(tu.provenance.feedTimestamp) / 1000) : nowS;
    const running = runningTrips(feedT, op.staticIdPrefixes);
    const updated = new Set(tu.items.filter((x) => x.tripId && x.startDate).map((x) => `${x.tripId}|${x.startDate}`));
    let withUpdate = 0;
    for (const [id, d] of running) {
      const has = updated.has(`${id}|${d}`);
      if (has) withUpdate++;
      const trip = store.getTrip(id);
      const rt = String((trip && store.getRoute(trip.routeId)?.routeType) ?? "?");
      const e = a.byType.get(rt) ?? [0, 0];
      if (has) e[0]++;
      e[1]++;
      a.byType.set(rt, e);
    }
    a.live[0] += withUpdate;
    a.live[1] += running.size;
    const line =
      `[${opId}] snapshot ${i + 1} feedTs=${tu.provenance?.feedTimestamp} fetchedAt=${tu.provenance?.fetchedAt} age=${tu.provenance?.ageSeconds}s ` +
      `coverage=${tu.coverage}${tu.note.reason ? `(${tu.note.reason})` : ""} trips=${fmt(r.tripsResolved, r.tripsTotal)} ` +
      `stops=${fmt(r.stopsResolved, r.stopsTotal)} stus=${fmt(r.stopTimeUpdatesMatched, r.stopTimeUpdatesTotal)} ` +
      `outOfScope=${r.outOfScope} unresolved=${JSON.stringify(r.unresolvedReasons)} ` +
      `alertIEs=${al.resolution ? fmt(al.resolution.informedEntitiesResolved, al.resolution.informedEntitiesTotal) : "no-data"} ` +
      `liveShare=${fmt(withUpdate, running.size)} byRouteType=${JSON.stringify(Object.fromEntries(a.byType))}(cumulative)`;
    rows.push(line);
    console.log(line);
  }
}

const rate = (p: [number, number]) => (p[1] === 0 ? null : Number((p[0] / p[1]).toFixed(4)));
const measuredAt = new Date().toISOString();
const operators: OperatorCoverageBaseline[] = [];
for (const [operatorId, a] of acc) {
  operators.push({
    operatorId,
    status: a.snapshots > 0 ? "measured" : "unverified",
    measuredAt: a.snapshots > 0 ? measuredAt : null,
    snapshots: a.snapshots,
    trips: { resolved: a.trips[0], total: a.trips[1], rate: rate(a.trips) },
    stops: { resolved: a.stops[0], total: a.stops[1], rate: rate(a.stops) },
    stopTimeUpdates: { matched: a.stus[0], total: a.stus[1], rate: rate(a.stus) },
    alertInformedEntities: { resolved: a.ies[0], total: a.ies[1], rate: rate(a.ies) },
    liveShareOfRunningService: { withUpdate: a.live[0], running: a.live[1], rate: rate(a.live) },
    liveShareByRouteType: Object.fromEntries(
      [...a.byType].map(([k, v]) => [k, { withUpdate: v[0], running: v[1], rate: rate(v) }]),
    ),
    notes: a.notes,
  });
}
const zero = (operatorId: string, status: OperatorCoverageBaseline["status"], note: string): OperatorCoverageBaseline => ({
  operatorId,
  status,
  measuredAt: null,
  snapshots: 0,
  trips: { resolved: 0, total: 0, rate: null },
  stops: { resolved: 0, total: 0, rate: null },
  stopTimeUpdates: { matched: 0, total: 0, rate: null },
  alertInformedEntities: { resolved: 0, total: 0, rate: null },
  liveShareOfRunningService: { withUpdate: 0, running: 0, rate: null },
  notes: [note],
});
// A stop-level verification (real responses checked by hand, e.g. `npm run verify:tmb`) is evidence this
// script cannot re-create: it is kept as recorded rather than reset to "unverified".
const recorded: OperatorCoverageBaseline[] = existsSync(OUT) ? (JSON.parse(readFileSync(OUT, "utf8")) as CoverageBaselineFile).operators : [];
for (const o of region.operators) {
  // Measurable operators left out by --operators keep their recorded entry (merge below).
  if (MEASURABLE.includes(o.id)) continue;
  const verified = recorded.find((r) => r.operatorId === o.id && r.status === "verified-stop-level");
  if (verified) {
    operators.push(verified);
    continue;
  }
  const feeds = feedsOf(o.id);
  operators.push(
    zero(
      o.id,
      feeds.length === 0 ? "no-realtime" : "unverified",
      o.noRealtimeReason ?? (feeds.length === 0 ? "No real-time feed configured." : "No trip-level GTFS-RT feed on a verified transport."),
    ),
  );
}

// An outcome-only entry ("verified-trip-level", e.g. AMB) is a publishing decision (docs/data-licensing.md):
// the fresh counts go to stderr for the maintainer, and the file keeps the recorded entry.
for (const r of recorded.filter((r) => r.status === "verified-trip-level")) {
  const i = operators.findIndex((o) => o.operatorId === r.operatorId);
  if (i < 0 || operators[i]!.status !== "measured") continue;
  console.error(`${r.operatorId}: measured counts not written (outcome-only entry kept):\n${JSON.stringify(operators[i])}`);
  operators[i] = r;
}

let file: CoverageBaselineFile = {
  measuredAt,
  regionId: region.id,
  storeVersion: store.provenance().storeVersion,
  feedVersions: store.provenance().feeds.map((f) => ({ feedId: f.feedId, version: f.version })),
  method:
    `scripts/measure-coverage.ts --region ${region.id}: ${SNAPSHOTS} live snapshot(s) ${INTERVAL_S}s apart of TripUpdates + Alerts (${MEASURED.join(", ")}), ` +
    "resolved against the real static store. Live share = static trips of the operator whose first departure ≤ feed timestamp ≤ last arrival " +
    "(on an active service date) that have a resolved TripUpdate for that date.",
  operators,
};
if (ONLY.length > 0) file = mergeInto(file);
if (DRY) console.log(JSON.stringify(file, null, 2));
else {
  writeFileSync(OUT, JSON.stringify(file, null, 2) + "\n");
  console.log(`wrote ${OUT}`);
  if (region.realtimeCoverageBaseline?.regionId !== region.id) {
    console.warn(`Region '${region.id}' does not reference this file yet: import it in its config as realtimeCoverageBaseline.`);
  }
}
store.close();

/** --operators: replace only the measured operators' entries of the existing file. */
function mergeInto(fresh: CoverageBaselineFile): CoverageBaselineFile {
  if (!existsSync(OUT)) {
    console.error(`--operators needs an existing ${OUT} to merge into; run without --operators first.`);
    process.exit(2);
  }
  const prev = JSON.parse(readFileSync(OUT, "utf8")) as CoverageBaselineFile;
  const key = (f: CoverageBaselineFile) => JSON.stringify([...(f.feedVersions ?? [])].sort((a, b) => a.feedId.localeCompare(b.feedId)));
  if (prev.regionId !== fresh.regionId || key(prev) !== key(fresh)) {
    console.error("Static feed versions differ from the baseline file's: re-measure all operators (no --operators) instead of merging.");
    process.exit(2);
  }
  const merged = new Map(prev.operators.map((o) => [o.operatorId, o]));
  for (const o of fresh.operators) {
    if (!MEASURED.includes(o.operatorId)) {
      merged.set(o.operatorId, o); // not measured: config reason only, refreshed
      continue;
    }
    const note = `Measured separately (--operators) on ${o.measuredAt ?? "?"} against store ${fresh.storeVersion}; static feed versions identical to this file's feedVersions.`;
    merged.set(o.operatorId, { ...o, notes: [...o.notes, note] });
  }
  // Keep the configured operator order; operators no longer configured are dropped.
  const operators = region.operators.map((o) => merged.get(o.id)).filter((o): o is OperatorCoverageBaseline => o !== undefined);
  for (const o of region.operators) {
    if (!merged.has(o.id)) console.warn(`[${o.id}] has no baseline entry; run without --operators to record it.`);
  }
  return { ...prev, method: `${prev.method} | ${fresh.method}`, operators };
}
