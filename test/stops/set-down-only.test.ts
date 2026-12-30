/**
 * Stops where a trip only sets down (GTFS pickup_type 1) or only picks up (drop_off_type 1).
 *
 * SYNTHETIC: the demo feed with both columns added. Metro CEN1 → RIV → PAR on 2027-03-15 (Monday):
 *   M1-0800 other values everywhere (phone, ask the driver): normal calls
 *   M1-0815 nobody boards at RIV; M1-0830 nobody alights at RIV
 *   M1-0845 nobody boards anywhere: an error in the feed, so the trip stays normal
 *   B2-0855 sets down at BCH and ends at BCH2, the same place, where nobody can alight
 *   GEN_0815 is another publisher's copy of M1-0815 at its own record of the RIV pole, without the limit
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, expect, it } from "vitest";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import { linesAtStop, nearby, stopBoard, type NearbyResult } from "../../src/stops/index.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import { DEMO_FEED_DIR, demoRegion } from "../helpers/demo-region.js";
import { makeDeps } from "./helpers.js";

const DATE = "20270315";
const hm = (s: string) => +s.slice(0, 2) * 3600 + +s.slice(3) * 60;
const NOW = serviceTimeToEpoch(DATE, hm("08:01"), demoRegion.timezone);
/** pickup_type,drop_off_type by "trip,stop_sequence"; every other row is "0,". */
const RULES: Record<string, string> = {
  "M1-0800,1": "2,3", "M1-0800,2": "3,2", "M1-0800,3": "2,2",
  "M1-0815,2": "1,0",
  "M1-0830,2": "0,1",
  "B2-0855,4": "1,1",
  "M1-0845,1": "1,", "M1-0845,2": "1,", "M1-0845,3": "1,",
};

let store: SqliteStore;
let ingest: IngestResult;
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "set-down-only-"));
  const feed = join(dir, "feed");
  cpSync(DEMO_FEED_DIR, feed, { recursive: true });
  const [head, ...rows] = readFileSync(join(feed, "stop_times.txt"), "utf8").trim().split("\n") as [string, ...string[]];
  const add = (file: string, ...lines: string[]) => writeFileSync(join(feed, file), readFileSync(join(feed, file), "utf8").trim() + "\n" + lines.join("\n") + "\n");
  add("stops.txt", "BCH2,106,Beach Road (arrivals),38.73010,-9.16000,0,", "GEN_RIV,102,Rio Square,38.71503,-9.14500,0,", "GEN_END,107,Far Away,38.75000,-9.18000,0,");
  add("routes.txt", "GEN_M1,DT,m1,Central - Park Gate,1,0055AA");
  add("trips.txt", "GEN_M1,WD,GEN_0815,Far Away,0");
  rows.splice(rows.findIndex((l) => l.startsWith("B2-0915")), 0, "B2-0855,09:05:00,09:05:00,BCH2,4");
  rows.push("GEN_0815,08:19:30,08:19:30,GEN_RIV,1", "GEN_0815,08:40:00,08:40:00,GEN_END,2");
  const withRules = rows.map((l) => {
    const f = l.split(",");
    return `${l},${RULES[`${f[0]},${f[4]}`] ?? "0,"}`;
  });
  writeFileSync(join(feed, "stop_times.txt"), [`${head},pickup_type,drop_off_type`, ...withRules].join("\n") + "\n");
  ingest = await ingestRegion({ region: demoRegion, dataDir: dir, offline: true, feedOverrides: { demo: feed } });
  store = openCurrentStore(demoRegion.id, dir);
});

/** The live feed says M1-0815 leaves RIV five minutes late. */
const T = GtfsRealtimeBindings.transit_realtime;
const fetch = (async () =>
  new Response(
    T.FeedMessage.encode(
      T.FeedMessage.fromObject({
        header: { gtfsRealtimeVersion: "2.0", timestamp: NOW - 10 },
        entity: [{ id: "e", tripUpdate: { trip: { tripId: "M1-0815", startDate: DATE }, stopTimeUpdate: [{ stopSequence: 2, stopId: "RIV", departure: { delay: 300 } }] } }],
      }),
    ).finish(),
    { status: 200 },
  )) as typeof globalThis.fetch;
