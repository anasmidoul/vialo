/**
 * Train twins on a SYNTHETIC pair of timetables (generic; StaticFeedConfig.trainIdentity): a "commuter" feed (rank 1,
 * preferred) and a "long-distance" feed (rank 2) publish some trains twice. Covers what the recorded Renfe fixture
 * cannot: a twin ending at a stop where the other departs the same minute, day-dependent twins, and the live-data
 * edge cases (stale data, newer data, missing updates, conflicting cancellations, a delay seen before the shared part).
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { OperatorConfig, RegionConfig, StaticFeedConfig } from "../../src/config/types.js";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import type { RealtimeOverlay, TripRealtimeState } from "../../src/core/overlay.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { TransitLeg } from "../../src/journey/types.js";
import { withTrainTwins } from "../../src/realtime/overlay.js";
import type { RtSnapshot, RtTripUpdate } from "../../src/realtime/types.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import { buildTrains, makeView, collectLive, dropTwinViews, type OperatorLive } from "../../src/trains/build.js";

const THU = "20261217";
const MON = "20261221";
const TZ = "Europe/Madrid";
const hm = (s: string) => Number(s.slice(0, 2)) * 3600 + Number(s.slice(3, 5)) * 60;

const STOPS = "stop_id,stop_name,stop_lat,stop_lon\n" + [1, 2, 3, 4, 5].map((i) => `S${i},Station ${i},41.0,${(i * 0.05).toFixed(2)}`).join("\n") + "\n";
const CAL = "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20261201,20261231\nMONDAY,1,0,0,0,0,0,0,20261201,20261231\nSUNDAY,0,0,0,0,0,0,1,20261201,20261231\n";

type Trip = { id: string; route: string; service: string; number: string; stops: Array<[string, string, string?]>; noPickupAt?: string[] };
function feed(dir: string, name: string, agency: string, routes: string[], trips: Trip[]): string {
  const out = join(dir, name);
  mkdirSync(out, { recursive: true });
  writeFileSync(join(out, "agency.txt"), `agency_id,agency_name,agency_url,agency_timezone\n${agency},${agency},https://example.org,${TZ}\n`);
  writeFileSync(join(out, "stops.txt"), STOPS);
  writeFileSync(join(out, "calendar.txt"), CAL);
  writeFileSync(join(out, "routes.txt"), "route_id,agency_id,route_short_name,route_type\n" + routes.map((r) => `${r},${agency},${r},2`).join("\n") + "\n");
  writeFileSync(join(out, "trips.txt"), "route_id,service_id,trip_id,trip_short_name\n" + trips.map((t) => `${t.route},${t.service},${t.id},${t.number}`).join("\n") + "\n");
  const st = trips.flatMap((t) => t.stops.map(([s, arr, dep], i) => `${t.id},${arr}:00,${dep ?? arr}:00,${s},${i + 1},${t.noPickupAt?.includes(s) ? 1 : 0}`));
  writeFileSync(join(out, "stop_times.txt"), "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type\n" + st.join("\n") + "\n");
  return out;
}

const feedCfg = (id: string, idPrefix: string, rank: number): StaticFeedConfig => ({
  id,
  description: "synthetic",
  sources: [],
  idPrefix,
  stopIdPrefix: "R_",
  trimFields: true,
  includeRouteIdPattern: null,
  excludeAgencyIds: [],
  hasFares: false,
  filterRationale: null,
  tripShortNameIsNumber: true,
  trainIdentity: { group: "rail", rank },
});

const operator = (id: string, prefix: string): OperatorConfig => ({
  id,
  name: id,
  staticIdPrefixes: [prefix],
  realtimeFeedIds: [],
  resolution: null,
  purchaseChannel: null,
  noRealtimeReason: null,
});

const REGION: RegionConfig = {
  id: `twins-${Math.random().toString(36).slice(2, 8)}`,
  name: "twins",
  timezone: TZ,
  bbox: [0, 40.5, 0.5, 41.5],
  staticFeeds: [feedCfg("ld", "L_", 2), feedCfg("cer", "C_", 1)],
  realtimeFeeds: [],
  operators: [operator("ldop", "L_"), operator("cerop", "C_")],
  fares: null,
  planner: {
    walkSpeedMps: 1.3, walkDetourFactor: 1.25, footpathRadiusM: 300, footpathMaxNeighbours: 10,
    minTransferSeconds: 120, accessRadiusM: 600, maxTransfers: 3, searchWindowSeconds: 7200,
  },
  trains: {
    operators: ["ldop", "cerop"].map((operatorId) => ({
      operatorId,
      delayFromTripLevel: true,
      vehicleLabelIsTrainNumber: false,
      positionSourceLabel: "Reported position",
      products: [],
      defaultCategory: operatorId === "cerop" ? ("commuter" as const) : ("regional" as const),
    })),
    positionStaleAfterSeconds: 300,
    finishedGraceSeconds: 1800,
    disclaimer: "",
  },
};

// C1 ends at S3 at 08:20; its twin L1 departs S3 at 08:20 too (no dwell) and goes on to S5.
// C3 runs on Mondays only; its twin L3 runs daily.
// L5 is sold as two commuter trains in a row (C5 to S3, then C5B on): two preferred twins, C5 sharing more stops.
// L9 runs express past S2, which C9 serves: still one train.
// Not twins though they share two stop events: C6/L6 take different paths between them; C7/L7 disagree by 20 min at
// a station both serve later on (a through-ticketed stretch); C8/L8 never run on the same day; C10 starts at S2
// at 17:30, an hour after L10 called there (only a final stop is excused). L11 runs as C11 then C11B, which goes on.
const CER: Trip[] = [
  { id: "C1", route: "K1", service: "DAILY", number: "10001", stops: [["S1", "08:00"], ["S2", "08:10"], ["S3", "08:20"]] },
  { id: "C3", route: "K1", service: "MONDAY", number: "10003", stops: [["S1", "09:00"], ["S2", "09:10"], ["S3", "09:20"]] },
  { id: "C5", route: "K1", service: "DAILY", number: "10005", stops: [["S1", "10:00"], ["S2", "10:10"], ["S3", "10:20"]] },
  { id: "C5B", route: "K1", service: "DAILY", number: "10055", stops: [["S3", "10:20"], ["S4", "10:40"]] },
  { id: "C6", route: "K1", service: "DAILY", number: "10006", stops: [["S1", "12:00"], ["S2", "12:10"], ["S4", "12:30"]] },
  { id: "C7", route: "K1", service: "DAILY", number: "10007", stops: [["S1", "13:00"], ["S2", "13:10"], ["S3", "13:20"], ["S4", "13:30"], ["S5", "13:45"]] },
  { id: "C8", route: "K1", service: "MONDAY", number: "10008", stops: [["S1", "14:00"], ["S2", "14:10"]] },
  { id: "C9", route: "K1", service: "DAILY", number: "10009", stops: [["S1", "15:00"], ["S2", "15:10"], ["S3", "15:20"]] },
  { id: "C10", route: "K1", service: "DAILY", number: "10010", stops: [["S2", "17:30"], ["S3", "17:40"], ["S4", "17:50"]] },
  { id: "C11", route: "K1", service: "DAILY", number: "10011", stops: [["S1", "18:00"], ["S2", "18:10"]] },
  { id: "C11B", route: "K1", service: "DAILY", number: "10111", stops: [["S2", "18:10"], ["S3", "18:20"], ["S4", "18:40"], ["S5", "19:00"]] },
  { id: "C12", route: "K1", service: "DAILY", number: "10012", stops: [["S1", "20:00"], ["S2", "20:10"], ["S3", "20:20"]] },
  { id: "C13", route: "K1", service: "DAILY", number: "10013", stops: [["S1", "21:00"], ["S2", "21:10"], ["S3", "21:20"]], noPickupAt: ["S2"] },
];
const LD: Trip[] = [
  { id: "L1", route: "REG", service: "DAILY", number: "20001", stops: [["S1", "08:00"], ["S2", "08:10"], ["S3", "08:20"], ["S4", "08:40"], ["S5", "09:00"]] },
  { id: "L3", route: "REG", service: "DAILY", number: "20003", stops: [["S1", "09:00"], ["S2", "09:10"], ["S3", "09:20"], ["S4", "09:40"]] },
  { id: "L5", route: "REG", service: "DAILY", number: "20005", stops: [["S1", "10:00"], ["S2", "10:10"], ["S3", "10:20"], ["S4", "10:40"], ["S5", "11:00"]] },
  { id: "L6", route: "REG", service: "DAILY", number: "20006", stops: [["S1", "12:00"], ["S3", "12:15"], ["S4", "12:30"]] },
  { id: "L7", route: "REG", service: "DAILY", number: "20007", stops: [["S1", "13:00"], ["S2", "13:10"], ["S3", "13:20"], ["S4", "13:50"], ["S5", "14:10"]] },
  { id: "L8", route: "REG", service: "SUNDAY", number: "20008", stops: [["S1", "14:00"], ["S2", "14:10"]] },
  { id: "L9", route: "REG", service: "DAILY", number: "20009", stops: [["S1", "15:00"], ["S3", "15:20"], ["S4", "15:40"]] },
  { id: "L10", route: "REG", service: "DAILY", number: "20010", stops: [["S1", "16:00"], ["S2", "16:20"], ["S3", "17:40"], ["S4", "17:50"]] },
  { id: "L11", route: "REG", service: "DAILY", number: "20011", stops: [["S1", "18:00"], ["S2", "18:10"], ["S3", "18:20"]] },
  // Set down only at S2 (pickup_type 1): L12 behind a boardable preferred twin, C13 (preferred) in front of a boardable one.
  { id: "L12", route: "REG", service: "DAILY", number: "20012", stops: [["S1", "20:00"], ["S2", "20:10"], ["S3", "20:20"]], noPickupAt: ["S2"] },
  { id: "L13", route: "REG", service: "DAILY", number: "20013", stops: [["S1", "21:00"], ["S2", "21:10"], ["S3", "21:20"]] },
];

let store: SqliteStore;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "tmcp-twins-"));
  await ingestRegion({
    region: REGION,
    dataDir: dir,
    offline: true,
    feedOverrides: { ld: feed(dir, "ld", "LDA", ["REG"], LD), cer: feed(dir, "cer", "CERA", ["K1"], CER) },
  });
  store = openCurrentStore(REGION.id, dir);
});

describe("twins: timetable answers (synthetic)", () => {
  it("pairs trips of different feeds sharing stop events, the lower rank preferred", () => {
    expect(store.trainTwins("L_L1")).toEqual([{ tripId: "C_C1", preferred: true, shared: 3 }]);
    expect(store.trainTwins("C_C1")).toEqual([{ tripId: "L_L1", preferred: false, shared: 3 }]);
    expect(store.trainTwins("L_L3")).toMatchObject([{ tripId: "C_C3", preferred: true }]);
    expect(store.trainTwins("L_L9")).toMatchObject([{ tripId: "C_C9", preferred: true, shared: 2 }]);
  });

  it("several preferred twins come in a fixed order: most stop events in common first", () => {
    expect(store.trainTwins("L_L5")).toEqual([
      { tripId: "C_C5", preferred: true, shared: 3 },
      { tripId: "C_C5B", preferred: true, shared: 2 },
    ]);
  });

  it("false positives: shared stop events alone do not make twins", () => {
    expect(store.trainTwins("L_L6")).toEqual([]); // different paths between the shared events
    expect(store.trainTwins("L_L7")).toEqual([]); // 20 min apart at S4, which both serve after the shared part
    expect(store.trainTwins("L_L8")).toEqual([]); // no day in common
    expect(store.trainTwins("L_L10")).toEqual([]); // C10's origin S2 is 70 min after L10 called there
    expect(store.departuresAtStops(["R_S1"], THU, hm("12:00"), hm("13:00"), 10).map((r) => r.tripId).sort()).toEqual(["C_C6", "C_C7", "L_L6", "L_L7"]);
  });

  it("a board shows one row where both depart, as the preferred trip naming the other", () => {
    const rows = store.departuresAtStops(["R_S1"], THU, hm("08:00"), hm("08:00"), 10);
    expect(rows.map((r) => r.tripId)).toEqual(["C_C1"]);
    expect(rows[0]!.alsoRunsAs?.map((a) => a.tripId)).toEqual(["L_L1"]);
  });

  it("a departure is never hidden behind a twin that ends at that stop the same minute", () => {
    const rows = store.departuresAtStops(["R_S3"], THU, hm("08:20"), hm("08:20"), 10);
    expect(rows.map((r) => [r.tripId, r.isLastStop]).sort()).toEqual([["C_C1", true], ["L_L1", false]]);
    expect(rows.find((r) => r.tripId === "L_L1")!.alsoRunsAs).toBeUndefined();
  });

  it("a set-down-only twin is named on its boardable twin's row, and never hides a boardable twin", () => {
    const at12 = store.departuresAtStops(["R_S2"], THU, hm("20:10"), hm("20:10"), 10);
    expect(at12.map((r) => [r.tripId, r.alsoRunsAs?.map((a) => a.tripId)])).toEqual([["C_C12", ["L_L12"]]]);
    const at13 = store.departuresAtStops(["R_S2"], THU, hm("21:10"), hm("21:10"), 10);
    expect(at13.map((r) => [r.tripId, r.alsoRunsAs])).toEqual([["L_L13", undefined]]);
  });

  it("twins are per day: when the preferred twin does not run, the other is shown alone", () => {
    const thu = store.departuresAtStops(["R_S1"], THU, hm("09:00"), hm("09:00"), 10);
    expect(thu.map((r) => [r.tripId, r.alsoRunsAs])).toEqual([["L_L3", undefined]]);
    const mon = store.departuresAtStops(["R_S1"], MON, hm("09:00"), hm("09:00"), 10);
    expect(mon.map((r) => r.tripId)).toEqual(["C_C3"]);
  });

  it("the limit applies after merging: one physical train never takes two slots", () => {
    const rows = store.departuresAtStops(["R_S1", "R_S2"], MON, hm("08:00"), hm("09:10"), 3);
    expect(rows.map((r) => r.tripId)).toEqual(["C_C1", "C_C1", "C_C3"]);
  });

  it("the planner takes the preferred trip for the shared ride and the through trip beyond it, without a change", async () => {
    const plan = (to: string) => new CsaPlanner(store, REGION).plan({ from: { kind: "stop", stopId: "R_S1" }, to: { kind: "stop", stopId: to }, date: THU, departSeconds: hm("07:55") });
    const rides = async (to: string) => (await plan(to)).itineraries[0]!.legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.tripId);
    expect(await rides("R_S2")).toEqual(["C_C1"]);
    expect(await rides("R_S5")).toEqual(["L_L1"]);
  });
});

/** A base overlay holding the given states. */
function overlayOf(states: TripRealtimeState[]): RealtimeOverlay {
  return { get: (t, d) => states.find((s) => s.tripId === t && s.serviceDate === d), operators: () => [] };
}
const state = (tripId: string, delays: Array<[number, number]>, extra: Partial<TripRealtimeState> = {}): TripRealtimeState => ({
  tripId,
  serviceDate: THU,
  canceled: false,
  delays: delays.map(([stopSequence, d]) => ({ stopSequence, arrivalDelay: d, departureDelay: null })),
  skippedStopSequences: [],
  operatorId: tripId.startsWith("C_") ? "cerop" : "ldop",
  feedId: "f",
  feedTimestamp: null,
  ...extra,
});

