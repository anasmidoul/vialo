/**
 * Journey planner benchmark on the FULL Madrid store (same method as scripts/planner-bench.ts for Catalonia).
 *
 *   npx tsx scripts/planner-bench-madrid.ts [--date 20261217] [--runs 3] [--write]
 *
 * 10 O/D pairs × 2 departures (08:00, 18:30), `runs` timed runs each after one warm-up. Reports median / p95
 * latency, the store's per-query CPU time and peak RSS. With --write, the "## Journey planner — Madrid"
 * section of docs/perf-baselines.md is replaced (or appended if absent).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, platform, release, totalmem } from "node:os";
import { CsaPlanner } from "../src/journey/csa.js";
import { madrid } from "../src/regions/madrid.js";
import { openCurrentStore } from "../src/store/sqlite-store.js";

const args = process.argv.slice(2);
const opt = (name: string, dflt: string) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1]! : dflt;
};
const DATE = opt("date", "20261217");
const RUNS = Number(opt("runs", "3"));

/** Stop ids, so the pairs do not depend on name ranking: Cercanías, interurban and EMT endpoints (no Metro: no timetable). */
const PAIRS: Array<[string, string]> = [];
const NAMED: Array<[string, string]> = [
  ["Getafe Centro", "Sol"],
  ["Alcalá de Henares", "Atocha"],
  ["Móstoles", "Príncipe Pío"],
  ["Aranjuez", "Chamartín"],
  ["Villalba", "Nuevos Ministerios"],
  ["Fuenlabrada", "Plaza de Castilla"],
  ["Pozuelo", "Moncloa"],
  ["Alcobendas", "Avenida de América"],
  ["Parla", "Aluche"],
  ["Torrejón de Ardoz", "Méndez Álvaro"],
];
const DEPARTURES = [8 * 3600, 18 * 3600 + 30 * 60];

const store = openCurrentStore(madrid.id, "data", { stopNameVocabulary: madrid.stopNameVocabulary });
const planner = new CsaPlanner(store, madrid);
const prov = store.provenance();
const resolveStop = (name: string) => {
  const s = store.searchStopsByName(name, 5).find((c) => !/^(est|acc|par)_4_|^4__/.test(c.stopId));
  if (!s) throw new Error(`no stop matches '${name}'`);
  return s;
};
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))]!;

let peakRss = process.memoryUsage().rss;
const rows: string[] = [];
const all: number[] = [];
const cpu: number[] = [];
const scanned: number[] = [];
let found = 0;
for (const [a, b] of NAMED) {
  const from = resolveStop(a);
  const to = resolveStop(b);
  PAIRS.push([from.stopId, to.stopId]);
  for (const dep of DEPARTURES) {
    const req = { from: { kind: "stop" as const, stopId: from.stopId }, to: { kind: "stop" as const, stopId: to.stopId }, date: DATE, departSeconds: dep };
    let res = await planner.plan(req); // warm-up
    const times: number[] = [];
    for (let r = 0; r < RUNS; r++) {
      const c0 = process.cpuUsage();
      const t0 = performance.now();
      res = await planner.plan(req);
      times.push(performance.now() - t0);
      const c = process.cpuUsage(c0);
      cpu.push((c.user + c.system) / 1000);
      peakRss = Math.max(peakRss, process.memoryUsage().rss);
    }
    all.push(...times);
    scanned.push(res.stats.connectionsScanned);
    const best = res.itineraries[0];
    if (best) found++;
    const legs = best ? best.legs.filter((l) => l.mode === "transit").map((l) => l.routeShortName).join(" → ") : "";
    rows.push(
      `| ${from.name} → ${to.name} | ${dep === DEPARTURES[0] ? "08:00" : "18:30"} | ${pct(times, 50).toFixed(0)} | ${res.stats.connectionsFetched} | ${res.stats.connectionsScanned} | ${res.itineraries.length} | ${best ? `${Math.round(best.durationSeconds / 60)} min, ${best.transfers} tr (${legs})` : res.notes.map((n) => n.code).join(",")} |`,
    );
  }
}
const maxRss = Math.max(peakRss, process.resourceUsage().maxRSS * 1024);
const mb = (b: number) => `${Math.round(b / 1024 / 1024)} MB`;

const section = `## Journey planner — Madrid

Measured by \`scripts/planner-bench-madrid.ts\` on **${new Date().toISOString().slice(0, 10)}** — ${platform()} ${arch()} (${release()}), ${cpus()[0]?.model ?? "?"} × ${cpus().length}, ${mb(totalmem())} RAM, Node ${process.version}.
Store \`${prov.storeVersion}\` (CRTM interurban, urban, light rail + Renfe Cercanías Madrid + EMT; Metro stations without a timetable), query date ${DATE},
same planner and method as the Catalonia section above. ${NAMED.length} O/D pairs × 2 departures = ${rows.length} queries, ${RUNS} timed runs each after one warm-up.
CPU is the process user + system time per query (one thread does the work, so it is close to the latency).

| metric | value |
|---|---|
| queries with ≥ 1 itinerary | ${found} / ${rows.length} |
| **median latency** | **${pct(all, 50).toFixed(0)} ms** |
| **p95 latency** | **${pct(all, 95).toFixed(0)} ms** |
| max latency | ${Math.max(...all).toFixed(0)} ms |
| median CPU per query | ${pct(cpu, 50).toFixed(0)} ms |
| median connections scanned (all rounds and re-runs) | ${pct(scanned, 50)} |
| **peak RSS** (process maxRSS) | **${mb(maxRss)}** |

| O/D | depart | median ms | connections fetched | scanned | itineraries | best |
|---|---|---|---|---|---|---|
${rows.join("\n")}
`;

process.stdout.write(section);
if (args.includes("--write")) {
  const path = "docs/perf-baselines.md";
  const doc = readFileSync(path, "utf8");
  const head = "## Journey planner — Madrid";
  const start = doc.indexOf(head);
  let next: string;
  if (start < 0) next = `${doc.trimEnd()}\n\n${section}`;
  else {
    const after = doc.indexOf("\n## ", start + 1);
    next = doc.slice(0, start) + section + (after < 0 ? "" : doc.slice(after + 1));
  }
  writeFileSync(path, next);
}
store.close();
