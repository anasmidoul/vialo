/**
 * Measure (not guess) the store's performance and write docs/perf-baselines.md.
 *
 *   npx tsx scripts/perf-baseline.ts [--atm <zip>] [--renfe <zip>] [--skip-ingest] [--runs 200]
 *                                    [--repeat 2] [--ingest-data-dir <dir>]
 *
 * 1. Full ingest of both real feeds in a child process under /usr/bin/time -l: wall clock and
 *    peak RSS (also the child's own process.resourceUsage().maxRSS). With --ingest-data-dir the
 *    measured builds go to that directory (e.g. a scratch dir), leaving data/ untouched.
 * 2. Open the current store under data/; steady-state RSS.
 * 3. Warm latencies (median / p95 over N runs) of the hot StaticStore methods.
 * Everything is measured --repeat times (default 2: the machine may be loaded) and the MEDIAN of
 * the repeats is written. Sections written by other scripts (## Journey planner, ## Fares, ## Server
 * memory at rest) are kept as they are.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { resolve } from "node:path";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { openCurrentStore } from "../src/store/sqlite-store.js";
import { catalonia } from "../src/regions/catalonia.js";

const args = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const atmZip = resolve(opt("atm", "data/downloads/atm-gtfs/atm-gtfs.zip"));
const renfeZip = resolve(opt("renfe", "data/downloads/renfe/static/fomento_transit.zip"));
const RUNS = Number(opt("runs", "200"));
const skipIngest = args.includes("--skip-ingest");
const REPEAT = Math.max(1, Number(opt("repeat", "2")));
const ingestDataDir = resolve(opt("ingest-data-dir", "data"));
/** Median of a few repeats (upper median for an even count, i.e. the more pessimistic one). */
const med = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

interface IngestMeasure {
  wallS: number;
  peakRssMB: number;
  childMaxRssMB: number;
  summary: {
    storeVersion: string;
    dbPath: string;
    durationMs: number;
    totals: Record<string, number>;
    feeds: Array<{ feedId: string; durationMs: number; counts: Record<string, unknown> }>;
  };
}

function runIngest(): IngestMeasure {
  console.error("running full ingest in a child process …");
  const t0 = Date.now();
  const res = spawnSync(
    "/usr/bin/time",
    ["-l", process.execPath, "--import", "tsx", "scripts/ingest.ts", "--offline", "--force", "--data-dir", ingestDataDir, "--feed", `atm=${atmZip}`, "--feed", `renfe-cercanias=${renfeZip}`],
    { encoding: "utf8", maxBuffer: 64 << 20 },
  );
  const wallS = (Date.now() - t0) / 1000;
  if (res.status !== 0) throw new Error(`ingest failed (${res.status}):\n${res.stderr}`);
  const m = /(\d+)\s+maximum resident set size/.exec(res.stderr);
  const summary = JSON.parse(res.stdout) as IngestMeasure["summary"] & { peakRssMB: number };
  return {
    wallS,
    // macOS /usr/bin/time -l reports bytes
    peakRssMB: m ? Math.round(Number(m[1]) / 1048576) : summary.peakRssMB,
    childMaxRssMB: summary.peakRssMB,
    summary,
  };
}

function stats(samples: number[]): { median: number; p95: number; max: number } {
  const s = [...samples].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  return { median: q(0.5), p95: q(0.95), max: s[s.length - 1]! };
}

function bench(label: string, runs: number, fn: (i: number) => unknown): { label: string; runs: number; median: number; p95: number; max: number } {
  for (let i = 0; i < Math.min(20, runs); i++) fn(i); // warm-up
  const samples: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = process.hrtime.bigint();
    fn(i);
    samples.push(Number(process.hrtime.bigint() - t) / 1e6);
  }
  const r = { label, runs, ...stats(samples) };
  console.error(`${label.padEnd(48)} median ${r.median.toFixed(3)} ms  p95 ${r.p95.toFixed(3)} ms`);
  return r;
}

