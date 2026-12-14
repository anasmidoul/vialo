/**
 * Fare latency baselines on the REAL store (full ATM fare tables): engine construction, a single
 * O/D fare, and a monthly-pattern title recommendation. `--write` replaces the "## Fares" section
 * of docs/perf-baselines.md (other sections untouched).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { FareEngine, recommendTitle } from "../src/fares/index.js";
import { catalonia } from "../src/regions/catalonia.js";
import { openCurrentStore } from "../src/store/index.js";

const store = openCurrentStore("catalonia", "data", { stopNameVocabulary: catalonia.stopNameVocabulary });
const t0 = performance.now();
const engine = new FareEngine(store.fareTables(), catalonia.fares!);
const buildMs = performance.now() - t0;

function bench(fn: () => unknown, runs = 300): { median: number; p95: number } {
  for (let i = 0; i < 20; i++) fn();
  const xs: number[] = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    fn();
    xs.push(performance.now() - s);
  }
  xs.sort((a, b) => a - b);
  return { median: xs[Math.floor(runs / 2)]!, p95: xs[Math.floor(runs * 0.95)]! };
}
const od = bench(() => engine.fareBetweenStops("TMB_1.111", "FGC_AB", null, { riderCategoryIds: null }));
const recZones = bench(() => recommendTitle(engine, { tripsPerMonth: 44, zones: 1, riderCategoryIds: null }));
const recOd = bench(() => recommendTitle(engine, { tripsPerMonth: 44, fromStopId: "TMB_1.111", toStopId: "FGC_AB", riderCategoryIds: ["menors_30"] }));
const f = (x: { median: number; p95: number }) => `${x.median.toFixed(3)} ms | ${x.p95.toFixed(3)} ms`;
const section = `## Fares

Measured ${new Date().toISOString().slice(0, 10)} by \`npx tsx scripts/fare-bench.ts --write\` on the full store (${store.provenance().storeVersion}); 300 warm runs after 20 warm-up.

| operation | median | p95 |
|---|---|---|
| single O/D fare (TMB_1.111 → FGC_AB, 3 zones, all titles) | ${f(od)} |
| title recommendation, 44 trips/month, by zone count | ${f(recZones)} |
| title recommendation, 44 trips/month, by O/D, under-30 declared | ${f(recOd)} |

FareEngine construction (indexes 68,089 stop_areas + 23,478 leg rules once): ${buildMs.toFixed(1)} ms. Queries never scan stop_areas (guarded by test/fares/perf.test.ts).
`;
process.stdout.write(section);
if (process.argv.includes("--write")) {
  const path = "docs/perf-baselines.md";
  const doc = readFileSync(path, "utf8");
  const start = doc.indexOf("## Fares");
  const after = start < 0 ? -1 : doc.indexOf("\n## ", start + 1);
  writeFileSync(path, start < 0 ? `${doc.trimEnd()}\n\n${section}` : doc.slice(0, start) + section + (after < 0 ? "" : doc.slice(after + 1)));
}
store.close();
