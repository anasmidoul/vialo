/**
 * How often the Renfe AV/LD 48 h fallback can mislead: compares two consecutive daily files of Renfe's AV/LD/MD
 * GTFS (the store's, "old", and the next one, "new") and, optionally, live trip-update samples taken while the new
 * file was current. Renfe renames nearly every trip id in each daily file; a store one file behind matches the live
 * ids by train number + variant (ResolutionConfig.datedTripId, `matchedBy: "train-number"`) and shows the OLD file's
 * timetable for them. This measures where that timetable differs from the new one, and by how much.
 *
 *   npx tsx scripts/renfe-ld-file-drift.ts --old <old.zip> --new <new.zip> [--day YYYYMMDD]... [--tu <trip_updates_LD.pb>]... [--json]
 *
 * Days: each --day, else the service days of the samples, else the new file's Last-Modified day is not known here,
 * so at least one of --day / --tu is required. Samples: their time is taken from a `_YYYYMMDDTHHMMSSZ` file-name
 * suffix (as recorded by the repo's samplers), else from the feed header (Renfe's LD header can run 1 h behind).
 * Reads published files only; fetches nothing.
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import { parseGtfsTime, toLocal } from "../src/core/time.js";
import { decodeFeed } from "../src/realtime/gtfs-rt-decode.js";
import { spainRail } from "../src/regions/spain-rail.js";
import { readCsv } from "../src/store/csv.js";
import { openFeedSource } from "../src/store/source.js";

const TZ = "Europe/Madrid";

export interface StopRow {
  seq: number;
  stopId: string;
  arr: number | null;
  dep: number | null;
  pickup: string;
  dropOff: string;
}

export interface LdFile {
  trips: Map<string, string>; // trip id → service id
  stopTimes: Map<string, StopRow[]>;
  active: (serviceId: string, day: string) => boolean;
  /** Stops with a platform_code (none: the file names stations, so a lagging file cannot show a wrong platform). */
  platformCodes: number;
}

/** What a stale store shows for one train compared with the current file. */
export type Drift =
  | { kind: "identical" }
  /** Same stops, other times: every time shown (scheduled, and live = scheduled + delay) is off by up to maxShiftMin. */
  | { kind: "times"; maxShiftMin: number; stopsShifted: number }
  /** Same stops and times, other pickup / drop-off rules: a board may list a departure that does not take riders, or miss one. */
  | { kind: "rules"; stops: string[] }
  /** Other stops: `added` are missing from the store's answers, `removed` are shown though the train no longer calls. */
  | { kind: "stops"; added: string[]; removed: string[]; maxShiftMin: number };

/** Compares a train's stop rows in the old file (`a`) and the new one (`b`). */
export function compareTrip(a: StopRow[], b: StopRow[]): Drift {
  const byStop = new Map(a.map((r) => [r.stopId, r]));
  const bStops = new Set(b.map((r) => r.stopId));
  const added = b.filter((r) => !byStop.has(r.stopId)).map((r) => r.stopId);
  const removed = a.filter((r) => !bStops.has(r.stopId)).map((r) => r.stopId);
  let maxShift = 0;
  let shifted = 0;
  const rules: string[] = [];
  for (const r of b) {
    const o = byStop.get(r.stopId);
    if (!o) continue;
    const d = Math.max(Math.abs((r.arr ?? 0) - (o.arr ?? 0)), Math.abs((r.dep ?? 0) - (o.dep ?? 0)));
    if (d > 0) shifted++;
    maxShift = Math.max(maxShift, d);
    if (r.pickup !== o.pickup || r.dropOff !== o.dropOff) rules.push(r.stopId);
  }
  const maxShiftMin = Math.round(maxShift / 60);
  if (added.length || removed.length) return { kind: "stops", added, removed, maxShiftMin };
  if (shifted) return { kind: "times", maxShiftMin, stopsShifted: shifted };
  if (rules.length) return { kind: "rules", stops: rules };
  return { kind: "identical" };
}