const ingestRuns = skipIngest ? [] : Array.from({ length: REPEAT }, () => runIngest());
const ingest: IngestMeasure | null = ingestRuns.length
  ? { ...ingestRuns.at(-1)!, wallS: med(ingestRuns.map((r) => r.wallS)), peakRssMB: med(ingestRuns.map((r) => r.peakRssMB)), childMaxRssMB: med(ingestRuns.map((r) => r.childMaxRssMB)) }
  : null;
const ingestDurationS = ingestRuns.length ? med(ingestRuns.map((r) => r.summary.durationMs / 1000)) : 0;
const mb = () => Math.round(process.memoryUsage().rss / 1048576);
const rssBefore = mb();
const tOpen = Date.now();
const store = openCurrentStore("catalonia", "data", { stopNameVocabulary: catalonia.stopNameVocabulary });
const openMs = Date.now() - tOpen;
const rssOpen = mb();
const dbSizeMB = statSync(store.path).size / 1e6;

const db = store.database;
const stopIds = (db.prepare("SELECT stop_id FROM stops ORDER BY stop_idx").raw().all() as string[][]).map((r) => r[0]!);
const codes = (db.prepare("SELECT DISTINCT stop_code FROM stops WHERE stop_code IS NOT NULL ORDER BY stop_code").raw().all() as string[][]).map((r) => r[0]!);
const names = ["Plaça Catalunya", "Sants", "Passeig de Gràcia", "Diagonal", "Francesc Macià", "Espanya", "Sagrada Família", "Arc de Triomf", "Girona", "Universitat"];
const WEEKDAY = "20261214"; // Monday
const pick = <T>(a: T[], i: number) => a[(i * 7919) % a.length]!;

const round = () => [
  bench("getStop (random id)", RUNS, (i) => store.getStop(pick(stopIds, i))),
  bench("findStopsByCode (random code)", RUNS, (i) => store.findStopsByCode(pick(codes, i))),
  bench("nearbyStops 500 m @ Pl. Catalunya, limit 50", RUNS, () => store.nearbyStops(41.387, 2.17, 500, 50)),
  bench("searchStopsByName (10 queries, limit 10)", RUNS, (i) => store.searchStopsByName(pick(names, i), 10)),
  bench("departuresAtStops Sants (Renfe+metro) 1 h", RUNS, () =>
    store.departuresAtStops(["ROD_71801", "TMB_1.319", "TMB_1.519"], WEEKDAY, 8 * 3600, 9 * 3600, 100),
  ),
  bench("routesServingStops (3 stops)", RUNS, () => store.routesServingStops(["ROD_71801", "TMB_1.319", "TMB_1.519"])),
  bench("footpathsFrom (random stop)", RUNS, (i) => store.footpathsFrom(i % store.stopCount())),
  bench("connectionsInWindow Mon 07:00–10:00 (3 h)", RUNS, () => store.connectionsInWindow(WEEKDAY, 7 * 3600, 10 * 3600)),
];
const rounds = Array.from({ length: REPEAT }, round);
const results = rounds[0]!.map((r, k) => ({
  label: r.label,
  runs: r.runs,
  median: med(rounds.map((x) => x[k]!.median)),
  p95: med(rounds.map((x) => x[k]!.p95)),
  max: Math.max(...rounds.map((x) => x[k]!.max)),
}));
const connCount = store.connectionsInWindow(WEEKDAY, 7 * 3600, 10 * 3600).length;
const fareLoads: number[] = [];
for (let i = 0; i < 5; i++) {
  const s = openCurrentStore("catalonia", "data", { stopNameVocabulary: catalonia.stopNameVocabulary });
  const t = process.hrtime.bigint();
  s.fareTables();
  fareLoads.push(Number(process.hrtime.bigint() - t) / 1e6);
  s.close();
}
const fare = stats(fareLoads);
const rssSteady = mb();
// Memory at rest: force a full GC, then split RSS into V8 heap and the rest (SQLite page cache,
// mmap'd DB pages, native code). Peak heap during connectionsInWindow measured separately.
setFlagsFromString("--expose-gc");
const gc = runInNewContext("gc") as () => void;
// Heap used right after one call, starting from a collected heap: what a single call allocates
// (live result + its garbage). Without the GC before each call this would mostly measure how lazily
// V8 collects in a process whose heap the earlier benchmarks already grew.
let peakHeap = 0;
for (let i = 0; i < 10; i++) {
  gc();
  store.connectionsInWindow(WEEKDAY, 7 * 3600 + i * 600, 10 * 3600 + i * 600);
  peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
}
gc();
const rest = process.memoryUsage();
const memRest = {
  rss: Math.round(rest.rss / 1048576),
  heapUsed: Math.round(rest.heapUsed / 1048576),
  heapTotal: Math.round(rest.heapTotal / 1048576),
  external: Math.round(rest.external / 1048576), // includes arrayBuffers
  peakHeapConnections: Math.round(peakHeap / 1048576),
};

