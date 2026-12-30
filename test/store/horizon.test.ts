import { describe, expect, it } from "vitest";
import type { OperatorConfig, RegionConfig } from "../../src/config/types.js";
import { describeExpired, expiredTimetables, relevantExpired, staticHorizonFor } from "../../src/store/horizon.js";
import type { FeedServiceRange, StaticStore } from "../../src/store/types.js";

const store = (ranges: FeedServiceRange[] | undefined) => ({ feedServiceRanges: ranges ? () => ranges : undefined }) as unknown as StaticStore;
const op = (id: string, prefixes: string[]) => ({ id, name: id.toUpperCase(), staticIdPrefixes: prefixes }) as unknown as OperatorConfig;
const ranges: FeedServiceRange[] = [
  { feedId: "rail", idPrefix: "R_", firstServiceDate: "20261201", lastServiceDate: "20270109" },
  { feedId: "main", idPrefix: null, firstServiceDate: "20261201", lastServiceDate: "20270630" },
];

describe("static timetable horizon", () => {
  it("uses the operator's namespaced feed, else the un-namespaced feeds", () => {
    expect(staticHorizonFor(store(ranges), op("rail", ["R_"]))).toBe("20270109");
    expect(staticHorizonFor(store(ranges), op("bus", ["B_"]))).toBe("20270630");
    expect(staticHorizonFor(store(undefined), op("rail", ["R_"]))).toBeNull();
  });
  it("fills a missing idPrefix (stores ingested before it was recorded) from the region feed config", () => {
    const legacy: FeedServiceRange[] = [
      { feedId: "rail", idPrefix: null, firstServiceDate: "20261201", lastServiceDate: "20270109" },
      { feedId: "main", idPrefix: null, firstServiceDate: "20261201", lastServiceDate: "20281231" },
    ];
    const region = { staticFeeds: [{ id: "rail", idPrefix: "R_" }, { id: "main", idPrefix: null }], operators: [] } as unknown as RegionConfig;
    // Without the region the rail range is pooled with the main feed and its horizon is lost.
    expect(staticHorizonFor(store(legacy), op("rail", ["R_"]))).toBe("20281231");
    expect(staticHorizonFor(store(legacy), op("rail", ["R_"]), region)).toBe("20270109");
    expect(staticHorizonFor(store(legacy), op("bus", ["B_"]), region)).toBe("20281231");
  });
  it("inside an un-namespaced feed, prefers the operator's own service-id prefix range", () => {
    const prefixRanges: Record<string, { firstServiceDate: string | null; lastServiceDate: string | null }> = {
      F_: { firstServiceDate: "20261201", lastServiceDate: "20271231" },
      T1_: { firstServiceDate: "20261201", lastServiceDate: "20270327" },
    };
    const s = {
      feedServiceRanges: () => [{ feedId: "main", idPrefix: null, firstServiceDate: "20180101", lastServiceDate: "20281231" }],
      serviceRangeForIdPrefix: (p: string) => prefixRanges[p] ?? null,
    } as unknown as StaticStore;
    expect(staticHorizonFor(s, op("f", ["F_"]))).toBe("20271231");
    // Several prefixes: the latest of those that exist.
    expect(staticHorizonFor(s, op("t", ["T1_", "T2_"]))).toBe("20270327");
    // No service carries the prefix, or the catch-all "" prefix: the whole feed's horizon.
    expect(staticHorizonFor(s, op("x", ["X_"]))).toBe("20281231");
    expect(staticHorizonFor(s, op("all", [""]))).toBe("20281231");
    // A namespaced feed still wins over the prefix scan.
    const ns = { ...s, feedServiceRanges: () => [...ranges, { feedId: "f", idPrefix: "F_", firstServiceDate: null, lastServiceDate: "20270101" }] } as unknown as StaticStore;
    expect(staticHorizonFor(ns, op("f", ["F_"]))).toBe("20270101");
  });

  it("reports only operators past their horizon; the last day itself is still covered", () => {
    const region = { operators: [op("rail", ["R_"]), op("bus", ["B_"])] } as unknown as RegionConfig;
    expect(expiredTimetables(store(ranges), region, "20270109")).toEqual([]);
    const exp = expiredTimetables(store(ranges), region, "20270110");
    expect(exp).toEqual([{ operatorId: "rail", name: "RAIL", lastServiceDate: "20270109" }]);
    expect(describeExpired(exp, "20270110")).toMatch(/expired, not that there is no service/);
    expect(describeExpired([], "20270110")).toBeNull();
  });

  // MCP review of the public candidate (H1): FGC's Montserrat rack railway runs to 2027-12-31, every other FGC line
  // ends 2026-12-31, so the operator's horizon never expired and RL1/S1 vanished silently from 2027 plans.
  it("reports an operator's lines whose timetable ends before the date, even when another line runs longer", () => {
    const routeEnds: Record<string, Array<{ routeId: string; shortName: string | null; lastServiceDate: string }>> = {
      F_: [
        { routeId: "F_S1", shortName: "S1", lastServiceDate: "20261231" },
        { routeId: "F_RL1", shortName: "RL1", lastServiceDate: "20261231" },
        { routeId: "F_MM", shortName: "MM", lastServiceDate: "20271231" },
        { routeId: "F_OLD", shortName: "OLD", lastServiceDate: "20261101" }, // ended before the ingest: not an expiry
        { routeId: "F_S5a", shortName: "S5", lastServiceDate: "20261231" }, // a variant ends, the line goes on
        { routeId: "F_S5b", shortName: "S5", lastServiceDate: "20271231" },
      ],
    };
    const s = {
      feedServiceRanges: () => [{ feedId: "main", idPrefix: null, firstServiceDate: "20261101", lastServiceDate: "20281231" }],
      serviceRangeForIdPrefix: () => ({ firstServiceDate: "20261101", lastServiceDate: "20271231" }),
      routeServiceEndsForIdPrefix: (p: string) => routeEnds[p] ?? [],
      provenance: () => ({ ingestedAt: "2026-12-13T17:00:00.000Z" }),
    } as unknown as StaticStore;
    const region = { timezone: "Europe/Madrid", operators: [op("f", ["F_"])] } as unknown as RegionConfig;
    expect(expiredTimetables(s, region, "20261231")).toEqual([]);
    const exp = expiredTimetables(s, region, "20270104");
    expect(exp).toEqual([{ operatorId: "f", name: "F", lastServiceDate: "20261231", routes: ["RL1", "S1"] }]);
    const text = describeExpired(exp, "20270104")!;
    expect(text).toContain("F lines RL1, S1 (timetable ends 2026-12-31; other lines of this operator continue)");
    expect(text).toMatch(/expired, not that there is no service/);
    expect(text).not.toContain("MM");
    // Past the operator's own horizon the whole operator is reported, not a line list.
    expect(expiredTimetables(s, region, "20280101")).toEqual([{ operatorId: "f", name: "F", lastServiceDate: "20271231" }]);
  });
});

