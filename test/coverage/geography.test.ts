/**
 * Geographic coverage inventory (src/coverage/). SYNTHETIC boundaries and stops: square "municipalities"
 * with invented names and codes in the ICGC field layout; nothing here is real geography or service.
 * The last block ingests the synthetic demo feed (test/fixtures/region-demo) and regenerates the
 * inventory from that store, as scripts/geo-coverage.ts does from the real one.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { buildInventory, locate, parseBoundaries, type OperatorCapability, type StopFacts } from "../../src/coverage/geography.js";
import { readStoreFacts } from "../../src/coverage/store-facts.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore } from "../../src/store/sqlite-store.js";
import { DEMO_FEED_DIR, demoRegion } from "../helpers/demo-region.js";

/** A square municipality [lon0, lat0]–[lon1, lat1], optionally with a square hole. */
function muni(code: string, name: string, comarca: [string, string], province: [string, string], box: number[], hole?: number[]) {
  const ring = (b: number[]) => [[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]];
  return {
    type: "Feature",
    properties: { CODIMUNI: code, NOMMUNI: name, CODICOMAR: comarca[0], NOMCOMAR: comarca[1], CODIPROV: province[0], NOMPROV: province[1] },
    geometry: { type: "Polygon", coordinates: hole ? [ring(box), ring(hole)] : [ring(box)] },
  };
}
const P1: [string, string] = ["08", "Província U"];
const P2: [string, string] = ["17", "Província V"];
const BOUNDS = parseBoundaries({
  type: "FeatureCollection",
  features: [
    muni("080001", "Vila Alfa", ["01", "Comarca U1"], P1, [2.0, 41.0, 2.1, 41.1], [2.04, 41.04, 2.06, 41.06]),
    muni("080002", "Vila Beta", ["01", "Comarca U1"], P1, [2.1, 41.0, 2.2, 41.1]),
    muni("170001", "Vila Gamma", ["02", "Comarca V1"], P2, [2.0, 41.1, 2.2, 41.2]),
    muni("080003", "Enclau Delta", ["01", "Comarca U1"], P1, [2.04, 41.04, 2.06, 41.06]),
  ],
});

const cap = (key: string, live: OperatorCapability["live"], alerts: OperatorCapability["alerts"], liveRouteTypes: OperatorCapability["liveRouteTypes"] = "all"): OperatorCapability => ({ key, name: key.toUpperCase(), operatorId: key, live, liveRouteTypes, alerts, note: "synthetic" });
const CAPS = [cap("rail", "live-trip-updates", "partial", [2]), cap("bus", "scheduled-only", "unavailable"), cap("metro", "live-stop-level-with-user-key", "partial")];
const stop = (stopId: string, lat: number, lon: number, routes: Array<[string, number, string]>, extra: Partial<StopFacts> = {}): StopFacts => ({
  stopId,
  lat,
  lon,
  routes: routes.map(([routeId, routeType, operator]) => ({ routeId, routeType, operator })),
  hops: routes.length ? 4 : 0,
  plausibleHops: routes.length ? 4 : 0,
  fareZone: false,
  ...extra,
});

