/** Alerts in planned journeys (T9): which published alerts are listed with which alternative. Invented ids only. */
import { describe, expect, it } from "vitest";
import { journeyAlertLines, journeyAlerts } from "../../src/journey/alerts.js";
import type { Itinerary } from "../../src/journey/types.js";
import type { RtAlert, RtInformedEntity, RtSnapshot } from "../../src/realtime/types.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";

const H = 3600;
const BASE = 1_800_000_000;
const leg = (o: { trip: string; route: string; name: string; from: string; to: string; dep: number; arr: number }) =>
  ({ mode: "transit", tripId: o.trip, routeId: o.route, routeShortName: o.name, operatorId: "op", fromStopId: o.from, toStopId: o.to, serviceDate: "20261218", departureEpoch: BASE + o.dep, arrivalEpoch: BASE + o.arr }) as never;
// Alternative 1: C3 A → SOL_P (platform of station SOL) 18:00–18:40. Alternative 2: line 7 B → C, 19:00–19:30.
const ITS = [{ legs: [leg({ trip: "t1", route: "r-c3", name: "C3", from: "A", to: "SOL_P", dep: 18 * H, arr: 18 * H + 2400 })] }, { legs: [leg({ trip: "t2", route: "r-7", name: "7", from: "B", to: "C", dep: 19 * H, arr: 19 * H + 1800 })] }] as unknown as Itinerary[];
const STOPS = { name: (id: string) => ({ SOL_P: "Sol" })[id] ?? null, parent: (id: string) => (id === "SOL_P" ? "SOL" : null) };
const ent = (e: Partial<RtInformedEntity>): RtInformedEntity => ({ agencyId: null, rtRouteId: null, routeId: null, rtStopId: null, stopId: null, rtTripId: null, tripId: null, startDate: null, resolved: true, ...e }) as RtInformedEntity;
const alert = (id: string, entities: RtInformedEntity[], from?: number, to?: number): RtAlert => ({
  entityId: id,
  cause: "UNKNOWN_CAUSE",
  effect: "UNKNOWN_EFFECT",
  header: { es: `Aviso ${id}` },
  description: {},
  url: {},
  activePeriods: from === undefined ? [] : [{ start: BASE + from, end: BASE + to! }],
  informedEntities: entities,
});
const snap = (items: RtAlert[], coverage = "live"): RtSnapshot<RtAlert> => ({ feedId: "f", operatorId: "op", coverage, note: { reason: null, detail: "" }, provenance: null, items, resolution: null, sourceUrl: null }) as never;
const run = (items: RtAlert[], coverage?: string) => journeyAlerts(ITS, [snap(items, coverage)], STOPS, ["es"]);

describe("journeyAlerts", () => {
  it("a station closed 17:00–20:30 is listed with the alternative arriving there at 18:40, by its station id", () => {
    const r = run([alert("sol", [ent({ stopId: "SOL" })], 17 * H, 20.5 * H)]);
    expect(r.map((a) => [a.text, a.alternatives, a.matches])).toEqual([["Aviso sol", [1], ["Sol"]]]);
  });
  it("only while the leg runs: a closure ending before arrival, or a line notice for another hour, is not listed", () => {
    expect(run([alert("early", [ent({ stopId: "SOL" })], 17 * H, 18 * H + 600)])).toEqual([]);
    expect(run([alert("later", [ent({ routeId: "r-7" })], 20 * H, 21 * H)])).toEqual([]);
    expect(run([alert("now", [ent({ routeId: "r-7" })], 19 * H + 900, 20 * H)])[0]!.matches).toEqual(["line 7"]);
  });
  it("a line at a stop matches only that line; a trip matches only on its service date; no period = always", () => {
    expect(run([alert("x", [ent({ routeId: "r-7", stopId: "SOL" })])])).toEqual([]);
    expect(run([alert("y", [ent({ routeId: "r-c3", stopId: "SOL" })])])[0]!.matches).toEqual(["C3 at Sol"]);
    expect(run([alert("t", [ent({ tripId: "t2", startDate: "20261219" })])])).toEqual([]);
    expect(run([alert("t", [ent({ tripId: "t2", startDate: "20261218" })])])[0]!.alternatives).toEqual([2]);
  });
  it("network-wide notices and non-live snapshots are not listed; one notice under two ids is listed once", () => {
    expect(run([alert("all", [ent({ agencyId: "op" })])])).toEqual([]);
    expect(run([alert("sol", [ent({ stopId: "SOL" })])], "stale")).toEqual([]);
    const twice = run([alert("a", [ent({ routeId: "r-c3" })]), { ...alert("a", [ent({ routeId: "r-7" })]), entityId: "a2" }]);
    expect(twice.map((a) => a.alternatives)).toEqual([[1, 2]]);
    expect(journeyAlertLines(twice, 2)[0]).toContain('alternatives 1, 2 — line C3; line 7: "Aviso a"');
  });
  it("Madrid opts in; Catalonia does not (its journeys fetch no alerts)", () => {
    expect(madrid.alertsInJourneys).toBe(true);
    expect(catalonia.alertsInJourneys).toBeUndefined();
  });
});