const meta = store.meta;
const date = new Date().toISOString().slice(0, 10);
const machine = `${platform()} ${arch()} (${release()}), ${cpus()[0]?.model ?? "?"} × ${cpus().length}, ${Math.round(totalmem() / 2 ** 30)} GB RAM, Node ${process.version}`;
const feedRows = meta.feeds
  .map((f) => {
    const c = f.counts;
    return `| ${f.feedId} | ${(f.durationMs / 1000).toFixed(1)} s | ${c.routesKept} / ${c.routesFiltered} | ${c.tripsKept} / ${c.tripsFiltered} | ${c.stopTimesKept} / ${c.stopTimesFiltered} | ${c.stopsKept} / ${c.stopsFiltered} / ${c.stopsMerged} | ${c.stopTimesInterpolated} | ${c.frequencyTripsExpanded} |`;
  })
  .join("\n");
const t = meta.totals;
const md = `# Store performance baselines

Measured by \`scripts/perf-baseline.ts\` on **${date}** — ${machine}.
The machine was shared with other work: every figure in the ingest, serving and latency sections is
the median of ${REPEAT} repeats (latency: median of the per-repeat medians / p95s).
Store \`${meta.storeVersion}\` (schema ${meta.schemaVersion}), built ${meta.ingestedAt}.
Re-run with \`npx tsx scripts/perf-baseline.ts\` (add \`--skip-ingest\` to only re-measure queries).

## Full ingest (ATM 95 MB zip + Renfe Cercanías 16 MB zip, streamed from the zips)

${
  ingest
    ? `| metric | value |
|---|---|
| wall clock (child process, incl. tsx startup) | ${ingest.wallS.toFixed(1)} s |
| ingest duration (in-process) | ${ingestDurationS.toFixed(1)} s |
| **peak RSS** (\`/usr/bin/time -l\`) | **${ingest.peakRssMB} MB** |
| peak RSS (child \`process.resourceUsage().maxRSS\`) | ${ingest.childMaxRssMB} MB |
| input (uncompressed text, shapes skipped) | ~575 MB ATM + ~300 MB Renfe |
| runs (median shown) | ${ingestRuns.length}: wall ${ingestRuns.map((r) => r.wallS.toFixed(1)).join(" / ")} s, peak RSS ${ingestRuns.map((r) => r.peakRssMB).join(" / ")} MB |`
    : "_Ingest not re-run (--skip-ingest)._"
}
| DB size (served store) | ${dbSizeMB.toFixed(1)} MB |

Peak RSS is bounded by design: SQLite page cache capped at 64 MiB during the build, one trip's
stop_times buffered at a time, and the only JS structures that grow with the feed are the stop-id
registry (~40k entries) and the (stop, route) pair set.

### Row counts