describe("twins: live data across twins (synthetic)", () => {
  it("missing updates: a trip without its own takes its twin's at the shared stops; with neither, nothing is invented", () => {
    const ov = withTrainTwins(overlayOf([state("C_C1", [[2, 300]])]), store, REGION);
    expect(ov.get("L_L1", THU)!.delays).toEqual([{ stopSequence: 2, arrivalDelay: 300, departureDelay: null }]);
    expect(withTrainTwins(overlayOf([]), store, REGION).get("L_L1", THU)).toBeUndefined();
  });

  it("stale data: a twin's update seen earlier on the run never overrides the trip's own newer one", () => {
    // The commuter feed still says "on time at stop 2"; the long-distance feed saw +10 min at stop 4.
    const ov = withTrainTwins(overlayOf([state("C_C1", [[2, 0]]), state("L_L1", [[4, 600]])]), store, REGION);
    expect(ov.get("L_L1", THU)!.delays).toEqual([{ stopSequence: 4, arrivalDelay: 600, departureDelay: null }]);
    // The newer one was seen after the preferred trip's part of the run: it keeps its own.
    expect(ov.get("C_C1", THU)!.delays).toEqual([{ stopSequence: 2, arrivalDelay: 0, departureDelay: null }]);
  });

  it("a newer twin with no data on the shared stops gives way to one that has some", () => {
    // C11B saw +5 min at S4 (after L11's run); C11 saw +10 min at S1. L11 takes C11's.
    const ov = withTrainTwins(overlayOf([state("C_C11B", [[3, 300]]), state("C_C11", [[1, 600]])]), store, REGION);
    const s = ov.get("L_L11", THU) as TripRealtimeState & { derivedFromTripId?: string };
    expect(s.derivedFromTripId).toBe("C_C11");
    expect(s.delays).toEqual([{ stopSequence: 1, arrivalDelay: 600, departureDelay: null }]);
  });

  it("the newer copy governs the whole shared stretch: the older copy's entries there are not mixed in", () => {
    const ov = withTrainTwins(overlayOf([state("L_L1", [[1, 120]]), state("C_C1", [[2, 300]])]), store, REGION);
    expect(ov.get("L_L1", THU)!.delays.map((d) => [d.stopSequence, d.arrivalDelay])).toEqual([[2, 300]]);
  });

  it("both directions: the preferred trip takes the other copy's newer observation on the shared stops", () => {
    const ov = withTrainTwins(overlayOf([state("C_C1", [[2, 0]]), state("L_L1", [[3, 600]])]), store, REGION);
    const s = ov.get("C_C1", THU) as TripRealtimeState & { derivedFromTripId?: string };
    expect(s.delays).toEqual([{ stopSequence: 3, arrivalDelay: 600, departureDelay: null }]);
    expect(s.derivedFromTripId).toBe("L_L1");
  });

  it("several twins: the one observed furthest along the run wins, whatever the order", () => {
    // L5 has no update; C5 saw +1 min at S2 (10:10), C5B +5 min at S3 (10:20, its stop 1).
    const ov = withTrainTwins(overlayOf([state("C_C5", [[2, 60]]), state("C_C5B", [[1, 300]])]), store, REGION);
    const s = ov.get("L_L5", THU) as TripRealtimeState & { derivedFromTripId?: string };
    expect(s.derivedFromTripId).toBe("C_C5B");
    expect(s.delays).toEqual([{ stopSequence: 3, arrivalDelay: 300, departureDelay: null }]);
  });

  it("different progress: whichever was observed further along the run wins on the shared stops; a tie goes to the preferred twin", () => {
    const newer = withTrainTwins(overlayOf([state("C_C1", [[3, 420]]), state("L_L1", [[1, 60]])]), store, REGION);
    const s = newer.get("L_L1", THU) as TripRealtimeState & { derivedFromTripId?: string };
    expect(s.delays).toEqual([{ stopSequence: 3, arrivalDelay: 420, departureDelay: null }]);
    expect(s.derivedFromTripId).toBe("C_C1");
    // The trip's own update at stop 5 (beyond the shared part) is the newer observation: kept whole.
    const own = withTrainTwins(overlayOf([state("C_C1", [[3, 420]]), state("L_L1", [[2, 60], [5, 900]])]), store, REGION);
    expect(own.get("L_L1", THU)!.delays.map((d) => [d.stopSequence, d.arrivalDelay])).toEqual([[2, 60], [5, 900]]);
    const tie = withTrainTwins(overlayOf([state("C_C1", [[2, 300]]), state("L_L1", [[2, 60]])]), store, REGION);
    expect(tie.get("L_L1", THU)!.delays).toEqual([{ stopSequence: 2, arrivalDelay: 300, departureDelay: null }]);
  });

  it("a delay the twin saw before the shared part still applies on it", () => {
    // L3 runs S1–S4; on Monday its preferred twin C3 covers S1–S3. A delay L3 saw at stop 1 reaches C3's stops.
    const mon = (s: TripRealtimeState) => ({ ...s, serviceDate: MON });
    const ov = withTrainTwins(overlayOf([mon(state("L_L3", [[1, 240]]))]), store, REGION);
    expect(ov.get("C_C3", MON)!.delays).toEqual([{ stopSequence: 1, arrivalDelay: 240, departureDelay: null }]);
  });

  it("conflicting cancellations: a cancelled twin skips only the shared stops; a trip's own cancellation stands", () => {
    const ov = withTrainTwins(overlayOf([state("C_C1", [], { canceled: true })]), store, REGION);
    const ld = ov.get("L_L1", THU)!;
    expect(ld.canceled).toBe(false);
    expect(ld.skippedStopSequences).toEqual([1, 2, 3]);
    const own = withTrainTwins(overlayOf([state("L_L1", [], { canceled: true }), state("C_C1", [[2, 60]])]), store, REGION);
    expect(own.get("L_L1", THU)!.canceled).toBe(true);
    expect(own.get("L_L1", THU)!.delays).toEqual([]);
  });

  it("conflicting cancellations: a trip's own live data outweighs a twin's cancellation, in both directions", () => {
    const pref = withTrainTwins(overlayOf([state("C_C1", [[2, 60]]), state("L_L1", [], { canceled: true })]), store, REGION).get("C_C1", THU)!;
    expect(pref.skippedStopSequences).toEqual([]);
    expect(pref.delays).toEqual([{ stopSequence: 2, arrivalDelay: 60, departureDelay: null }]);
    const alias = withTrainTwins(overlayOf([state("L_L1", [[1, 0]]), state("C_C1", [], { canceled: true })]), store, REGION).get("L_L1", THU)!;
    expect(alias.skippedStopSequences).toEqual([]);
    expect(alias.canceled).toBe(false);
  });
});

