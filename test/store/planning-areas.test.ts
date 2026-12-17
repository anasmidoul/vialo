/**
 * Planning areas (PlannerConfig.areas) on a SYNTHETIC region: two areas far apart (A, B), a national train between
 * them through a station elsewhere (X), and local buses in each. Covers ingest tagging, layered connection fetches,
 * and the planner's choice: a local search reads only its area; a long one reads origin area, national layer and
 * destination area, each over its own window.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OperatorConfig, RegionConfig, StaticFeedConfig } from "../../src/config/types.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import { windowMemo } from "../../src/journey/connections.js";
import type { TransitLeg } from "../../src/journey/types.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";

const THU = "20261217";
const TZ = "Europe/Madrid";
const hm = (s: string) => Number(s.slice(0, 2)) * 3600 + Number(s.slice(3, 5)) * 60;

// A* near lon 0.5, B* near lon 10.5, X1/X2 elsewhere (lon 5); A1–A2 and B1–B2 are ~2 km apart.
const STOPS: Array<[string, number, number]> = [
  ["A1", 41.0, 0.5], ["A2", 41.0, 0.52], ["A3", 41.0, 0.54],
  ["B1", 41.0, 10.5], ["B2", 41.0, 10.52],
  ["X1", 41.0, 5.0], ["X2", 41.0, 5.02],
];
type Trip = { id: string; route: string; stops: Array<[string, string]> };
function feed(dir: string, name: string, routes: string[], trips: Trip[]): string {
  const out = join(dir, name);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "agency.txt"), `agency_id,agency_name,agency_url,agency_timezone\n${name},${name},https://example.org,${TZ}\n`);
  writeFileSync(join(out, "stops.txt"), "stop_id,stop_name,stop_lat,stop_lon\n" + STOPS.map(([id, lat, lon]) => `${id},Stop ${id},${lat},${lon}`).join("\n") + "\n");
  writeFileSync(join(out, "calendar.txt"), "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" + trips.map((t) => `S_${t.id},1,1,1,1,1,1,1,20261201,20261231`).join("\n") + "\n");
  writeFileSync(join(out, "routes.txt"), "route_id,agency_id,route_short_name,route_type\n" + routes.map((r) => `${r},${name},${r},3`).join("\n") + "\n");
  writeFileSync(join(out, "trips.txt"), "route_id,service_id,trip_id\n" + trips.map((t) => `${t.route},S_${t.id},${t.id}`).join("\n") + "\n");
  const st = trips.flatMap((t) => t.stops.map(([s, time], i) => `${t.id},${time}:00,${time}:00,${s},${i + 1}`));
  writeFileSync(join(out, "stop_times.txt"), "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" + st.join("\n") + "\n");
  return out;
}

const feedCfg = (id: string, idPrefix: string, national: boolean): StaticFeedConfig => ({
  id, description: "synthetic", sources: [], idPrefix, stopIdPrefix: "S_", trimFields: true, includeRouteIdPattern: null,
  excludeAgencyIds: [], hasFares: false, filterRationale: null, ...(national ? { nationalLayer: true } : {}),
});
const operator = (id: string, prefix: string): OperatorConfig => ({
  id, name: id, staticIdPrefixes: [prefix], realtimeFeedIds: [], resolution: null, purchaseChannel: null, noRealtimeReason: null,
});
const REGION: RegionConfig = {
  id: `areas-${Math.random().toString(36).slice(2, 8)}`,
  name: "areas",
  timezone: TZ,
  bbox: [0, 40, 11, 42],
  staticFeeds: [feedCfg("loc", "L_", false), feedCfg("nat", "N_", true)],
  realtimeFeeds: [],
  operators: [operator("locop", "L_"), operator("natop", "N_")],
  fares: null,
  planner: {
    walkSpeedMps: 1.3, walkDetourFactor: 1.25, footpathRadiusM: 300, footpathMaxNeighbours: 10,
    minTransferSeconds: 120, accessRadiusM: 600, maxTransfers: 3, searchWindowSeconds: 2 * 3600, arrivalHorizonSeconds: 8 * 3600,
    areas: { list: [{ id: "a", bbox: [0, 40, 1, 42] }, { id: "b", bbox: [10, 40, 11, 42] }], localMaxKm: 50 },
  },
};
// Local: LA1 A1→A2 (A), LA3 A2→A3 later (A), LB B2→B1 at 11:10, after the departure window (B), LX X1→X2 (elsewhere).
// National: N A2 08:30 → X1 → B2 11:00.
const LOC: Trip[] = [
  { id: "LA1", route: "a", stops: [["A1", "08:00"], ["A2", "08:10"]] },
  { id: "LA3", route: "a", stops: [["A2", "09:00"], ["A3", "09:10"]] },
  { id: "LB", route: "b", stops: [["B2", "11:10"], ["B1", "11:20"]] },
  { id: "LX", route: "x", stops: [["X1", "08:20"], ["X2", "08:30"]] },
];
const NAT: Trip[] = [{ id: "N", route: "n", stops: [["A2", "08:30"], ["X1", "09:30"], ["B2", "11:00"]] }];

let store: SqliteStore;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "tmcp-areas-"));
  await ingestRegion({ region: REGION, dataDir: dir, offline: true, feedOverrides: { loc: feed(dir, "loc", ["a", "b", "x"], LOC), nat: feed(dir, "nat", ["n"], NAT) } });
  store = openCurrentStore(REGION.id, dir);
});

const tripsOf = (b: { length: number; trip: Int32Array }) => [...new Set(Array.from(b.trip.subarray(0, b.length), (t) => store.tripIdOf(t)))].sort();
const legs = (r: { itineraries: Array<{ legs: Array<{ mode: string }> }> }) =>
  r.itineraries[0]?.legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.tripId);

describe("planning areas (synthetic)", () => {
  it("a fetch without layers reads every service; with layers only the matching ones, each over its own window", () => {
    expect(tripsOf(store.connectionsInWindow(THU, hm("08:00"), hm("12:00")))).toEqual(["L_LA1", "L_LA3", "L_LB", "L_LX", "N_N"]);
    // Area a (bit 0): its buses and the national train, which calls at A2. Not B's bus, not the one elsewhere.
    expect(tripsOf(store.connectionsInWindow(THU, hm("08:00"), hm("12:00"), { layers: [{ areaMask: 1, from: hm("08:00"), to: hm("12:00") }] }))).toEqual(["L_LA1", "L_LA3", "N_N"]);
    // Elsewhere is bit 2 (list length).
    expect(tripsOf(store.connectionsInWindow(THU, hm("08:00"), hm("12:00"), { layers: [{ areaMask: 4, from: hm("08:00"), to: hm("12:00") }] }))).toEqual(["L_LX", "N_N"]);
    expect(tripsOf(store.connectionsInWindow(THU, hm("08:00"), hm("12:00"), { layers: [{ national: true, from: hm("08:00"), to: hm("12:00") }] }))).toEqual(["N_N"]);
    // Area a only until 08:30: LA3 (09:00) is outside its window.
    expect(tripsOf(store.connectionsInWindow(THU, hm("08:00"), hm("12:00"), { layers: [{ areaMask: 1, from: hm("08:00"), to: hm("08:30") }] }))).toEqual(["L_LA1", "N_N"]);
  });

  it("a local search reads only its area over the departure window, with the same answer", async () => {
    const req = { from: { kind: "stop" as const, stopId: "S_A1" }, to: { kind: "stop" as const, stopId: "S_A3" }, date: THU, departSeconds: hm("08:00") };
    const scoped = await new CsaPlanner(store, REGION).plan(req);
    const all = await new CsaPlanner(store, { ...REGION, planner: { ...REGION.planner, areas: undefined } }).plan(req);
    expect(legs(scoped)).toEqual(["L_LA1", "L_LA3"]);
    expect(legs(all)).toEqual(legs(scoped));
    expect(scoped.stats.connectionsFetched).toBeLessThan(all.stats.connectionsFetched);
  });

  it("a long search rides local, national and local: the destination area is read past the departure window", async () => {
    const res = await new CsaPlanner(store, REGION).plan({ from: { kind: "stop", stopId: "S_A1" }, to: { kind: "stop", stopId: "S_B1" }, date: THU, departSeconds: hm("08:00") });
    expect(legs(res)).toEqual(["L_LA1", "N_N", "L_LB"]);
  });

  it("the window memo passes a layered fetch through instead of slicing a held window", () => {
    const memo = windowMemo(store);
    memo.prefetch(THU, hm("08:00"), hm("12:00"));
    const b = memo.fetch(THU, hm("08:00"), hm("12:00"), { layers: [{ national: true, from: hm("08:00"), to: hm("12:00") }] });
    expect(tripsOf(b)).toEqual(["N_N"]);
    expect(memo.fetches()).toBe(1);
  });
});

// Same network, one area (a) and "elsewhere" split into zones: zx around X (bit 1) and zb around B (bit 2); rest = bit 3.
const ZONED: RegionConfig = {
  ...REGION,
  id: `zones-${Math.random().toString(36).slice(2, 8)}`,
  planner: {
    ...REGION.planner,
    areas: { list: [{ id: "a", bbox: [0, 40, 1, 42] }], zones: [{ id: "zx", bbox: [4.5, 40, 5.5, 42] }, { id: "zb", bbox: [10, 40, 11, 42] }], localMaxKm: 50 },
  },
};

describe("planning zones (synthetic)", () => {
  let zoned: SqliteStore;
  beforeAll(async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-zones-"));
    await ingestRegion({ region: ZONED, dataDir: dir, offline: true, feedOverrides: { loc: feed(dir, "loc", ["a", "b", "x"], LOC), nat: feed(dir, "nat", ["n"], NAT) } });
    zoned = openCurrentStore(ZONED.id, dir);
  });
  const trips = (b: { length: number; trip: Int32Array }) => [...new Set(Array.from(b.trip.subarray(0, b.length), (t) => zoned.tripIdOf(t)))].sort();
  const plan = async (from: string, to: string) => {
    const layers: unknown[] = [];
    const res = await new CsaPlanner(zoned, ZONED, (date, f, t, opts) => {
      layers.push(...(opts?.layers ?? []).map((l) => l.areaMask ?? "national"));
      return zoned.connectionsInWindow(date, f, t, opts);
    }).plan({ from: { kind: "stop", stopId: from }, to: { kind: "stop", stopId: to }, date: THU, departSeconds: hm("08:00") });
    return { legs: legs(res), layers };
  };

  it("tags a service with the zones it calls in, outside the areas only", () => {
    const zone = (mask: number) => trips(zoned.connectionsInWindow(THU, hm("08:00"), hm("12:00"), { layers: [{ areaMask: mask, from: hm("08:00"), to: hm("12:00") }] }));
    expect(zone(1)).toEqual(["L_LA1", "L_LA3", "N_N"]);
    expect(zone(2)).toEqual(["L_LX", "N_N"]);
    expect(zone(4)).toEqual(["L_LB", "N_N"]);
    expect(zone(8)).toEqual([]);
  });

  it("a long search reads only the zone of its outside end, with the same answer", async () => {
    expect(await plan("S_A1", "S_B1")).toEqual({ legs: ["L_LA1", "N_N", "L_LB"], layers: [1, "national", 4] });
    expect((await plan("S_A1", "S_X2")).layers).toEqual([1, "national", 2]);
  });

  it("an origin zone is read over the whole horizon, an origin area only until 2 h after the window", async () => {
    const ends = async (from: string, to: string) => {
      let layers: Array<{ to: number }> = [];
      await new CsaPlanner(zoned, ZONED, (date, f, t, opts) => {
        layers = opts?.layers ?? [];
        return zoned.connectionsInWindow(date, f, t, opts);
      }).plan({ from: { kind: "stop", stopId: from }, to: { kind: "stop", stopId: to }, date: THU, departSeconds: hm("08:00") });
      return layers.map((l) => l.to);
    };
    expect(await ends("S_X1", "S_B1")).toEqual([hm("16:00"), hm("16:00"), hm("16:00")]);
    expect(await ends("S_A1", "S_B1")).toEqual([hm("12:00"), hm("16:00"), hm("16:00")]);
  });

  it("a local search outside the areas still reads every zone", async () => {
    expect(await plan("S_X1", "S_X2")).toEqual({ legs: ["L_LX"], layers: [2 | 4 | 8] });
  });
});