| table | rows |
|---|---|
| stops | ${t.stops} |
| routes | ${t.routes} |
| trips | ${t.trips} |
| stop_times | ${t.stopTimes} |
| connections | ${t.connections} (dropped ${t.connectionsDropped} with arrival < departure) |
| footpaths (directed) | ${t.footpaths} |
| services | ${t.services} |
| calendar_dates | ${t.calendarDates} |
| stop_areas | ${t.stopAreas} |

### Per feed (kept / filtered[/ merged])

| feed | time | routes | trips | stop_times | stops (kept / filtered / merged) | interpolated times | frequency trips |
|---|---|---|---|---|---|---|---|
${feedRows}

## Serving

| metric | value |
|---|---|
| RSS before open | ${rssBefore} MB |
| RSS after open (stop-id index loaded) | ${rssOpen} MB |
| RSS steady state after all benchmarks | ${rssSteady} MB |
| open time | ${openMs} ms |
| fareTables() first load (cold, median of 5) | ${fare.median.toFixed(1)} ms |

### In-process memory after the benchmarks

After the benchmarks and a forced full GC: **RSS ${memRest.rss} MB**, of which V8 heap
${memRest.heapUsed} MB used / ${memRest.heapTotal} MB reserved, plus ${memRest.external} MB external (Buffers / ArrayBuffers).
The remainder (≈${memRest.rss - memRest.heapTotal} MB) is native: SQLite page cache (32 MiB cap), the
mmap'd DB pages touched by the queries (file-backed, reclaimable by the OS) and Node itself.
V8 heap right after one \`connectionsInWindow\` call (3 h, ≈283k connections) started from a collected
heap, max of 10 calls: **${memRest.peakHeapConnections} MB** (live result + that call's garbage).

The before/after note on the \`connectionsInWindow\` memory fix is under "Server memory at rest".

## Warm query latency (${RUNS} runs each, after 20 warm-up runs, × ${REPEAT} repeats)

| query | median | p95 | max |
|---|---|---|---|
${results.map((r) => `| ${r.label} | ${r.median.toFixed(3)} ms | ${r.p95.toFixed(3)} ms | ${r.max.toFixed(3)} ms |`).join("\n")}

\`connectionsInWindow\` for Monday 07:00–10:00 returns **${connCount.toLocaleString("en")}** connections
(all of Catalonia, including previous-day trips past midnight).

Thresholds asserted by \`test/perf/store.perf.test.ts\` (\`npm run test:perf\`) are these numbers with
generous headroom for a loaded machine. That suite also EXPLAINs every hot query against the real
store, and \`test/perf/ingest-memory.perf.test.ts\` ingests a synthetic ≈330 MB feed (2M stop_times
≈ 80 MB, plus a ≈250 MB shapes.txt that must be skipped) in a child process under a 160 MB V8 heap
cap, with budgets on peak heap, peak RSS and peak RETAINED off-heap memory (Buffers, sampled after a
forced GC). Its negative controls keep stop_times resident as one string (fails: heap OOM) and as one
Buffer streamed out in 1 MB slices (fails: off-heap budget). It does not prove that every
non-streaming design fails (e.g. data parked in native memory). The real-store suite skips when no store is built; set
**\`TRANSIT_MCP_REQUIRE_STORE=1\`** (CI / release checks) to make a missing store a failure instead.
`;
// Keep the sections other scripts own (they would otherwise be lost on every re-run).
const DOC = "docs/perf-baselines.md";
const KEPT = ["## Journey planner", "## Fares", "## Server memory at rest"];
const prev = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";
const kept = KEPT.map((h) => {
  const start = prev.indexOf(`\n${h}`);
  if (start < 0) return null;
  const next = prev.indexOf("\n## ", start + 1);
  return prev.slice(start + 1, next < 0 ? undefined : next + 1).trimEnd();
}).filter((x): x is string => x !== null);
writeFileSync(DOC, [md.trimEnd(), ...kept].join("\n\n") + "\n");
console.error("wrote docs/perf-baselines.md");
store.close();
