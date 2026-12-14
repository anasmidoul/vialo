/**
 * Journey planner benchmark on the FULL Catalonia store (M2 evidence, candidate C = in-process CSA).
 *
 *   npx tsx scripts/planner-bench.ts [--date 20261211] [--runs 3] [--write]
 *
 * 10 representative O/D pairs × 2 departures (weekday 08:00 and 18:30) = 20 queries, each run
 * `runs` times after one warm-up. Reports median / p95 latency and peak RSS. With --write, the
 * "## Journey planner" section of docs/perf-baselines.md is replaced (or appended if absent);
 * other sections are left untouched.
 *
 * Also replays the REAL recorded Renfe/FGC TripUpdates (test/fixtures/rt, 2026-12-11 ~21:45 local)
 * against the full store with the STRICT region config, and plans two pinned queries with and
 * without real-time (M2 evidence C2 on the full store).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { CsaPlanner } from "../src/journey/csa.js";
import type { Itinerary } from "../src/journey/types.js";
import { RealtimeService } from "../src/realtime/service.js";
import { catalonia } from "../src/regions/catalonia.js";
import { openCurrentStore } from "../src/store/sqlite-store.js";
import { fakeFetch, RENFE_TU_TS } from "../test/realtime/helpers.js";

const args = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const DATE = opt("date", "20261211");
const RUNS = Number(opt("runs", "3"));

/** Stop names (resolved with searchStopsByName) — metro, FGC, Rodalies, TRAM and bus endpoints. */
const PAIRS: Array<[string, string]> = [
  ["Sant Cugat Centre", "Sants Estació"],
  ["Sabadell Nord", "Barcelona - Plaça Catalunya"],
  ["Terrassa - Rambla", "Diagonal"],
  ["Mataró", "Barcelona Sants"],
  ["Hospital de Bellvitge", "Sagrada Família"],
  ["Granollers Centre", "El Clot"],
  ["Castelldefels", "Passeig de Gràcia"],
  ["Manresa-Baixador", "Barcelona - Plaça Espanya"],
  ["Badalona Pompeu Fabra", "Zona Universitària"],
  ["Vilanova i la Geltrú", "Trinitat Nova"],
];
const DEPARTURES = [8 * 3600, 18 * 3600 + 30 * 60];

const store = openCurrentStore(catalonia.id, "data", { stopNameVocabulary: catalonia.stopNameVocabulary });
const planner = new CsaPlanner(store, catalonia);
const prov = store.provenance();

const resolveStop = (name: string) => {
  const s = store.searchStopsByName(name, 1)[0];
  if (!s) throw new Error(`no stop matches '${name}'`);
  return s;
};

const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]!;
};