/** The tools that would show something wrong for a train with this drift (the store one file behind). */
export function misleads(d: Drift): string[] {
  switch (d.kind) {
    case "identical":
      return [];
    case "times":
      return ["scheduled and estimated times: train_status, stop_board, plan_journey, check_journey_disruptions"];
    case "rules":
      return ["boarding at a stop: stop_board, plan_journey"];
    case "stops":
      return [
        ...(d.added.length ? ["stops missing from train_status, stop_board and plans"] : []),
        ...(d.removed.length ? ["stops shown though no longer served: train_status, stop_board, plan_journey"] : []),
        ...(d.maxShiftMin ? ["scheduled and estimated times on the common stops"] : []),
      ];
  }
}

/** Train number + variant of a dated Renfe AV/LD trip id (the renfe-ld datedTripId pattern), or null. */
export function trainKey(tripId: string): string | null {
  const pattern = spainRail.operators.flatMap((o) => (o.resolution?.datedTripId ? [o.resolution.datedTripId.pattern] : []))[0];
  return pattern ? (new RegExp(pattern).exec(tripId)?.[1] ?? null) : null;
}

const dow = (day: string) => new Date(Date.UTC(+day.slice(0, 4), +day.slice(4, 6) - 1, +day.slice(6, 8))).getUTCDay();
const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

export async function loadLdFile(path: string): Promise<LdFile> {
  const src = await openFeedSource(path);
  const rows = async function* (file: string) {
    yield* readCsv(await src.open(file), { trimFields: true });
  };
  const cal = new Map<string, { days: boolean[]; start: string; end: string }>();
  for await (const r of rows("calendar.txt")) cal.set(r.get("service_id"), { days: DAYS.map((d) => r.get(d) === "1"), start: r.get("start_date"), end: r.get("end_date") });
  const exceptions = new Map<string, string>(); // service|date → 1 added, 2 removed
  for await (const r of rows("calendar_dates.txt")) exceptions.set(`${r.get("service_id")}|${r.get("date")}`, r.get("exception_type"));
  const trips = new Map<string, string>();
  for await (const r of rows("trips.txt")) trips.set(r.get("trip_id"), r.get("service_id"));
  const stopTimes = new Map<string, StopRow[]>();
  for await (const r of rows("stop_times.txt")) {
    const id = r.get("trip_id");
    let list = stopTimes.get(id);
    if (!list) stopTimes.set(id, (list = []));
    list.push({ seq: Number(r.get("stop_sequence")), stopId: r.get("stop_id"), arr: parseGtfsTime(r.get("arrival_time")), dep: parseGtfsTime(r.get("departure_time")), pickup: r.get("pickup_type") || "0", dropOff: r.get("drop_off_type") || "0" });
  }
  for (const list of stopTimes.values()) list.sort((x, y) => x.seq - y.seq);
  let platformCodes = 0;
  for await (const r of rows("stops.txt")) if (r.get("platform_code")) platformCodes++;
  const active = (serviceId: string, day: string) => {
    const ex = exceptions.get(`${serviceId}|${day}`);
    if (ex) return ex === "1";
    const c = cal.get(serviceId);
    return !!c && c.start <= day && day <= c.end && c.days[dow(day)]!;
  };
  return { trips, stopTimes, active, platformCodes };
}

/** Old-file trips of each train key active on `day`. */
function byKey(f: LdFile, day: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const [id, svc] of f.trips) {
    const k = trainKey(id);
    if (k && f.active(svc, day)) m.set(k, [...(m.get(k) ?? []), id]);
  }
  return m;
}

/** The closest old trip of the same train (identical first): what the store shows. */
function closest(old: LdFile, cands: string[], rows: StopRow[]): { tripId: string; drift: Drift } {
  const rank = (d: Drift) => (d.kind === "identical" ? 0 : d.kind === "rules" ? 1 : d.kind === "times" ? 2 + d.maxShiftMin : 10_000 + d.maxShiftMin);
  return cands.map((c) => ({ tripId: c, drift: compareTrip(old.stopTimes.get(c) ?? [], rows) })).sort((x, y) => rank(x.drift) - rank(y.drift))[0]!;
}

