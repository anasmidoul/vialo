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
  // Renfe's shape: open-ended from the day it is posted (15 Dec), the dates only in the text. The legs run on 18 Dec.
  const dated = (id: string, text: string, end: number | null = null): RtAlert => ({ ...alert(id, [ent({ routeId: "r-c3" })]), header: { es: text }, activePeriods: [{ start: Date.UTC(2026, 11, 15, 10) / 1000, end }] });
  it("a notice whose text dates other days is still listed, on a line of its own, with its dates", () => {
    const r = run([dated("c5", "Obras durante los días 22 y 23 de diciembre en la línea."), dated("sol", "El 18 de diciembre la estación estará cerrada."), dated("c9", "Servicio suspendido por obras de reforma integral.")]);
    expect(r.map((a) => [a.entityId, a.alternatives, a.textDates, a.onTravelDate])).toEqual([
      ["c5", [1], ["2026-12-22", "2026-12-23"], false],
      ["sol", [1], ["2026-12-18"], true],
      ["c9", [1], null, null],
    ]);
    const lines = journeyAlertLines(r, 2);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Alerts published for these journeys .*El 18 de diciembre.*Servicio suspendido/);
    expect(lines[0]).not.toContain("22 y 23");
    expect(lines[1]).toMatch(/^Alerts on these lines whose text gives other dates than this journey's \(still listed.*22 y 23 de diciembre.*\[dates in its text: 2026-12-22, 2026-12-23\]/);
  });
  it("never apart: the next day (a leg past midnight), a published end, a text not read with certainty", () => {
    const r = run([dated("next", "Obras el 19 de diciembre."), dated("end", "Obras los días 22 y 23 de diciembre.", BASE + 24 * H), dated("unsure", "Obras los días 22 y 23 de diciembre y durante enero.")]);
    expect(r.map((a) => [a.entityId, a.onTravelDate])).toEqual([["next", true], ["end", null], ["unsure", null]]);
    expect(journeyAlertLines(r, 2)).toHaveLength(1);
  });
  it("a lift notice at a station of the journey is listed on a line of its own, with its full text", () => {
    const lift = { ...alert("asc", [ent({ stopId: "SOL" })]), header: { es: "Ascensor de la estación de Sol, con acceso a vía 1, se encuentra fuera de servicio." } };
    const works = dated("c5", "Obras el 18 de diciembre en la línea.");
    const r = run([lift, works]);
    expect(r.map((a) => [a.entityId, a.kind, a.alternatives])).toEqual([["asc", "accessibility", [1]], ["c5", "service", [1]]]);
    const lines = journeyAlertLines(r, 2);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^Alerts published for these journeys .*Obras el 18 de diciembre/);
    expect(lines[0]).not.toContain("Ascensor");
    expect(lines[1]).toMatch(/^Station accessibility notices on these journeys \(lifts, escalators, step-free access; the plan is not changed by them\): alternative 1 — Sol: "Ascensor de la estación de Sol, con acceso a vía 1, se encuentra fuera de servicio\."/);
  });
  it("Madrid opts in; Catalonia does not (its journeys fetch no alerts)", () => {
    expect(madrid.alertsInJourneys).toBe(true);
    expect(catalonia.alertsInJourneys).toBeUndefined();
  });
});
