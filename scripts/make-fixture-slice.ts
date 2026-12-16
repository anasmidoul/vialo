/**
 * Cut a small, REAL, deterministic subset of the ATM and Renfe Cercanías feeds for tests.
 *
 *   npx tsx scripts/make-fixture-slice.ts [--atm <dir>] [--renfe <dir>] [--out test/fixtures/gtfs-slice]
 *     [--atmOut test/maintainer/fixtures/restricted/gtfs-slice] [--feeds atm,renfe-cercanias,renfe-cercanias-madrid]
 * `--feeds` picks the slices to (re)write; default atm,renfe-cercanias. renfe-cercanias-madrid cuts the Cercanías
 * Madrid lines (10T…) from the same Renfe file.
 * The ATM subset is written to the maintainer-only tree: its redistribution terms are not
 * established (docs/data-licensing.md), so it must never land in the public test/fixtures/.
 *
 * Inputs default to the extracted downloads under data/downloads/. Output rows are copied
 * byte-for-byte from the source lines (so Renfe's space padding is preserved and trimFields is
 * exercised). See test/fixtures/gtfs-slice/README.md for what is selected and why.
 */
import { createReadStream, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "csv-parse";
import { parseGtfsTime, weekdayIndex } from "../src/core/time.js";

const SERVICE_DATE = "20261211";
const MIN_FIRST_DEP = 5 * 3600;
const MAX_FIRST_DEP = 26 * 3600;
/** Thinning for high-frequency urban modes: keep trips whose first departure falls in these windows. */
const THIN_WINDOWS: Array<[number, number]> = [
  [6 * 3600, 10 * 3600],
  [18 * 3600, 26 * 3600],
];
/** FGC / Rodalies: keep everything in 05:00–26:00 (real-time fixtures were recorded ~21:45 local). */
const UNTHINNED_PREFIXES = ["FGC_", "ROD_"];

const ATM_ROUTES = new Set([
  "TMB_1.1.1", "TMB_1.3.1", "TMB_1.5.1", // metro L1, L3, L5
  "TMB_1.99.1", // Funicular de Montjuïc — its trips use frequencies.txt
  "TMB_2.210.3078", "TMB_2.215.3079", "TMB_2.7.2905", // bus H10, V15, 7
  "FGC_S1", "FGC_S2", "FGC_L6", "FGC_L7", "FGC_L8",
  "TBX_1", // TRAM T1
  "AMB_173", "AMB_207", // AMB L16, L86
  "ROD_51T0003R2N", // ATM's own (excluded) Rodalies copy — a few trips, to test excludeAgencyIds
]);
const ATM_EXCLUDED_ROUTE_TRIP_CAP = 6;
const RENFE_LINES = new Set(["R2", "R2N", "R2S", "R4", "RT2"]);
/** Cercanías Madrid: every line (the recorded national snapshots carry all of them); thinned like urban modes. */
const RENFE_MADRID_LINES = new Set(["C1", "C2", "C3", "C4a", "C4b", "C5", "C7", "C8a", "C8b", "C9", "C10"]);

interface Args {
  atm: string;
  renfe: string;
  out: string;
  atmOut: string;
  feeds: string;
}

function parseArgs(argv: string[]): Args {
  const a: Args = {
    atm: "data/downloads/atm-gtfs/extracted",
    renfe: "data/downloads/renfe/static/extracted",
    out: "test/fixtures/gtfs-slice",
    atmOut: "test/maintainer/fixtures/restricted/gtfs-slice",
    feeds: "atm,renfe-cercanias",
  };
  for (let i = 0; i < argv.length; i += 2) {
    const k = argv[i]!.replace(/^--/, "") as keyof Args;
    if (!(k in a) || argv[i + 1] === undefined) throw new Error(`bad argument ${argv[i]}`);
    a[k] = argv[i + 1]!;
  }
  return { atm: resolve(a.atm), renfe: resolve(a.renfe), out: resolve(a.out), atmOut: resolve(a.atmOut), feeds: a.feeds };
}

interface RawRow {
  get(col: string): string;
  line: string;
}

/** Stream a CSV file yielding trimmed values plus the original line text. */
async function* rows(path: string): AsyncGenerator<RawRow, void, unknown> {
  const parser = createReadStream(path).pipe(
    parse({ bom: true, raw: true, relax_column_count: true, relax_quotes: true, skip_empty_lines: true }),
  );
  let index: Map<string, number> | null = null;
  let values: string[] = [];
  const row: RawRow = { get: (c) => (values[index!.get(c) ?? -1] ?? "").trim(), line: "" };
  for await (const rec of parser as AsyncIterable<{ record: string[]; raw: string }>) {
    if (!index) {
      index = new Map(rec.record.map((h, i) => [h.replace(/^\uFEFF/, "").trim(), i]));
      row.line = rec.raw.replace(/\r?\n$/, "");
      values = [];
      yield row; // header row first (values empty)
      continue;
    }
    values = rec.record;
    row.line = rec.raw.replace(/\r?\n$/, "");
    yield row;
  }
}

/** Copy the header and every line for which keep() is true. */
async function filterFile(src: string, dst: string, keep: (r: RawRow) => boolean): Promise<number> {
  const out: string[] = [];
  let header = true;
  for await (const r of rows(src)) {
    if (header) {
      out.push(r.line);
      header = false;
      continue;
    }
    if (keep(r)) out.push(r.line);
  }
  writeFileSync(dst, out.join("\n") + "\n");
  return out.length - 1;
}

async function activeServices(dir: string, candidates: Set<string>): Promise<Set<string>> {
  const date = Number(SERVICE_DATE);
  const dayCols = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
  const dayCol = dayCols[weekdayIndex(SERVICE_DATE)]!;
  const active = new Set<string>();
  let header = true;
  for await (const r of rows(join(dir, "calendar.txt"))) {
    if (header) { header = false; continue; }
    const sid = r.get("service_id");
    if (!candidates.has(sid)) continue;
    if (Number(r.get("start_date")) <= date && Number(r.get("end_date")) >= date && r.get(dayCol) === "1") active.add(sid);
  }
  const cdPath = join(dir, "calendar_dates.txt");
  if (readdirSync(dir).includes("calendar_dates.txt")) {
    header = true;
    for await (const r of rows(cdPath)) {
      if (header) { header = false; continue; }
      const sid = r.get("service_id");
      if (!candidates.has(sid) || r.get("date") !== SERVICE_DATE) continue;
      if (r.get("exception_type") === "1") active.add(sid);
      else active.delete(sid);
    }
  }
  return active;
}

function inThinWindows(t: number): boolean {
  return THIN_WINDOWS.some(([a, b]) => t >= a && t < b);
}

async function sliceFeed(opts: {
  name: string;
  dir: string;
  out: string;
  routeSelected: (r: RawRow) => boolean;
  idPrefixForRules: string;
  fareFiles: boolean;
}): Promise<void> {
  const { dir, out } = opts;
  mkdirSync(out, { recursive: true });
  const files = new Set(readdirSync(dir));
  const has = (f: string) => files.has(f);

  // routes
  const routeIds = new Set<string>();
  const agencyIds = new Set<string>();
  let header = true;
  for await (const r of rows(join(dir, "routes.txt"))) {
    if (header) { header = false; continue; }
    if (opts.routeSelected(r)) {
      routeIds.add(r.get("route_id"));
      agencyIds.add(r.get("agency_id"));
    }
  }

  // trips of selected routes
  const tripService = new Map<string, string>();
  const tripRoute = new Map<string, string>();
  header = true;
  for await (const r of rows(join(dir, "trips.txt"))) {
    if (header) { header = false; continue; }
    if (routeIds.has(r.get("route_id"))) {
      tripService.set(r.get("trip_id"), r.get("service_id"));
      tripRoute.set(r.get("trip_id"), r.get("route_id"));
    }
  }
  const active = await activeServices(dir, new Set(tripService.values()));

  // frequencies (template trips: first departure is the window start, not the template time)
  const freqStart = new Map<string, number>();
  if (has("frequencies.txt")) {
    header = true;
    for await (const r of rows(join(dir, "frequencies.txt"))) {
      if (header) { header = false; continue; }
      const s = parseGtfsTime(r.get("start_time"));
      if (s !== null && tripService.has(r.get("trip_id"))) freqStart.set(r.get("trip_id"), Math.min(s, freqStart.get(r.get("trip_id")) ?? s));
    }
  }

  // pass 1: first departure per candidate trip
  const firstDep = new Map<string, number>();
  header = true;
  for await (const r of rows(join(dir, "stop_times.txt"))) {
    if (header) { header = false; continue; }
    const tid = r.get("trip_id");
    const sid = tripService.get(tid);
    if (sid === undefined || !active.has(sid)) continue;
    const t = parseGtfsTime(r.get("departure_time"));
    if (t === null) continue;
    const prev = firstDep.get(tid);
    if (prev === undefined || t < prev) firstDep.set(tid, t);
  }
  const keptTrips = new Set<string>();
  const perRouteCount = new Map<string, number>();
  for (const [tid, dep0] of [...firstDep].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : 1))) {
    const dep = freqStart.get(tid) ?? dep0;
    if (dep < MIN_FIRST_DEP || dep >= MAX_FIRST_DEP) continue;
    const route = tripRoute.get(tid)!;
    const urban = !UNTHINNED_PREFIXES.some((p) => opts.idPrefixForRules.startsWith(p) || route.startsWith(p));
    const excludedCopy = opts.name === "atm" && route.startsWith("ROD_");
    if (excludedCopy) {
      const n = perRouteCount.get(route) ?? 0;
      if (n >= ATM_EXCLUDED_ROUTE_TRIP_CAP) continue;
      perRouteCount.set(route, n + 1);
    } else if (urban && !freqStart.has(tid) && !inThinWindows(dep)) continue;
    keptTrips.add(tid);
  }

  // pass 2: write stop_times, collect stops
  const stopIds = new Set<string>();
  const stOut: string[] = [];
  header = true;
  for await (const r of rows(join(dir, "stop_times.txt"))) {
    if (header) { header = false; stOut.push(r.line); continue; }
    if (!keptTrips.has(r.get("trip_id"))) continue;
    stOut.push(r.line);
    stopIds.add(r.get("stop_id"));
  }
  writeFileSync(join(out, "stop_times.txt"), stOut.join("\n") + "\n");

  // stops (+ parents: two passes)
  const parents = new Set<string>();
  header = true;
  for await (const r of rows(join(dir, "stops.txt"))) {
    if (header) { header = false; continue; }
    if (stopIds.has(r.get("stop_id")) && r.get("parent_station")) parents.add(r.get("parent_station"));
  }
  for (const p of parents) stopIds.add(p);
  const n = {
    stops: await filterFile(join(dir, "stops.txt"), join(out, "stops.txt"), (r) => stopIds.has(r.get("stop_id"))),
    trips: await filterFile(join(dir, "trips.txt"), join(out, "trips.txt"), (r) => keptTrips.has(r.get("trip_id"))),
    routes: await filterFile(join(dir, "routes.txt"), join(out, "routes.txt"), (r) => routeIds.has(r.get("route_id"))),
    agency: await filterFile(join(dir, "agency.txt"), join(out, "agency.txt"), (r) => agencyIds.has(r.get("agency_id")) || opts.name !== "atm"),
    stopTimes: stOut.length - 1,
  };
  const keptServices = new Set([...keptTrips].map((t) => tripService.get(t)!));
  await filterFile(join(dir, "calendar.txt"), join(out, "calendar.txt"), (r) => keptServices.has(r.get("service_id")));
  if (has("calendar_dates.txt")) {
    await filterFile(join(dir, "calendar_dates.txt"), join(out, "calendar_dates.txt"), (r) => keptServices.has(r.get("service_id")));
  }
  if (has("frequencies.txt")) {
    await filterFile(join(dir, "frequencies.txt"), join(out, "frequencies.txt"), (r) => keptTrips.has(r.get("trip_id")));
  }
  if (has("transfers.txt")) {
    await filterFile(join(dir, "transfers.txt"), join(out, "transfers.txt"), (r) => stopIds.has(r.get("from_stop_id")) && stopIds.has(r.get("to_stop_id")));
  }
  if (has("feed_info.txt")) await filterFile(join(dir, "feed_info.txt"), join(out, "feed_info.txt"), () => true);
  if (opts.fareFiles) {
    for (const f of ["areas", "networks", "route_networks", "fare_media", "rider_categories", "fare_products", "fare_leg_rules", "fare_leg_join_rules", "fare_transfer_rules", "timeframes"]) {
      if (has(`${f}.txt`)) await filterFile(join(dir, `${f}.txt`), join(out, `${f}.txt`), () => true);
    }
    await filterFile(join(dir, "stop_areas.txt"), join(out, "stop_areas.txt"), (r) => {
      const s = r.get("stop_id");
      return stopIds.has(s) || s.startsWith("ROD_") || s.startsWith("FGC_");
    });
  }
  console.log(`${opts.name}: ${routeIds.size} routes, ${keptTrips.size} trips, ${n.stopTimes} stop_times, ${n.stops} stops, services ${[...keptServices].join(" ")}`);
}