export interface DayReport {
  day: string;
  trains: number;
  identical: number;
  times: number;
  rules: number;
  stops: number;
  /** In the new file only: no old trip of that number + variant runs that day; its live data is not matched. */
  newOnly: number;
  maxShiftMin: number;
  examples: Array<{ tripId: string; drift: Drift }>;
}

/** Every train of the new file running on `day`, against the old file's same train. */
export function compareDay(old: LdFile, cur: LdFile, day: string): DayReport {
  const keys = byKey(old, day);
  const r: DayReport = { day, trains: 0, identical: 0, times: 0, rules: 0, stops: 0, newOnly: 0, maxShiftMin: 0, examples: [] };
  for (const [id, svc] of cur.trips) {
    const k = trainKey(id);
    if (!k || !cur.active(svc, day)) continue;
    r.trains++;
    const cands = keys.get(k);
    if (!cands) {
      r.newOnly++;
      continue;
    }
    const d = closest(old, cands, cur.stopTimes.get(id) ?? []).drift;
    r[d.kind]++;
    if (d.kind !== "identical") {
      r.maxShiftMin = Math.max(r.maxShiftMin, "maxShiftMin" in d ? d.maxShiftMin : 0);
      r.examples.push({ tripId: id, drift: d });
    }
  }
  return r;
}

export interface SampleReport {
  file: string;
  at: string;
  day: string;
  entities: number;
  /** Ids in the old file itself (resolved directly, no fallback). */
  inOldFile: number;
  matchedByNumber: number;
  /** No old trip of that number + variant on the day: no live data for it with the stale store. */
  notMatched: number;
  /** Matched trains whose timetable differs in the new file, overall and on stops still ahead at sample time. */
  differ: number;
  differAhead: number;
  /** Stop updates for a stop the train serves in the new file but not in the old one (lost with the stale store). */
  stopUpdatesOffTimetable: number;
  /** `ahead`: the same comparison on the stops still due at sample time (in either file). */
  examples: Array<{ rtTripId: string; drift: Drift; ahead: Drift }>;
}

/** One live AV/LD trip-updates sample against both files. */
export function compareSample(old: LdFile, cur: LdFile, file: string, bytes: Uint8Array): SampleReport {
  const feed = decodeFeed(bytes);
  const m = /_(\d{8})T(\d{2})(\d{2})(\d{2})Z/.exec(basename(file));
  const at = m ? Date.UTC(+m[1]!.slice(0, 4), +m[1]!.slice(4, 6) - 1, +m[1]!.slice(6), +m[2]!, +m[3]!, +m[4]!) / 1000 : (feed.timestamp ?? 0);
  const local = toLocal(at, TZ);
  const keysByDay = new Map<string, Map<string, string[]>>();
  const r: SampleReport = { file: basename(file), at: new Date(at * 1000).toISOString(), day: local.date, entities: 0, inOldFile: 0, matchedByNumber: 0, notMatched: 0, differ: 0, differAhead: 0, stopUpdatesOffTimetable: 0, examples: [] };
  const seen = new Set<string>();
  for (const tu of feed.tripUpdates) {
    const id = tu.trip.tripId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    r.entities++;
    if (old.trips.has(id)) {
      r.inOldFile++;
      continue;
    }
    // shortcut: without a start date the sample's local day is used (the resolver also tries the previous day for runs past midnight).
    const day = tu.trip.startDate ?? local.date;
    let keys = keysByDay.get(day);
    if (!keys) keysByDay.set(day, (keys = byKey(old, day)));
    const k = trainKey(id);
    const cands = k ? keys.get(k) : undefined;
    if (!cands) {
      r.notMatched++;
      continue;
    }
    r.matchedByNumber++;
    const rows = cur.stopTimes.get(id) ?? [];
    const best = closest(old, cands, rows);
    const d = best.drift;
    // Stop updates for a stop the train serves in the new file but not in the old one (Renfe also copies updates to
    // variants that do not serve the stop: those are not the file's lag and not counted).
    const oldStops = new Set(cands.flatMap((c) => (old.stopTimes.get(c) ?? []).map((x) => x.stopId)));
    const newStops = new Set(rows.map((x) => x.stopId));
    r.stopUpdatesOffTimetable += tu.stopTimeUpdates.filter((s) => s.stopId && newStops.has(s.stopId) && !oldStops.has(s.stopId)).length;
    if (d.kind === "identical") continue;
    r.differ++;
    // Ahead: the new file's stops not yet due at sample time (same service day; times past 24:00 count as later).
    const now = day === local.date ? local.seconds : day < local.date ? local.seconds + 86_400 : -1;
    // The new file says which stops are still ahead; the old file's other stops count when its own time is ahead.
    const due = (x: StopRow) => (x.dep ?? x.arr ?? 0) >= now;
    const aheadNew = rows.filter(due);
    const aheadIds = new Set(aheadNew.map((x) => x.stopId));
    const da = compareTrip((old.stopTimes.get(best.tripId) ?? []).filter((x) => aheadIds.has(x.stopId) || (!newStops.has(x.stopId) && due(x))), aheadNew);
    if (da.kind !== "identical") r.differAhead++;
    r.examples.push({ rtTripId: id, drift: d, ahead: da });
  }
  return r;
}