describe("relevantExpired: which expiries concern a journey", () => {
  const whole = { operatorId: "a", name: "A", lastServiceDate: "20261210" };
  const lines = { operatorId: "b", name: "B", lastServiceDate: "20261210", routes: ["R4"] };
  const leg = (operatorId: string, routeShortName: string | null, routeId = "X") => ({ operatorId, routeShortName, routeId });
  it("keeps a whole operator's expiry for any journey", () => {
    expect(relevantExpired([whole], [leg("c", "R1")])).toEqual([whole]);
  });
  it("keeps a line-level expiry only when a leg rides that line, or when there are no legs", () => {
    expect(relevantExpired([lines], [leg("b", "R2")])).toEqual([]);
    expect(relevantExpired([lines], [leg("c", "R4")])).toEqual([]);
    expect(relevantExpired([lines], [leg("b", "R4")])).toEqual([lines]);
    expect(relevantExpired([lines], [leg("b", null, "R4")])).toEqual([lines]);
    expect(relevantExpired([lines], [])).toEqual([lines]);
    expect(relevantExpired([lines], null)).toEqual([lines]);
  });
  it("with the lines at both ends: only the operators or lines found there or ridden, never another city's", () => {
    expect(relevantExpired([whole, lines], [leg("c", "R1")], [leg("c", "R1")])).toEqual([]);
    expect(relevantExpired([whole, lines], [], [leg("c", "R1")])).toEqual([]);
    expect(relevantExpired([whole, lines], [], [leg("a", "R9"), leg("b", "R4")])).toEqual([whole, lines]);
    expect(relevantExpired([whole, lines], [leg("a", "R1")], [leg("c", "R1")])).toEqual([whole]);
  });
});