/** A live trip-updates snapshot of one operator. */
function live(opId: string, items: Array<{ tripId: string; delay?: number | null; seq?: number; canceled?: boolean }>): OperatorLive {
  const snap: RtSnapshot<RtTripUpdate> = {
    feedId: `${opId}-tu`,
    operatorId: opId,
    coverage: "live",
    note: { coverage: "live", reason: null, detail: "" },
    provenance: null,
    items: items.map((i) => ({
      entityId: i.tripId,
      rtTripId: i.tripId,
      tripId: i.tripId,
      routeId: null,
      startDate: THU,
      startDateSource: "feed",
      scheduleRelationship: i.canceled ? "CANCELED" : "SCHEDULED",
      tripDelay: i.delay ?? null,
      stopTimeUpdates:
        i.seq === undefined
          ? []
          : [{ rtStopId: null, stopId: null, stopSequence: i.seq, arrivalTime: null, departureTime: null, arrivalDelay: i.delay ?? null, departureDelay: null, delaySource: "feed", scheduleRelationship: "SCHEDULED" }],
      vehicleLabel: null,
      platformHint: null,
      timestamp: null,
    })) as RtTripUpdate[],
    resolution: null,
    sourceUrl: null,
  };
  const op = REGION.operators.find((o) => o.id === opId)!;
  return { cfg: REGION.trains!.operators.find((o) => o.operatorId === opId)!, op, tu: snap, vp: null };
}
const at = (t: string) => serviceTimeToEpoch(THU, hm(t), TZ);