const fmt = (d: Drift) =>
  d.kind === "times"
    ? `times differ at ${d.stopsShifted} stop(s), up to ${d.maxShiftMin} min`
    : d.kind === "stops"
      ? `stops differ (+${d.added.join(",") || "none"} / -${d.removed.join(",") || "none"})${d.maxShiftMin ? `, times up to ${d.maxShiftMin} min` : ""}`
      : d.kind === "rules"
        ? `pickup/drop-off rules differ at ${d.stops.join(",")}`
        : "identical";

async function main() {
  const args = process.argv.slice(2);
  const all = (name: string) => args.flatMap((a, i) => (a === `--${name}` && args[i + 1] ? [args[i + 1]!] : []));
  const [oldPath, newPath] = [all("old")[0], all("new")[0]];
  if (!oldPath || !newPath || (all("day").length === 0 && all("tu").length === 0)) {
    console.error("usage: renfe-ld-file-drift --old <old.zip> --new <new.zip> [--day YYYYMMDD]... [--tu <trip_updates_LD.pb>]... [--json]");
    process.exit(2);
  }
  const [old, cur] = await Promise.all([loadLdFile(oldPath), loadLdFile(newPath)]);
  const samples = all("tu").map((f) => compareSample(old, cur, f, new Uint8Array(readFileSync(f))));
  const days = all("day").length ? all("day") : [...new Set(samples.map((s) => s.day))];
  const report = { platformCodes: { old: old.platformCodes, new: cur.platformCodes }, days: days.map((d) => compareDay(old, cur, d)), samples };
  if (args.includes("--json")) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`Stops with a platform_code: old ${old.platformCodes}, new ${cur.platformCodes} (0 = the file names stations: no wrong platform from a lagging file).`);
  for (const d of report.days) {
    console.log(`\nDay ${d.day}: ${d.trains} trains in the new file; ${d.identical} identical in the old, ${d.times} other times, ${d.rules} other pickup/drop-off rules, ${d.stops} other stops, ${d.newOnly} new (not matched); largest time shift ${d.maxShiftMin} min.`);
    for (const e of d.examples) console.log(`  ${e.tripId}: ${fmt(e.drift)} → ${misleads(e.drift).join("; ")}`);
  }
  for (const s of samples) {
    console.log(`\nSample ${s.file} (${s.at}, day ${s.day}): ${s.entities} LD trains; ${s.inOldFile} ids in the old file, ${s.matchedByNumber} matched by number, ${s.notMatched} not matched; ${s.differ} of the matched differ in the new file (${s.differAhead} on stops still ahead); ${s.stopUpdatesOffTimetable} stop update(s) name a stop the old trip does not serve.`);
    for (const e of s.examples) console.log(`  ${e.rtTripId}: ${fmt(e.drift)}; on stops still ahead: ${fmt(e.ahead)} → ${misleads(e.ahead).join("; ") || "nothing wrong from now on"}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
