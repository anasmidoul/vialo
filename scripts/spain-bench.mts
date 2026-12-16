/**
 * Planner CPU on the golden local queries: the spain store against the regional stores (docs/spain.md, stage 6).
 *
 *   npx tsx scripts/spain-bench.mts --spain-dir <dir with store/spain> --regional-dir <dir with store/catalonia and
 *     store/madrid> [--runs 9]
 *
 * Every stop-to-stop plan_journey query of test/golden/{catalonia,madrid}.json (madrid's REN_ ids are ROD_ in spain),
 * at the golden clock (2026-12-16 18:45 unless the query gives a date and time). Runs are interleaved (regional, then
 * spain, query by query) so drift hits both alike; the CPU time (user + system) of each plan is kept, and the median
 * per query is reported with the ratio of the summed medians. Long Barcelona–Madrid searches are timed on spain only.
 */
import { readFileSync } from "node:fs";
import type { RegionConfig } from "../src/config/types.js";
import { CsaPlanner } from "../src/journey/csa.js";
import type { PlanRequest } from "../src/journey/types.js";
import { catalonia } from "../src/regions/catalonia.js";
import { madrid } from "../src/regions/madrid.js";
import { spain } from "../src/regions/spain.js";
import { openCurrentStore } from "../src/store/sqlite-store.js";

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const RUNS = Number(opt("runs") ?? 9);
const open = (r: RegionConfig, dir: string) => new CsaPlanner(openCurrentStore(r.id, dir, { stopNameVocabulary: r.stopNameVocabulary }), r);
const spainPlanner = open(spain, opt("spain-dir")!);

type Q = { id: string; tool: string; args: { from_stop_id?: string; to_stop_id?: string; date?: string; time?: string } };
const request = (q: Q, rename: (id: string) => string): PlanRequest => {
  const [h, m] = (q.args.time ?? "18:45").split(":").map(Number) as [number, number];
  return { from: { kind: "stop", stopId: rename(q.args.from_stop_id!) }, to: { kind: "stop", stopId: rename(q.args.to_stop_id!) }, date: (q.args.date ?? "2026-12-16").replaceAll("-", ""), departSeconds: h * 3600 + m * 60 };
};
const cpuMs = async (p: CsaPlanner, req: PlanRequest) => {
  const c0 = process.cpuUsage();
  const res = await p.plan(req);
  const c = process.cpuUsage(c0);
  return { ms: (c.user + c.system) / 1000, best: res.itineraries[0]?.arrivalEpoch ?? null };
};
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

let regSum = 0;
let spainSum = 0;
for (const [region, file, rename] of [
  [catalonia, "test/golden/catalonia.json", (id: string) => id],
  [madrid, "test/golden/madrid.json", (id: string) => id.replace(/^REN_/, "ROD_")],
] as const) {
  const regional = open(region, opt("regional-dir")!);
  const queries = (JSON.parse(readFileSync(file, "utf8")) as Q[]).filter((q) => q.tool === "plan_journey" && q.args.from_stop_id && q.args.to_stop_id);
  console.log(`${region.id}: ${queries.length} queries, ${RUNS} interleaved runs (median CPU ms: regional / spain, best arrival)`);
  for (const q of queries) {
    const r = { ms: [] as number[], best: null as number | null };
    const s = { ms: [] as number[], best: null as number | null };
    await regional.plan(request(q, (id) => id)); // warm-up
    await spainPlanner.plan(request(q, rename));
    for (let k = 0; k < RUNS; k++) {
      const a = await cpuMs(regional, request(q, (id) => id));
      const b = await cpuMs(spainPlanner, request(q, rename));
      r.ms.push(a.ms);
      s.ms.push(b.ms);
      r.best = a.best;
      s.best = b.best;
    }
    regSum += median(r.ms);
    spainSum += median(s.ms);
    const best = r.best === s.best ? "same" : s.best !== null && r.best !== null && s.best < r.best ? `spain ${Math.round((r.best - s.best) / 60)} min earlier` : "differs";
    console.log(`  ${q.id.padEnd(34)} ${median(r.ms).toFixed(1).padStart(7)} / ${median(s.ms).toFixed(1).padStart(7)}  ${best}`);
  }
}
console.log(`local total (sum of medians): regional ${regSum.toFixed(0)} ms, spain ${spainSum.toFixed(0)} ms (${((spainSum / regSum - 1) * 100).toFixed(1)} %)`);

for (const [label, from, to, time] of [
  ["Sants → Puerta de Atocha 07:00", "ROD_71801", "ROD_60000", "07:00"],
  ["FGC Sant Cugat → EMT 49 06:30", "FGC_SC", "EMT_49", "06:30"],
] as const) {
  const req = request({ id: label, tool: "plan_journey", args: { from_stop_id: from, to_stop_id: to, date: "2026-12-17", time } }, (id) => id);
  await spainPlanner.plan(req);
  const ms: number[] = [];
  for (let k = 0; k < Math.min(RUNS, 5); k++) ms.push((await cpuMs(spainPlanner, req)).ms);
  console.log(`long: ${label}: median ${median(ms).toFixed(0)} ms CPU`);
}
console.log(`peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MB`);
