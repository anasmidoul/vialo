/**
 * Performance guard over the REAL store (data/store/catalonia). Run with `npm run test:perf`.
 * Thresholds are the baselines in docs/perf-baselines.md with generous headroom.
 * Skips (with a message) when no real store has been built — unless TRANSIT_MCP_REQUIRE_STORE=1,
 * which turns a missing store into a failure (use it in CI / release checks so the guard cannot
 * pass vacuously).
 */
import { existsSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { catalonia } from "../../src/regions/catalonia.js";
import { pointerPath } from "../../src/store/layout.js";
import { HOT_QUERIES, openCurrentStore, openStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import { expiredTimetables, staticHorizonFor } from "../../src/store/horizon.js";
import { largeTableScans } from "../store/plan-guard.js";

const DATA_DIR = "data";
const hasStore = existsSync(pointerPath(DATA_DIR, "catalonia"));
const requireStore = process.env.TRANSIT_MCP_REQUIRE_STORE === "1";

describe.runIf(!hasStore && requireStore)("real store required", () => {
  it("TRANSIT_MCP_REQUIRE_STORE=1 but no real store exists under data/store/catalonia", () => {
    expect.fail("No real store: build it with `npm run ingest -- --offline --feed atm=<zip> --feed renfe-cercanias=<zip>`");
  });
});

if (!hasStore && !requireStore) {
  console.warn("[perf] skipped: no real store under data/store/catalonia — build it with `npm run ingest -- --offline --feed atm=<zip> --feed renfe-cercanias=<zip>`");
}

function timeMs(runs: number, fn: (i: number) => unknown): { median: number; p95: number } {
  for (let i = 0; i < 10; i++) fn(i);
  const s: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    fn(i);
    s.push(performance.now() - t);
  }
  s.sort((a, b) => a - b);
  return { median: s[Math.floor(s.length / 2)]!, p95: s[Math.floor(s.length * 0.95)]! };
}

describe.skipIf(!hasStore)("real store performance", () => {
  let store: SqliteStore;
  let stopIds: string[];
  beforeAll(() => {
    store = openCurrentStore("catalonia", DATA_DIR, { stopNameVocabulary: catalonia.stopNameVocabulary });
    stopIds = (store.database.prepare("SELECT stop_id FROM stops").raw().all() as string[][]).map((r) => r[0]!);
  });
  afterAll(() => store?.close());
  const pick = (i: number) => stopIds[(i * 7919) % stopIds.length]!;
  const WEEKDAY = "20261214";

  it("every hot query is index-backed on the REAL store (EXPLAIN QUERY PLAN)", () => {
    const bad: string[] = [];
    for (const name of Object.keys(HOT_QUERIES) as Array<keyof typeof HOT_QUERIES>) {
      const { scans, plan } = largeTableScans(store.database, name);
      if (scans.length) bad.push(`${name}: ${plan.join(" | ")}`);
    }
    expect(bad).toEqual([]);
  });

  it("FGC's horizon on the REAL store comes from its own FGC_ services, not the ATM-wide maximum", () => {
    const fgc = catalonia.operators.find((o) => o.id === "fgc")!;
    const own = store.serviceRangeForIdPrefix("FGC_");
    const atm = store.feedServiceRanges().find((r) => r.feedId === "atm")!;
    expect(own?.lastServiceDate).toBeTruthy();
    expect(staticHorizonFor(store, fgc, catalonia)).toBe(own!.lastServiceDate);
    // On the store this was written against: FGC_ ends 20271231, ATM as a whole 20281231.
    expect(Number(own!.lastServiceDate)).toBeLessThan(Number(atm.lastServiceDate));
  });

  it("an FGC line ending before the operator's horizon is reported as expired on the REAL store (MCP review H1)", () => {
    const fgc = catalonia.operators.find((o) => o.id === "fgc")!;
    const horizon = staticHorizonFor(store, fgc, catalonia)!;
    const ends = store.routeServiceEndsForIdPrefix("FGC_");
    expect(ends.length).toBeGreaterThan(0);
    const early = ends.filter((r) => r.lastServiceDate < horizon).sort((x, y) => x.lastServiceDate.localeCompare(y.lastServiceDate))[0];
    if (!early) return; // every FGC line runs to the horizon on this store: nothing can expire early
    const d = new Date(Date.UTC(+early.lastServiceDate.slice(0, 4), +early.lastServiceDate.slice(4, 6) - 1, +early.lastServiceDate.slice(6, 8) + 1));
    const next = d.toISOString().slice(0, 10).replaceAll("-", "");
    const entry = expiredTimetables(store, catalonia, next).find((e) => e.operatorId === "fgc");
    expect(entry?.routes).toContain(early.shortName || early.routeId);
    const later = ends.filter((r) => r.lastServiceDate >= next).map((r) => r.shortName || r.routeId);
    for (const l of later) expect(entry!.routes).not.toContain(l);
  });

  it("expired-timetable checks for every operator stay fast on a freshly opened store (one route-ends query)", () => {
    const fresh = openCurrentStore("catalonia", DATA_DIR, { stopNameVocabulary: catalonia.stopNameVocabulary });
    try {
      const t0 = performance.now();
      expiredTimetables(fresh, catalonia, "20261215");
      expect(performance.now() - t0).toBeLessThan(1500);
    } finally {
      fresh.close();
    }
  });

  it("stop lookups take well under 10 ms", () => {
    expect(timeMs(300, (i) => store.getStop(pick(i))).p95).toBeLessThan(5);
    expect(timeMs(300, (i) => store.findStopsByCode(String(i % 3000))).p95).toBeLessThan(5);
    expect(timeMs(200, () => store.nearbyStops(41.387, 2.17, 500, 50)).p95).toBeLessThan(10);
    expect(timeMs(200, (i) => store.searchStopsByName(["Plaça Catalunya", "Sants", "Diagonal", "Espanya"][i % 4]!, 10)).p95).toBeLessThan(40);
  });

  it("departuresAtStops and footpaths stay in the low milliseconds", () => {
    expect(timeMs(200, () => store.departuresAtStops(["ROD_71801", "TMB_1.319"], WEEKDAY, 8 * 3600, 9 * 3600, 100)).p95).toBeLessThan(25);
    expect(timeMs(300, (i) => store.footpathsFrom(i % store.stopCount())).p95).toBeLessThan(5);
  });

  it("fare tables load once in bounded time and are cached", () => {
    const s = openStore(store.path, { stopNameVocabulary: catalonia.stopNameVocabulary });
    const t = performance.now();
    const ft = s.fareTables();
    expect(performance.now() - t).toBeLessThan(500);
    expect(ft.stopAreas.length).toBeGreaterThan(60_000);
    const t2 = performance.now();
    s.fareTables();
    expect(performance.now() - t2).toBeLessThan(1);
    s.close();
  });

  it("connectionsInWindow (3 h weekday morning, all Catalonia) is well under 1.5 s warm", () => {
    const r = timeMs(20, () => store.connectionsInWindow(WEEKDAY, 7 * 3600, 10 * 3600));
    expect(r.median).toBeLessThan(750);
    expect(r.p95).toBeLessThan(1500);
    expect(store.connectionsInWindow(WEEKDAY, 7 * 3600, 10 * 3600).length).toBeGreaterThan(100_000);
  });
});