describe("boundaries and municipality assignment", () => {
  it("assigns a stop to the municipality containing it, holes included", () => {
    expect(locate(BOUNDS, 41.02, 2.02)).toEqual({ code: "080001" });
    expect(locate(BOUNDS, 41.05, 2.05)).toEqual({ code: "080003" }); // inside Alfa's hole = Delta
    expect(locate(BOUNDS, 41.05, 2.15)).toEqual({ code: "080002" });
    expect(locate(BOUNDS, 41.15, 2.1)).toEqual({ code: "170001" });
  });

  // Geography review of the public candidate (M1): a 250 m snap meant for coastal stops also pulled 11 stops
  // in Huesca (Aragon) across the land border into Tremp and Vilaller. A stop outside every boundary is outside.
  it("never assigns stops with bad or outside coordinates to Catalonia, not even 125 m across a border", () => {
    expect(locate(BOUNDS, 0, 0)).toEqual({ code: null, reason: "invalid-coordinates" });
    expect(locate(BOUNDS, NaN, 2.05)).toEqual({ code: null, reason: "invalid-coordinates" });
    expect(locate(BOUNDS, 95, 2.05)).toEqual({ code: null, reason: "invalid-coordinates" });
    expect(locate(BOUNDS, 43.6, 1.44)).toEqual({ code: null, reason: "outside-boundaries" }); // far away (another country)
    const justOff = 41.0 - 125 / 110_540; // ~125 m south of Alfa's edge
    expect(locate(BOUNDS, justOff, 2.05)).toEqual({ code: null, reason: "outside-boundaries" });
    const farOff = 41.0 - 1000 / 110_540; // ~1 km off
    expect(locate(BOUNDS, farOff, 2.05)).toEqual({ code: null, reason: "outside-boundaries" });
  });

  it("rejects malformed boundary files instead of guessing", () => {
    expect(() => parseBoundaries({ type: "Feature" })).toThrow(/FeatureCollection/);
    expect(() => parseBoundaries({ type: "FeatureCollection", features: [muni("8001", "X", ["01", "C"], P1, [0, 0, 1, 1])] })).toThrow(/6 digits/);
    const dup = muni("080001", "X", ["01", "C"], P1, [0, 0, 1, 1]);
    expect(() => parseBoundaries({ type: "FeatureCollection", features: [dup, dup] })).toThrow(/twice/);
    const bad = { ...dup, geometry: { type: "Polygon", coordinates: [[[0, 0], [1, 0], [0, 0]]] } };
    expect(() => parseBoundaries({ type: "FeatureCollection", features: [bad] })).toThrow(/invalid ring/);
    const noName = { ...dup, properties: { ...dup.properties, NOMMUNI: "" } };
    expect(() => parseBoundaries({ type: "FeatureCollection", features: [noName] })).toThrow(/NOMMUNI/);
  });
});