let peakRss = process.memoryUsage().rss;
const rows: string[] = [];
const all: number[] = [];
const scanned: number[] = [];
let found = 0;
for (const [a, b] of PAIRS) {
  const from = resolveStop(a);
  const to = resolveStop(b);
  for (const dep of DEPARTURES) {
    const req = { from: { kind: "stop" as const, stopId: from.stopId }, to: { kind: "stop" as const, stopId: to.stopId }, date: DATE, departSeconds: dep };
    await planner.plan(req); // warm-up
    const times: number[] = [];
    let res = await planner.plan(req);
    for (let r = 0; r < RUNS; r++) {
      const t0 = performance.now();
      res = await planner.plan(req);
      times.push(performance.now() - t0);
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }
    const med = pct(times, 50);
    all.push(...times);
    scanned.push(res.stats.connectionsScanned);
    const best = res.itineraries[0];
    if (best) found++;
    rows.push(
      `| ${from.name} → ${to.name} | ${dep === DEPARTURES[0] ? "08:00" : "18:30"} | ${med.toFixed(0)} | ${res.stats.connectionsFetched} | ${res.stats.connectionsScanned} | ${res.itineraries.length} | ${best ? `${Math.round(best.durationSeconds / 60)} min, ${best.transfers} tr` : res.notes.map((n) => n.code).join(",")} |`,
    );
  }
}
// --- Real-time recompute on the full store (recorded feeds, strict config).
const rt = new RealtimeService(catalonia, store, { fetch: fakeFetch().fetch, env: {}, now: () => (RENFE_TU_TS + 30) * 1000 });
const rtRows: string[] = [];
for (const op of ["renfe-rodalies", "fgc"]) {
  const snap = await rt.tripUpdates(op);
  rtRows.push(`| ${op} feed | coverage **${snap.coverage}**, trip resolution ${((snap.resolution?.tripResolutionRate ?? 0) * 100).toFixed(0)} % |`);
}
const overlay = await rt.buildOverlay(["renfe-rodalies", "fgc"]);
const hhmm = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}`;
const describe = (it: Itinerary | undefined) =>
  it
    ? `${it.legs.map((l) => (l.mode === "walk" ? "walk" : `${l.routeShortName} \`${l.tripId.replace(/\|/g, "\\|")}\``)).join(" → ")}, arr ${hhmm(it.arrivalSeconds)}`
    : "none";
for (const [from, to, dep] of [["ROD_71708", "ROD_79004", 21 * 3600 + 46 * 60], ["ROD_71801", "ROD_71708", 21 * 3600 + 40 * 60]] as const) {
  const req = { from: { kind: "stop" as const, stopId: from }, to: { kind: "stop" as const, stopId: to }, date: DATE, departSeconds: dep, maxAlternatives: 1 };
  const off = (await planner.plan(req)).itineraries[0];
  const on = (await planner.plan({ ...req, overlay })).itineraries[0];
  rtRows.push(`| ${from} → ${to} @ ${hhmm(dep)} | scheduled: ${describe(off)} — **live: ${describe(on)}** |`);
}

const maxRss = Math.max(peakRss, process.resourceUsage().maxRSS * 1024);
const mb = (b: number) => `${Math.round(b / 1024 / 1024)} MB`;

const section = `## Journey planner

Measured by \`scripts/planner-bench.ts\` on **${new Date().toISOString().slice(0, 10)}** — ${platform()} ${arch()} (${release()}), ${cpus()[0]?.model ?? "?"} × ${cpus().length}, ${mb(totalmem())} RAM, Node ${process.version}.
Store \`${prov.storeVersion}\`, query date ${DATE}, in-process CSA (\`src/journey/csa.ts\`), default region planner config
(3 h window, ≤ 4 transfers, up to 3 alternatives incl. re-runs). ${PAIRS.length} O/D pairs × 2 departures = ${rows.length} queries,
${RUNS} timed runs each after one warm-up. Latency includes the store's \`connectionsInWindow\` fetch.

| metric | value |
|---|---|
| queries with ≥ 1 itinerary | ${found} / ${rows.length} |
| **median latency** | **${pct(all, 50).toFixed(0)} ms** |
| **p95 latency** | **${pct(all, 95).toFixed(0)} ms** |
| max latency | ${Math.max(...all).toFixed(0)} ms |
| median connections scanned (all rounds and re-runs) | ${pct(scanned, 50)} |
| **peak RSS** (process maxRSS) | **${mb(maxRss)}** |

Real-time recompute on this store (recorded feeds, strict region config):

| check | result |
|---|---|
${rtRows.join("\n")}

| O/D | depart | median ms | connections fetched | scanned | itineraries | best |
|---|---|---|---|---|---|---|
${rows.join("\n")}
`;

process.stdout.write(section);
if (args.includes("--write")) {
  const path = "docs/perf-baselines.md";
  const doc = readFileSync(path, "utf8");
  const start = doc.indexOf("## Journey planner");
  let next: string;
  if (start < 0) {
    next = `${doc.trimEnd()}\n\n${section}`;
  } else {
    const after = doc.indexOf("\n## ", start + 1);
    next = doc.slice(0, start) + section + (after < 0 ? "" : doc.slice(after + 1));
  }
  writeFileSync(path, next);
}
store.close();