const deps = () => makeDeps(store, { now: NOW, region: demoRegion, fetch });

it("ingest keeps only value 1, and ignores the rules of a trip nobody could ride", () => {
  const limits = store.database
    .prepare("SELECT t.trip_id || ',' || st.stop_seq AS k, st.limits FROM stop_times st JOIN trips t USING (trip_idx) WHERE st.limits <> 0 ORDER BY k")
    .all();
  expect(limits).toEqual([{ k: "B2-0855,4", limits: 3 }, { k: "M1-0815,2", limits: 1 }, { k: "M1-0830,2", limits: 2 }]);
  expect(ingest.meta.feeds[0]!.counts.tripsNobodyCouldRide).toBe(1);
  expect(ingest.meta.feeds[0]!.warnings.filter((w) => w.includes("tripsNobodyCouldRide"))).toHaveLength(1);
});

it("the board and nearby leave out a call where nobody can board, also when the live feed names it", async () => {
  const at = async (stopId: string, towards?: string) =>
    (await stopBoard(deps(), { stopId, now: NOW, ...(towards ? { towards } : {}) })).departures;
  expect((await at("RIV")).map((d) => d.tripId)).toEqual(["M1-0800", "M1-0830", "M1-0845"]);
  const first = await at("CEN1");
  expect(first.map((d) => d.tripId)).toEqual(["M1-0815", "M1-0830", "M1-0845", "M1-0900"]);
  // Asked for buses to RIV, one that lets nobody off there is no answer.
  expect((await at("CEN1", "RIV")).map((d) => d.tripId)).toEqual(["M1-0815", "M1-0845", "M1-0900"]);
  const n = (await nearby(deps(), { lat: 38.715, lon: -9.145, radiusM: 100, consent: true, now: NOW })) as NearbyResult;
  expect(n.stops.find((s) => s.stopId === "RIV")!.nextDepartures.map((d) => d.tripId)).toEqual(["M1-0800", "M1-0830", "M1-0845"]);
  expect(linesAtStop(deps(), { stopId: "RIV", now: NOW })).toMatchObject({ lines: [{ shortName: "m1" }, { shortName: "M1" }] });
});

it("journeys do not board or alight there, and ride through", async () => {
  const trips = async (from: string, to: string, time: string) => {
    const plan = await new CsaPlanner(store, demoRegion).plan({ from: { kind: "stop", stopId: from }, to: { kind: "stop", stopId: to }, date: DATE, departSeconds: hm(time), maxAlternatives: 1 });
    return plan.itineraries[0]!.legs.flatMap((l) => (l.mode === "transit" ? [l.tripId] : []));
  };
  expect(await trips("RIV", "PAR", "08:16")).toEqual(["M1-0830"]);
  expect(await trips("CEN1", "RIV", "08:25")).toEqual(["M1-0845"]);
  expect(await trips("CEN1", "BCH", "08:10")).toEqual(["M1-0815", "B2-0835"]);
});

it("another publisher's copy of a bus that only sets down is not listed", async () => {
  for (const stopId of ["RIV", "GEN_RIV"]) {
    const ids = (await stopBoard(deps(), { stopId, now: NOW })).departures.map((d) => d.tripId);
    expect(ids).toEqual(["M1-0800", "M1-0830", "M1-0845"]);
  }
});

it("`towards` a stop where nobody can alight finds the bus that sets down beside it", async () => {
  const [d, ...rest] = (await stopBoard(deps(), { stopId: "MON", towards: "BCH2", now: NOW })).departures;
  expect(d).toMatchObject({ tripId: "B2-0855", via: { stopId: "BCH", name: "Beach Road" } });
  expect(rest).toEqual([]);
});