const args = parseArgs(process.argv.slice(2));
const wanted = new Set(args.feeds.split(","));
const written: string[] = [];
// Only the feed folders are replaced; the README next to them stays.
if (wanted.has("atm")) {
rmSync(join(args.atmOut, "atm"), { recursive: true, force: true });
written.push(join(args.atmOut, "atm"));
await sliceFeed({
  name: "atm",
  dir: args.atm,
  out: join(args.atmOut, "atm"),
  routeSelected: (r) => ATM_ROUTES.has(r.get("route_id")),
  idPrefixForRules: "",
  fareFiles: true,
});
}
if (wanted.has("renfe-cercanias")) {
rmSync(join(args.out, "renfe-cercanias"), { recursive: true, force: true });
written.push(join(args.out, "renfe-cercanias"));
await sliceFeed({
  name: "renfe-cercanias",
  dir: args.renfe,
  out: join(args.out, "renfe-cercanias"),
  routeSelected: (r) => r.get("route_id").startsWith("51T") && RENFE_LINES.has(r.get("route_short_name")),
  idPrefixForRules: "ROD_",
  fareFiles: false,
});
}
if (wanted.has("renfe-cercanias-madrid")) {
  rmSync(join(args.out, "renfe-cercanias-madrid"), { recursive: true, force: true });
  written.push(join(args.out, "renfe-cercanias-madrid"));
  await sliceFeed({
    name: "renfe-cercanias-madrid",
    dir: args.renfe,
    out: join(args.out, "renfe-cercanias-madrid"),
    routeSelected: (r) => r.get("route_id").startsWith("10T") && RENFE_MADRID_LINES.has(r.get("route_short_name")),
    idPrefixForRules: "REN_",
    fareFiles: false,
  });
}
let total = 0;
for (const dir of written) {
  for (const f of readdirSync(dir)) total += statSync(join(dir, f)).size;
}
console.log(`slice total ${(total / 1e6).toFixed(2)} MB: ATM in ${args.atmOut} (maintainer-only), Renfe in ${args.out}`);
