/**
 * GTFS pickup_type / drop_off_type on a SYNTHETIC feed, through the real ingest, store, planner, board and train view.
 * Shaped like ALSA's NAP feed and ATM: the first stop marked drop_off_type 1, the last pickup_type 1 (no answer may
 * change), mid-route set-down-only and pick-up-only stops, on-request stops (2 phone, 3 tell the driver) and a timing
 * point the vehicle passes without serving (both 1).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OperatorConfig, RegionConfig } from "../../src/config/types.js";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { compareItineraries } from "../../src/journey/compare.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { TransitLeg } from "../../src/journey/types.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { linesAtStop, stopBoard } from "../../src/stops/index.js";
import { ingestRegion, pdOf } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import { makeView } from "../../src/trains/build.js";

const THU = "20261217";
const TZ = "Europe/Madrid";
const hm = (s: string) => Number(s.slice(0, 2)) * 3600 + Number(s.slice(3, 5)) * 60;
const at = (s: string) => serviceTimeToEpoch(THU, hm(s), TZ);

// [stop, time, pickup_type, drop_off_type] ("" = column left empty)
type Call = [string, string, string, string];
const TRIPS: Array<{ id: string; route: string; number: string; calls: Call[] }> = [
  // Producer markings at the ends (first: no drop-off, last: no pickup); S2 set-down only, S3 pick-up only.
  { id: "A1", route: "R1", number: "1001", calls: [["S1", "08:00", "0", "1"], ["S2", "08:10", "1", "0"], ["S3", "08:20", "0", "1"], ["S4", "08:30", "1", "0"]] },
  { id: "B1", route: "R1", number: "1002", calls: [["S1", "08:30", "", ""], ["S2", "08:40", "", ""], ["S3", "08:50", "", ""], ["S4", "09:00", "", ""]] },
  // On request: phone at S5, tell the driver at S6, phone to get off at S1.
  { id: "C1", route: "R2", number: "2001", calls: [["S5", "10:00", "2", "1"], ["S6", "10:10", "3", "3"], ["S1", "10:20", "1", "2"]] },
  // S2 is a timing point of R3: neither pickup nor drop-off.
  { id: "D1", route: "R3", number: "3001", calls: [["S1", "11:00", "0", "1"], ["S2", "11:10", "1", "1"], ["S3", "11:20", "1", "0"]] },
];

function writeFeed(dir: string): string {
  const out = join(dir, "feed");
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "agency.txt"), `agency_id,agency_name,agency_url,agency_timezone\nAG,Synthetic coaches,https://example.org,${TZ}\n`);
  writeFileSync(join(out, "stops.txt"), "stop_id,stop_name,stop_lat,stop_lon\n" + [1, 2, 3, 4, 5, 6].map((i) => `S${i},Stop ${i},41.0,${(i * 0.05).toFixed(2)}`).join("\n") + "\n");
  writeFileSync(join(out, "calendar.txt"), "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20261201,20261231\n");
  writeFileSync(join(out, "routes.txt"), "route_id,agency_id,route_short_name,route_type\nR1,AG,R1,3\nR2,AG,R2,3\nR3,AG,R3,3\n");
  writeFileSync(join(out, "trips.txt"), "route_id,service_id,trip_id,trip_short_name\n" + TRIPS.map((t) => `${t.route},DAILY,${t.id},${t.number}`).join("\n") + "\n");
  const st = TRIPS.flatMap((t) => t.calls.map(([s, time, p, d], i) => `${t.id},${time}:00,${time}:00,${s},${i + 1},${p},${d}`));
  writeFileSync(join(out, "stop_times.txt"), "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type\n" + st.join("\n") + "\n");
  return out;
}

const OP: OperatorConfig = { id: "coach", name: "Synthetic coaches", staticIdPrefixes: [""], agencyIds: ["AG"], realtimeFeedIds: [], resolution: null, purchaseChannel: null, noRealtimeReason: "No live data." };
const REGION: RegionConfig = {
  id: `pd-${Math.random().toString(36).slice(2, 8)}`,
  name: "pickup-dropoff",
  timezone: TZ,
  bbox: [0, 40.5, 0.5, 41.5],
  staticFeeds: [
    { id: "coach", description: "synthetic", sources: [], idPrefix: "", trimFields: true, includeRouteIdPattern: null, excludeAgencyIds: [], hasFares: false, filterRationale: null, tripShortNameIsNumber: true },
  ],
  realtimeFeeds: [],
  operators: [OP],
  fares: null,
  planner: { walkSpeedMps: 1.3, walkDetourFactor: 1.25, footpathRadiusM: 300, footpathMaxNeighbours: 10, minTransferSeconds: 120, accessRadiusM: 600, maxTransfers: 3, searchWindowSeconds: 7200 },
  trains: {
    operators: [{ operatorId: "coach", delayFromTripLevel: true, vehicleLabelIsTrainNumber: false, positionSourceLabel: "", products: [], defaultCategory: "regional" }],
    positionStaleAfterSeconds: 300,
    finishedGraceSeconds: 1800,
    disclaimer: "",
  },
};

let store: SqliteStore;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "tmcp-pd-"));
  await ingestRegion({ region: REGION, dataDir: dir, offline: true, feedOverrides: { coach: writeFeed(dir) } });
  store = openCurrentStore(REGION.id, dir);
}, 60_000);

const plan = (from: string, to: string, depart: string) =>
  new CsaPlanner(store, REGION).plan({ from: { kind: "stop", stopId: from }, to: { kind: "stop", stopId: to }, date: THU, departSeconds: hm(depart) });
const rides = async (from: string, to: string, depart: string) =>
  (await plan(from, to, depart)).itineraries.map((it) => it.legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.tripId).join("+"));

describe("store", () => {
  it("packs pickup_type + 4 × drop_off_type; empty or out-of-range values are regular", () => {
    expect([pdOf(1, 0), pdOf(0, 1), pdOf(3, 2), pdOf(null, null), pdOf(7, -1)]).toEqual([1, 4, 11, 0, 0]);
  });

  it("keeps the published values per stop time, only where they are not regular", () => {
    expect(store.tripStopTimes("A1").map((r) => [r.stopId, r.pickupType, r.dropOffType])).toEqual([
      ["S1", undefined, 1],
      ["S2", 1, undefined],
      ["S3", undefined, 1],
      ["S4", 1, undefined],
    ]);
    expect(store.tripStopTimes("B1").every((r) => r.pickupType === undefined && r.dropOffType === undefined)).toBe(true);
  });

  it("connections carry 'no boarding at the departure stop' and 'no alighting at the arrival stop'", () => {
    const rows = store.database.prepare("SELECT dep_seq, pd FROM connections c JOIN trips t USING (trip_idx) WHERE t.trip_id = ? ORDER BY dep_seq").raw().all("A1");
    expect(rows).toEqual([[1, 0], [2, 1 + 2], [3, 0]]); // S1→S2 free, S2→S3 no pickup at S2 + no drop-off at S3, S3→S4 free
  });

  it("a timing point (neither pickup nor drop-off) is not a stop of the route; set-down-only stops still are", () => {
    expect(store.routesServingStops(["S2"]).map((r) => r.routeId).sort()).toEqual(["R1"]);
    expect(store.routesServingStops(["S3"]).map((r) => r.routeId).sort()).toEqual(["R1", "R3"]);
  });
});

describe("departures (stop_board, lines_at_stop)", () => {
  const deps = () => ({ store, region: REGION, realtime: new RealtimeService(REGION, store, { fetch: (() => Promise.reject(new TypeError("offline"))) as typeof fetch, env: {}, now: () => at("07:50") * 1000 }) });

  it("a set-down-only stop is never offered as a departure; a pick-up-only one is", () => {
    const ids = (stop: string, from: string, to: string) => store.departuresAtStops([stop], THU, hm(from), hm(to), 10).map((d) => d.tripId);
    expect(ids("S2", "08:00", "09:00")).toEqual(["B1"]);
    expect(ids("S3", "08:00", "09:00")).toEqual(["A1", "B1"]);
    // The first stop's drop_off_type 1 changes nothing; the last stop is still returned as an arrival.
    expect(ids("S1", "08:00", "09:00")).toEqual(["A1", "B1"]);
    expect(store.departuresAtStops(["S4"], THU, hm("08:30"), hm("08:30"), 10).map((d) => [d.tripId, d.isLastStop])).toEqual([["A1", true]]);
    expect(ids("S2", "11:00", "11:30")).toEqual([]);
  });

  it("stop_board lists only boardable departures and says how to board on request", async () => {
    const b = await stopBoard(deps(), { stopId: "S2", now: at("08:00"), windowMinutes: 60 });
    expect(b.departures.map((d) => d.tripId)).toEqual(["B1"]);
    const r = await stopBoard(deps(), { stopId: "S6", now: at("10:00"), windowMinutes: 60 });
    expect(r.departures.map((d) => [d.tripId, d.boardingOnRequest])).toEqual([["C1", "tell-driver"]]);
    expect(r.summary).toContain("on request only (signal the driver)");
    const s = await stopBoard(deps(), { stopId: "S6", now: at("10:00"), windowMinutes: 60, language: "es" });
    expect(s.summary).toContain("Parada solo a petición (haga una señal al conductor)");
  });

  it("lines_at_stop: a line that only sets down here is listed, without a destination from here", () => {
    const res = linesAtStop(deps(), { stopId: "S2", now: at("07:50") });
    expect(res.lines.map((l) => l.routeId)).toEqual(["R1"]);
  });
});

describe("planner", () => {
  it("never boards where the trip does not pick up: the later trip is chosen", async () => {
    expect(await rides("S2", "S4", "07:55")).toEqual(["B1"]);
  });

  it("never ends a ride where the trip does not set down: the later trip is chosen", async () => {
    expect(await rides("S1", "S3", "07:55")).toEqual(["B1"]);
  });

  it("rides through restricted stops, and the end-of-trip markings change nothing", async () => {
    expect((await rides("S1", "S4", "07:55"))[0]).toBe("A1");
    expect((await rides("S1", "S2", "07:55"))[0]).toBe("A1"); // set-down only at S2
    expect((await rides("S3", "S4", "08:00"))[0]).toBe("A1"); // pick-up only at S3
  });

  it("finds nothing when the only trip cannot be used there", async () => {
    const p = await plan("S2", "S3", "10:55");
    expect(p.itineraries).toEqual([]);
    expect(p.notes.map((n) => n.code)).toContain("no-connection");
  });

  it("on-request stops are used and the leg says how (never silently)", async () => {
    const p = await plan("S5", "S1", "09:55");
    const leg = p.itineraries[0]!.legs.find((l): l is TransitLeg => l.mode === "transit")!;
    expect([leg.tripId, leg.onRequest]).toEqual(["C1", { boarding: "phone-agency", alighting: "phone-agency" }]);
    const fromS6 = (await plan("S6", "S1", "10:05")).itineraries[0]!.legs.find((l): l is TransitLeg => l.mode === "transit")!;
    expect(fromS6.onRequest).toEqual({ boarding: "tell-driver", alighting: "phone-agency" });
    const cmp = compareItineraries(p.itineraries, null, null);
    expect(cmp.explanation).toContain("1 leg stopping only on request");
    expect(cmp.explanation).toContain("Stops on request only: to board R2 phone the operator in advance; to get off R2 phone the operator in advance.");
    const regular = (await plan("S1", "S4", "07:55")).itineraries[0]!.legs.find((l): l is TransitLeg => l.mode === "transit")!;
    expect(regular.onRequest).toBeUndefined();
  });
});

describe("train_status stops", () => {
  it("marks boarding / alighting restrictions where they apply, never the trivial end-of-trip ones", () => {
    const v = makeView(REGION, store, at("08:05"), { cfg: REGION.trains!.operators[0]!, op: OP, tu: null, vp: null }, "1001", THU, null, { includeStops: true })!;
    expect(v.stops!.map((s) => [s.stopId, s.boarding, s.alighting])).toEqual([
      ["S1", undefined, undefined],
      ["S2", "none", undefined],
      ["S3", undefined, "none"],
      ["S4", undefined, undefined],
    ]);
  });
});