describe("inventory", () => {
  const stops = [
    stop("R1", 41.02, 2.02, [["RAIL_A", 2, "rail"], ["BUS_A", 3, "bus"]], { fareZone: true }),
    stop("RB", 41.03, 2.03, [["RAIL_BUSREPL", 3, "rail"]]), // the rail operator's replacement bus: no live
    stop("B1", 41.05, 2.15, [["BUS_B", 3, "bus"]]),
    stop("M1", 41.05, 2.05, [["METRO_D", 1, "metro"]]),
    stop("NOSVC", 41.15, 2.15, []), // in the timetable but no service in the window
    stop("BADPOS", 41.16, 2.16, [["BUS_G", 3, "bus"]], { hops: 3, plausibleHops: 0 }), // no believable hop
    stop("ABROAD", 43.6, 1.44, [["BUS_X", 3, "bus"]]),
    stop("ZERO", 0, 0, [["BUS_X", 3, "bus"]]),
  ];
  const inv = buildInventory(BOUNDS, stops, CAPS);
  const m = (code: string) => inv.municipalities.find((x) => x.code === code)!;

  it("classifies timetable, live, disruptions and fares per municipality from its counted stops", () => {
    expect(m("080001")).toMatchObject({ stops: 2, routes: 3, timetable: true, live: "live-trip-updates", disruptions: "partial", fares: "supported", operators: ["BUS", "RAIL"] });
    expect(m("080002")).toMatchObject({ stops: 1, timetable: true, live: "scheduled-only", disruptions: "unavailable", fares: "unknown", singleStop: true });
    expect(m("080003")).toMatchObject({ live: "live-stop-level-with-user-key", liveOperators: ["METRO"] });
  });

  it("a municipality is not live when only scheduled data (or a non-live route type) exists there", () => {
    const onlyReplacement = buildInventory(BOUNDS, [stop("RB", 41.03, 2.03, [["RAIL_BUSREPL", 3, "rail"]])], CAPS);
    expect(onlyReplacement.municipalities.find((x) => x.code === "080001")).toMatchObject({ timetable: true, live: "scheduled-only", liveOperators: [] });
    expect(m("080002").live).toBe("scheduled-only");
  });

  it("a municipality is not covered without usable timetable data (no service, implausible position)", () => {
    expect(m("170001")).toMatchObject({ stops: 0, timetable: false, live: "none", disruptions: "unavailable", fares: "unknown" });
    // Geography review (M2): a stop inside it with no service in the window (e.g. a summer-only route) is
    // counted, so "no usable data" is not read as "no stop at all".
    expect(m("170001").stopsWithoutService).toBe(1);
    expect(m("080001").stopsWithoutService).toBe(0);
    expect(inv.excluded).toEqual({ "invalid-coordinates": 1, "outside-boundaries": 1, "implausible-position": 1, "no-scheduled-service": 1 });
    expect(inv.implausibleStops.map((s) => s.stopId)).toEqual(["BADPOS"]);
    expect(inv.stopsOutsideBoundaries).toEqual([{ operator: "BUS", stops: 1 }]);
  });

  it("missing territories are listed explicitly and the province/comarca sums agree with the municipalities", () => {
    expect(inv.totals).toMatchObject({ municipalities: 4, withTimetable: 3, withoutData: 1, withLive: 2, withLiveTripUpdates: 1, withFares: 1 });
    expect(inv.provinces.map((p) => [p.name, p.municipalities, p.withTimetable, p.withoutData])).toEqual([["Província U", 3, 3, 0], ["Província V", 1, 0, 1]]);
    for (const key of ["municipalities", "withTimetable", "withLive", "withDisruptions", "withFares", "withoutData"] as const) {
      expect(inv.provinces.reduce((a, p) => a + p[key], 0)).toBe(inv.totals[key]);
      expect(inv.comarques.reduce((a, c) => a + c[key], 0)).toBe(inv.totals[key]);
    }
  });

  it("colliding stop ids (namespaces) and unknown operators fail loudly", () => {
    expect(() => buildInventory(BOUNDS, [stop("X", 41.02, 2.02, [["R", 3, "bus"]]), stop("X", 41.05, 2.15, [["R", 3, "bus"]])], CAPS)).toThrow(/appears twice/);
    expect(() => buildInventory(BOUNDS, [stop("Y", 41.02, 2.02, [["R", 3, "nobody"]])], CAPS)).toThrow(/no capability/);
  });
});

