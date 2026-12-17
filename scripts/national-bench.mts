/**
 * Planner CPU on a spain store by query class: regional (Catalonia, Madrid), long national, and ALSA outside the
 * planning areas (docs/spain.md, stage 7). For each query: CPU (user + system) of the first plan and the median of
 * --runs more, connections fetched and scanned, the best itinerary, and where the time went (store calls by total time).
 *
 *   npx tsx scripts/national-bench.mts --data-dir <dir with store/spain> [--runs 5] [--class regional|national|alsa]
 *     [--rt-dir test/fixtures/spain-rail/rt]
 *
 * With --rt-dir the recorded Renfe GTFS-RT is applied (as plan_journey does by default) at the recording's time,
 * 2026-12-16 18:45; without it, plans are scheduled-only on 2026-12-17. The first plan of each query runs on a
 * store whose per-store memos are as earlier queries left them; give a fresh clone of the file (cp -c) to see a
 * cold page cache.
 */
import { readdirSync, readFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";
import type { RealtimeOverlay } from "../src/core/overlay.js";
import { CsaPlanner } from "../src/journey/csa.js";
import type { PlanRequest, TransitLeg } from "../src/journey/types.js";
import { AppContext } from "../src/mcp/context.js";
import { spain } from "../src/regions/spain.js";
import type { StaticStore } from "../src/store/types.js";

const args = process.argv.slice(2);
const opt = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined);
const RUNS = Number(opt("runs") ?? 5);
const rtDir = opt("rt-dir");
const nowMs = Date.parse("2026-12-16T17:45:00Z");
const files = rtDir ? readdirSync(rtDir) : [];
const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const base = url.split("?")[0]!.split("/").pop()!.replace(/\.pb$/, "");
  const hit = url.startsWith("https://gtfsrt.renfe.com/") ? files.find((f) => f.replace(/_\d{8}T\d{6}Z\.pb$/, "") === base) : undefined;
  return hit ? new Response(readFileSync(join(rtDir!, hit)), { status: 200 }) : new Response("not recorded", { status: 404 });
};
const ctx = new AppContext({
  region: spain,
  dataDir: opt("data-dir") ?? "data",
  now: () => nowMs,
  realtime: rtDir ? { fetch: fetchImpl as typeof fetch, env: {}, now: () => nowMs } : { offline: true, env: {} },
});
const s = ctx.get();

// Store calls by method: count and total ms.
const calls = new Map<string, { n: number; ms: number }>();
const timed = <T extends object>(target: T, label = ""): T =>
  new Proxy(target, {
    get(t, k) {
      const v = (t as Record<string | symbol, unknown>)[k];
      if (typeof v !== "function") return v;
      return (...a: unknown[]) => {
        const t0 = performance.now();
        const r = (v as (...x: unknown[]) => unknown).apply(t, a);
        const e = calls.get(label + String(k)) ?? { n: 0, ms: 0 };
        e.n++;
        e.ms += performance.now() - t0;
        calls.set(label + String(k), e);
        return r;
      };
    },
  });
const store = timed(s.store as StaticStore);
let overlay: RealtimeOverlay | undefined;
if (rtDir) {
  const c0 = process.cpuUsage();
  const o = await s.realtime.buildOverlay();
  const c = process.cpuUsage(c0);
  console.log(`live overlay built in ${((c.user + c.system) / 1000).toFixed(0)} ms CPU`);
  overlay = Object.assign(Object.create(o) as RealtimeOverlay, { get: timed({ get: o.get.bind(o) }, "overlay.").get });
}

type Query = [cls: string, label: string, from: string, to: string, depart: string];
const QUERIES: Query[] = [
  ["regional", "Catalonia: Sants → Mataró", "ROD_71801", "ROD_79500", "08:00"],
  ["regional", "Catalonia: Sants → Girona", "ROD_71801", "ROD_79300", "08:00"],
  ["regional", "Madrid: Atocha → Alcalá", "ROD_18000", "ROD_70103", "08:00"],
  ["national", "Madrid → Barcelona Sants", "ROD_60000", "ROD_71801", "07:00"],
  ["national", "Madrid → Sevilla", "ROD_60000", "ROD_51003", "08:00"],
  ["national", "Madrid → València", "ROD_60000", "ROD_03216", "08:00"],
  ["national", "Barcelona Sants → València", "ROD_71801", "ROD_03216", "08:00"],
  ["alsa", "Oviedo → Gijón (ALSA stops)", "ALSA_0000018600000001", "ALSA_0000010800000001", "08:00"],
  ["alsa", "Madrid Av. América → Granada", "ALSA_0000515500000001", "ALSA_0000908400000001", "08:00"],
  ["alsa", "Madrid Av. América → Santander", "ALSA_0000515500000001", "ALSA_0000042500000001", "08:00"],
];
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
const hhmm = (epoch: number) => new Date(epoch * 1000).toISOString().slice(11, 16);
console.log(`load ${loadavg()[0]!.toFixed(2)}, ${rtDir ? "live data 2026-12-16 18:45" : "scheduled 2026-12-17"}, first plan + median of ${RUNS}`);
for (const [cls, label, from, to, depart] of QUERIES) {
  if (opt("class") && opt("class") !== cls) continue;
  if (!s.store.getStop(from) || !s.store.getStop(to)) {
    console.log(`[${cls}] ${label}: stop missing in this store`);
    continue;
  }
  const [h, m] = (rtDir ? "18:45" : depart).split(":").map(Number) as [number, number];
  const req: PlanRequest = {
    from: { kind: "stop", stopId: from },
    to: { kind: "stop", stopId: to },
    date: rtDir ? "20261216" : "20261217",
    departSeconds: h * 3600 + m * 60,
    ...(overlay ? { overlay, applyRealtime: true } : {}),
  };
  const cpu: number[] = [];
  let first = 0;
  let res: Awaited<ReturnType<CsaPlanner["plan"]>> | undefined;
  let where = "";
  for (let r = 0; r <= RUNS; r++) {
    calls.clear();
    const c0 = process.cpuUsage();
    res = await new CsaPlanner(store, spain).plan(req);
    const c = process.cpuUsage(c0);
    const ms = (c.user + c.system) / 1000;
    if (r === 0) first = ms;
    else cpu.push(ms);
    where = [...calls].filter(([, v]) => v.ms >= 2).sort((a, b) => b[1].ms - a[1].ms).map(([k, v]) => `${k} ${v.ms.toFixed(0)} ms/${v.n}`).join(", ");
  }
  const it = res!.itineraries[0];
  const best = it ? `${hhmm(it.arrivalEpoch)}Z ${it.legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.routeShortName ?? l.routeId).join("+")}` : "none";
  console.log(
    `[${cls}] ${label.padEnd(32)} first ${first.toFixed(0).padStart(5)} ms, median ${RUNS ? median(cpu).toFixed(0).padStart(5) : "    -"} ms; ` +
      `fetched ${res!.stats.connectionsFetched}, scanned ${res!.stats.connectionsScanned}; best ${best} | ${where}`,
  );
}
console.log(`peak RSS ${Math.round(process.resourceUsage().maxRSS / 1024)} MB, load ${loadavg()[0]!.toFixed(2)}`);