describe("twins: train_status (synthetic)", () => {
  it("one view per physical train; the kept one names the other number with that feed's own state", () => {
    const { trains } = buildTrains(REGION, store, at("08:05"), [live("ldop", [{ tripId: "L_L1", delay: 120, seq: 1 }]), live("cerop", [{ tripId: "C_C1", delay: 120, seq: 1 }])]);
    expect(trains.map((t) => t.key)).toEqual(["ldop|20001|20261217"]);
    expect(trains[0]!.alsoRunsAs).toEqual([{ operatorId: "cerop", trainNumber: "10001", product: "K1", line: "K1", from: "Station 1", to: "Station 3", cancelled: false, delaySeconds: 120 }]);
  });

  it("stale data: the commuter feed's 'on time at stop 2' does not replace a newer long-distance delay", () => {
    const { trains } = buildTrains(REGION, store, at("08:15"), [live("ldop", [{ tripId: "L_L1", delay: 600, seq: 4 }]), live("cerop", [{ tripId: "C_C1", delay: 0, seq: 2 }])]);
    expect(trains[0]!.delaySeconds).toBe(600);
    expect(trains[0]!.noteCodes.map((c) => c.code)).not.toContain("twin-live");
  });

  it("different progress: the twin's newer delay counts only while the twin's part of the run is under way", () => {
    const inputs = [live("ldop", [{ tripId: "L_L1", delay: 60, seq: 1 }]), live("cerop", [{ tripId: "C_C1", delay: 300, seq: 2 }])];
    const during = buildTrains(REGION, store, at("08:12"), inputs).trains[0]!;
    expect([during.delaySeconds, during.noteCodes.some((c) => c.code === "twin-live")]).toEqual([300, true]);
    // C1 ends at S3 at 08:20 (+5 min): at 08:50 only L1's own data speaks.
    const after = buildTrains(REGION, store, at("08:50"), inputs).trains[0]!;
    expect(after.delaySeconds).toBe(60);
  });

  it("missing updates: a train with no live entry of its own takes its twin's, labelled as such", () => {
    const inputs = [live("ldop", []), live("cerop", [{ tripId: "C_C1", delay: 180, seq: 2 }])];
    const { accs } = collectLive(store, inputs, true);
    const v = makeView(REGION, store, at("08:12"), inputs[0]!, "20001", THU, null, { includeStops: false }, { accs, inputs })!;
    expect(v.delaySeconds).toBe(180);
    expect(v.delayLabel).toBe("LIVE");
    expect(v.noteCodes.map((c) => c.code)).toContain("twin-live");
  });

  it("conflicting cancellations: neither is picked (no cancellation, no twin delay), the conflict is reported", () => {
    const inputs = [live("ldop", [{ tripId: "L_L1", canceled: true }]), live("cerop", [{ tripId: "C_C1", delay: 120, seq: 2 }])];
    const { trains, doubts } = buildTrains(REGION, store, at("08:12"), inputs);
    expect(trains).toHaveLength(1);
    const t = trains[0]!;
    expect([t.state, t.delaySeconds, t.delayLabel, t.position]).toEqual(["running", null, "NO LIVE DATA", null]);
    expect(t.delayConflict).toMatchObject({ reason: "cancel-conflict", feedDelaySeconds: 120, ownFeedCancelled: true });
    expect(t.noteCodes.map((c) => c.code)).toEqual(["cancel-conflict"]);
    expect(t.alsoRunsAs![0]).toMatchObject({ trainNumber: "10001", cancelled: false, delaySeconds: 120 });
    // Both copies carry the doubt, so boards and the planner read neither the cancellation nor the delay.
    expect([...doubts.keys()].sort()).toEqual([`C_C1|${THU}`, `L_L1|${THU}`]);
  });

  it("dropping twin views is stable with three views of one train", () => {
    const inputs = [live("ldop", [{ tripId: "L_L1", delay: 0, seq: 1 }]), live("cerop", [{ tripId: "C_C1", delay: 0, seq: 1 }])];
    const views = buildTrains(REGION, store, at("08:05"), inputs, { includeStops: false }).trains;
    const again = [...views];
    dropTwinViews(store, again);
    expect(again.map((v) => v.key)).toEqual(views.map((v) => v.key));
  });
});