describe("inventory regenerated from an ingested store (synthetic demo feed)", () => {
  // Demo stops sit around 38.71–38.73 N, 9.14–9.16 W. Two invented municipalities cover them, a third is empty.
  const demoBounds = parseBoundaries({
    type: "FeatureCollection",
    features: [
      muni("900001", "Demo Centre", ["91", "Demo comarca"], ["90", "Demo province"], [-9.148, 38.705, -9.135, 38.718]),
      muni("900002", "Demo Coast", ["91", "Demo comarca"], ["90", "Demo province"], [-9.17, 38.718, -9.135, 38.74]),
      muni("900003", "Demo Hills", ["92", "Empty comarca"], ["90", "Demo province"], [-9.25, 38.75, -9.2, 38.8]),
    ],
  });
  const region: RegionConfig = {
    ...demoRegion,
    realtimeCoverageBaseline: {
      measuredAt: "2027-01-01T00:00:00Z",
      regionId: demoRegion.id,
      storeVersion: null,
      method: "synthetic",
      operators: [{ operatorId: "demo-metro", status: "measured", measuredAt: "2027-01-01T00:00:00Z", liveShareByRouteType: { "1": { withUpdate: 9, running: 10, rate: 0.9 } } } as never],
    },
  };
  let facts: ReturnType<typeof readStoreFacts>;
  let factsFor: (windowStart: string) => ReturnType<typeof readStoreFacts>;
  let store: ReturnType<typeof openCurrentStore>;
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), "transit-mcp-geo-"));
    process.env.TRANSIT_MCP_DEMO_GTFS_PATH = DEMO_FEED_DIR;
    try {
      await ingestRegion({ region, dataDir: dir, offline: true });
    } finally {
      delete process.env.TRANSIT_MCP_DEMO_GTFS_PATH;
    }
    store = openCurrentStore(region.id, dir);
    factsFor = (windowStart) => readStoreFacts({ db: store.database, activeServices: (d) => store.activeServices(d), region, windowStart, windowDays: 7 }, {});
    facts = factsFor("20270315");
  });

  it("an agency without a configured operator is published by its agency id, never by the feed's agency name", () => {
    // Some agency names in real feeds are private individuals (sole-trader licence holders), and the inventory is published.
    // Drop demo-bus, and stop demo-metro from claiming other agencies by its empty id prefix: BB is then unconfigured.
    const noBus = { ...region, operators: region.operators.filter((o) => o.id !== "demo-bus").map((o) => ({ ...o, staticIdPrefixes: ["NONE_"] })) };
    const f = readStoreFacts({ db: store.database, activeServices: (d) => store.activeServices(d), region: noBus, windowStart: "20270315", windowDays: 7 }, {});
    const unconfigured = f.capabilities.filter((c) => c.operatorId === null);
    expect(unconfigured.map((c) => [c.key, c.name])).toEqual([["agency:BB", "BB"]]);
    expect(JSON.stringify(f)).not.toContain("Beach Buses (synthetic)");
  });

  it("an outcome-only trip-level verification counts as live trip updates on every route type, and says verified", () => {
    const base = region.realtimeCoverageBaseline!;
    const verified = { ...region, realtimeCoverageBaseline: { ...base, operators: [{ ...base.operators[0]!, status: "verified-trip-level", liveShareByRouteType: undefined }] } } as RegionConfig;
    const f = readStoreFacts({ db: store.database, activeServices: (d) => store.activeServices(d), region: verified, windowStart: "20270315", windowDays: 7 }, {});
    const metro = f.capabilities.find((c) => c.operatorId === "demo-metro")!;
    expect(metro).toMatchObject({ live: "live-trip-updates", liveRouteTypes: "all" });
    expect(metro.note).toMatch(/^Live trip updates \(verified 2027-01-01\)\./);
  });

  it("reads every boarding point with its routes, operators (by agency) and fare zone", () => {
    const byId = Object.fromEntries(facts.stops.map((s) => [s.stopId, s]));
    expect(Object.keys(byId).sort()).toEqual(["BCH", "CEN1", "MON", "PAR", "RIV"]); // the station CEN is not a boarding point
    expect(byId.PAR!.routes.map((r) => `${r.routeId}:${r.operator}`).sort()).toEqual(["B2:op:demo-bus", "M1:op:demo-metro"]);
    expect(facts.stops.every((s) => s.hops > 0 && s.plausibleHops === s.hops && s.fareZone)).toBe(true);
    expect(facts.capabilities.find((c) => c.operatorId === "demo-metro")).toMatchObject({ live: "live-trip-updates", liveRouteTypes: [1] });
    expect(facts.capabilities.find((c) => c.operatorId === "demo-bus")).toMatchObject({ live: "scheduled-only", alerts: "unavailable" });
  });

  it("builds the municipality inventory from that store, with the empty territory listed", () => {
    const inv = buildInventory(demoBounds, facts.stops, facts.capabilities);
    const byName = Object.fromEntries(inv.municipalities.map((x) => [x.name, x]));
    expect(byName["Demo Centre"]).toMatchObject({ stops: 2, timetable: true, live: "live-trip-updates", fares: "supported" });
    expect(byName["Demo Coast"]).toMatchObject({ stops: 3, timetable: true, live: "live-trip-updates", operators: ["Beach Buses", "Demo Metro"] });
    expect(byName["Demo Hills"]).toMatchObject({ stops: 0, timetable: false, live: "none" });
    expect(inv.comarques.find((c) => c.name === "Empty comarca")).toMatchObject({ municipalities: 1, withoutData: 1 });
  });

  it("a service window with no running service counts nothing as covered", () => {
    const off = factsFor("20260101"); // the demo calendar runs only in 2027
    const inv = buildInventory(demoBounds, off.stops, off.capabilities);
    expect(inv.totals.withTimetable).toBe(0);
    expect(inv.excluded["no-scheduled-service"]).toBe(5);
  });
});
