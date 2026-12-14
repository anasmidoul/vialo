/**
 * Fare-engine performance guards on a fully SYNTHETIC network at real-system scale
 * (synthetic-network.ts). The same guards run on the real ATM tables in test/maintainer/fares/perf.test.ts.
 */
import { describe, expect, it } from "vitest";
import { FareEngine, recommendTitle } from "../../src/fares/index.js";
import type { FareTables } from "../../src/store/types.js";
import { SYNTH_ROUTE, syntheticFares, syntheticFareTables, synthStop } from "./synthetic-network.js";

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

const FROM = synthStop(3, 1); // innermost ring
const MID = synthStop(40, 2);
const TO = synthStop(77, 4); // outermost ring

describe("performance guard on a synthetic real-scale network (warm)", () => {
  const tables = syntheticFareTables();
  const engine = new FareEngine(tables, syntheticFares);

  it("is at real-system scale and prices across all six zones (the guards below measure real work)", () => {
    expect(tables.fareLegRules.length).toBeGreaterThan(20_000);
    expect(tables.stopAreas.length).toBe(800);
    const q = engine.fareBetweenStops(FROM, TO, SYNTH_ROUTE, { riderCategoryIds: [] });
    expect(q.status).toBe("complete");
    expect(JSON.stringify(q)).toContain("SINGLE_6Z");
    const r = recommendTitle(engine, { tripsPerMonth: 44, fromStopId: FROM, toStopId: TO, riderCategoryIds: [] });
    expect(r.status).toBe("ok");
    expect(r.basis.zones).toBe(6);
    expect(r.recommended?.fareProductId).toBe("MONTH_6Z");
    expect(r.alternatives.length).toBeGreaterThan(0);
  });

  it("single O/D fare < 5 ms", () => {
    for (let i = 0; i < 20; i++) engine.fareBetweenStops(FROM, TO, SYNTH_ROUTE);
    const times: number[] = [];
    for (let i = 0; i < 50; i++) {
      const t = performance.now();
      engine.fareBetweenStops(FROM, TO, SYNTH_ROUTE, { riderCategoryIds: ["youth"] });
      times.push(performance.now() - t);
    }
    expect(median(times)).toBeLessThan(5);
  });

  it("recommendation < 50 ms", () => {
    const p = { tripsPerMonth: 44, fromStopId: FROM, toStopId: TO, riderCategoryIds: null };
    for (let i = 0; i < 10; i++) recommendTitle(engine, p);
    const times: number[] = [];
    for (let i = 0; i < 30; i++) {
      const t = performance.now();
      recommendTitle(engine, p);
      recommendTitle(engine, { tripsPerMonth: 30, zones: 4, riderCategoryIds: [] });
      times.push(performance.now() - t);
    }
    expect(median(times)).toBeLessThan(50);
  });

  it("indexes stop_areas and fare_leg_rules once: queries never touch the raw tables", () => {
    const reads: string[] = [];
    let armed = false;
    const touched: string[] = [];
    // Proxy the big ARRAYS themselves: an engine that keeps a reference and scans it per query is caught.
    const watch = <T extends object>(name: string, arr: T[]): T[] =>
      new Proxy(arr, {
        get(target, prop, recv) {
          if (armed) touched.push(`${name}.${String(prop)}`);
          return Reflect.get(target, prop, recv) as unknown;
        },
      });
    const watched: FareTables = { ...tables, stopAreas: watch("stopAreas", tables.stopAreas), fareLegRules: watch("fareLegRules", tables.fareLegRules) };
    const spied = new Proxy(watched, {
      get(target, prop, recv) {
        reads.push(String(prop));
        return Reflect.get(target, prop, recv) as unknown;
      },
    }) as FareTables;
    const e = new FareEngine(spied, syntheticFares);
    expect(reads.filter((r) => r === "stopAreas").length).toBe(1);
    reads.length = 0;
    armed = true;
    e.fareBetweenStops(FROM, TO, SYNTH_ROUTE, { riderCategoryIds: null });
    e.legOptions(
      [
        { fromStopId: FROM, toStopId: MID, routeId: SYNTH_ROUTE, departureEpoch: 0, arrivalEpoch: 600 },
        { fromStopId: MID, toStopId: TO, routeId: SYNTH_ROUTE, departureEpoch: 900, arrivalEpoch: 1500 },
      ],
      { riderCategoryIds: [] },
    );
    recommendTitle(e, { tripsPerMonth: 20, zones: 2, riderCategoryIds: null });
    armed = false;
    expect(reads).toEqual([]);
    expect(touched.slice(0, 5)).toEqual([]);
  });

  it("the array guard itself detects a cached-reference scan", () => {
    let armed = false;
    const touched: string[] = [];
    const watched = new Proxy(tables.stopAreas, {
      get(target, prop, recv) {
        if (armed) touched.push(String(prop));
        return Reflect.get(target, prop, recv) as unknown;
      },
    });
    armed = true;
    watched.filter((x) => x.stopId === FROM);
    expect(touched.length).toBeGreaterThan(0);
  });
});
