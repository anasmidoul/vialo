/**
 * One physical train in both Renfe timetables (D2): Catalan regionals that run as Rodalies lines, Cantabrian
 * metre-gauge trains that run as Cercanías lines… Ingest pairs them ("twins"); boards, the planner, live data and
 * train_status then show each train once, on the recorded 2026-12-16 fixture (Renfe data, CC BY 4.0).
 */
import { describe, expect, it } from "vitest";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { TransitLeg } from "../../src/journey/types.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { stopBoard } from "../../src/stops/board.js";
import { buildSpainRailStore, snapshotFetch, SPAIN_RAIL_DATE, SPAIN_RAIL_FETCHED_AT, spainRailTrains } from "../helpers/spain-rail-fixture.js";

const R11 = "ROD_5149X15816R11"; // Rodalies R11 15816 Sants → Portbou
const MD = "LD_1581612026-12-15"; // the same train in the AV/LD/MD timetable (Regional 15816)
const SANTS = "ROD_71801";

describe("train twins", () => {
  it("ingest pairs trips of the two timetables sharing stop events, the Cercanías trip preferred, numbers may differ", async () => {
    const { store } = await buildSpainRailStore();
    expect(store.trainTwins(MD)).toMatchObject([{ tripId: R11, preferred: true }]);
    expect(store.trainTwins(R11)).toContainEqual(expect.objectContaining({ tripId: MD, preferred: false }));
    // Regional Exprés 15038 runs as Rodalies R15 30518 between Flix and Sant Vicenç de Calders.
    expect(store.trainTwins("LD_1503812026-12-15")).toMatchObject([{ tripId: "ROD_5149X30518R15", preferred: true }]);
    // Only across feeds: never two trips of one timetable.
    const rows = store.database
      .prepare("SELECT count(*) AS n FROM trip_twins w JOIN trips a ON a.trip_idx = w.trip_idx JOIN trips b ON b.trip_idx = w.twin_idx WHERE a.feed_id = b.feed_id")
      .get() as { n: number };
    expect(rows.n).toBe(0);
  });

  it("a board shows the train once, as the Cercanías line, naming the other timetable's trip", async () => {
    const { store } = await buildSpainRailStore();
    const dep = store.tripStopTimes(R11).find((s) => s.stopId === SANTS)!.departureSeconds;
    const rows = store.departuresAtStops([SANTS], SPAIN_RAIL_DATE, dep, dep, 50).filter((r) => r.tripId === R11 || r.tripId === MD);
    expect(rows.map((r) => r.tripId)).toEqual([R11]);
    expect(rows[0]!.alsoRunsAs).toEqual([{ tripId: MD, routeId: store.getTrip(MD)!.routeId, headsign: store.getTrip(MD)!.headsign, stopSequence: expect.any(Number) }]);
  });

  it("a row is never hidden behind a twin that terminates there while it goes on", async () => {
    const { store } = await buildSpainRailStore();
    // R15 30518 ends at Sant Vicenç de Calders at 19:19; Regional Exprés 15038 waits there and goes on to Barcelona at 19:25.
    const end = store.tripStopTimes("ROD_5149X30518R15").at(-1)!;
    const rows = store.departuresAtStops([end.stopId], SPAIN_RAIL_DATE, end.arrivalSeconds, end.arrivalSeconds + 600, 50);
    expect(rows.some((r) => r.tripId === "LD_1503812026-12-15" && !r.isLastStop)).toBe(true);
  });

  it("the planner rides the preferred trip where both offer the same ride, and keeps the through trip", async () => {
    const { store } = await buildSpainRailStore();
    const plan = (to: string) =>
      new CsaPlanner(store, spainRail).plan({ from: { kind: "stop", stopId: SANTS }, to: { kind: "stop", stopId: to }, date: SPAIN_RAIL_DATE, departSeconds: 61_800 });
    const trips = (await plan("ROD_79315")).itineraries.map((it) => it.legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.tripId));
    expect(trips[0]).toEqual([R11]);
    expect(trips.flat()).not.toContain(MD);
  });

  it("live data: a twin without its own takes the other's at shared stops; a stale 'on time at stop 2' never overrides a newer delay", async () => {
    const { store } = await buildSpainRailStore();
    const rt = new RealtimeService(spainRail, store, { fetch: snapshotFetch().fetch, env: {}, now: () => SPAIN_RAIL_FETCHED_AT });
    const ov = await rt.buildOverlay();
    // Regional 15876: the LD feed has +21 min at stop 10; the Rodalies feed repeats "0 at stop 2" an hour later.
    expect(ov.get("LD_1587612026-12-15", SPAIN_RAIL_DATE)!.delays).toEqual([{ stopSequence: 10, arrivalDelay: 1260, departureDelay: null }]);
    // Regional 15015: the Rodalies feed's +15 min is the newer observation; it replaces the LD feed's on the shared stops.
    const md = ov.get("LD_1501512026-12-15", SPAIN_RAIL_DATE) as { delays: Array<{ arrivalDelay: number | null }>; derivedFromTripId?: string };
    expect(md.derivedFromTripId).toBe("ROD_5149X15015R15");
    expect(md.delays.map((d) => d.arrivalDelay)).toContain(900);
    // Both directions: the preferred Rodalies trip of 15876 takes the LD feed's newer +21 min too.
    const r11 = ov.get("ROD_5149X15876R11", SPAIN_RAIL_DATE) as { delays: Array<{ stopSequence: number; arrivalDelay: number | null }>; derivedFromTripId?: string };
    expect(r11.derivedFromTripId).toBe("LD_1587612026-12-15");
    // Before stop 10 the LD feed's trip-level delay (also +21 min) holds, as on boards and in train_status.
    expect(r11.delays.map((d) => [d.stopSequence, d.arrivalDelay])).toEqual([[1, 1260], [10, 1260]]);
  });

  it("stop_board: one row per train, with the other copy's newer live data, its line and its destination", async () => {
    const { store } = await buildSpainRailStore();
    const realtime = new RealtimeService(spainRail, store, { fetch: snapshotFetch().fetch, env: {}, now: () => SPAIN_RAIL_FETCHED_AT });
    const board = (line?: string) =>
      stopBoard({ store, realtime, region: spainRail }, { stopId: "ROD_79301", now: SPAIN_RAIL_FETCHED_AT / 1000, windowMinutes: 60, language: "en", line });
    // Celrà, R11 15876: only the LD feed has its +21 min (the Rodalies feed repeats "on time at stop 2").
    const b = await board();
    const rows = b.departures.filter((d) => d.tripId === "ROD_5149X15876R11" || d.tripId === "LD_1587612026-12-15");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tripId: "ROD_5149X15876R11", delaySeconds: 1260, status: "live-propagated", propagatedFrom: { stopId: "ROD_79303", stopSequence: 10 }, alsoRunsAs: [{ tripId: "LD_1587612026-12-15", routeShortName: "Regional" }] });
    expect(b.summary).toContain("R11 → Barcelona-Sants (also runs as Regional → Barcelona-Sants) · 10 min (18:51) · LIVE ESTIMATE");
    // Asked by the other copy's line, the train is still found.
    expect((await board("Regional")).departures.map((d) => d.tripId)).toContain("ROD_5149X15876R11");
  });

  it("stop_board: segment variants of one numbered train (one trip per variant) are one row", async () => {
    const { store } = await buildSpainRailStore();
    const realtime = new RealtimeService(spainRail, store, { fetch: snapshotFetch().fetch, env: {}, now: () => SPAIN_RAIL_FETCHED_AT });
    // LD 00192 runs as trips 0019212026-12-16 and 0019222026-12-16, both calling at Madrid-Atocha at 16:38.
    const b = await stopBoard({ store, realtime, region: spainRail }, { stopId: "ROD_18000", now: Date.parse("2026-12-16T15:30:00Z") / 1000, windowMinutes: 30, language: "en" });
    expect(b.departures.filter((d) => d.tripId.startsWith("LD_00192"))).toHaveLength(1);
  });

  it("train_status: every physical train listed once; the kept view names the other number and its live state", async () => {
    const { svc } = await spainRailTrains();
    const snap = await svc.snapshot();
    const keys = new Set(snap.trains.map((t) => t.key));
    const twins = snap.trains.flatMap((t) => (t.alsoRunsAs ?? []).map((a) => `${a.operatorId}|${a.trainNumber}|${t.serviceDate}`));
    expect(twins.length).toBe(17);
    expect(twins.filter((k) => keys.has(k))).toEqual([]);
    const r11 = snap.trains.find((t) => t.key === "renfe-rodalies|15816|20261216")!;
    expect(r11.alsoRunsAs).toEqual([
      { operatorId: "renfe-ld", trainNumber: "15816", product: "Regional", line: null, from: "Barcelona-Sants", to: "Portbou", cancelled: false, delaySeconds: 1620 },
    ]);
    // Regional 15876 keeps the Rodalies view (same stops, preferred) with the LD feed's newer +21 min.
    const r = snap.trains.find((t) => t.key === "renfe-rodalies|15876|20261216")!;
    expect(r.delaySeconds).toBe(1260);
    expect(r.noteCodes.map((c) => c.code)).toContain("twin-live");
  });

  it("one number in both timetables is one train, not an ambiguity; feeds that disagree are both said, neither picked", async () => {
    const { svc } = await spainRailTrains();
    const res = await svc.status({ trainNumber: "71874", language: "es" });
    expect(res.status).toBe("ok");
    expect(res.trains).toHaveLength(1);
    expect(res.trains[0]).toMatchObject({ state: "not-started", delaySeconds: null, delayLabel: "NO LIVE DATA", delayConflict: { reason: "cancel-conflict", ownFeedCancelled: true } });
    expect(res.summary).not.toMatch(/CANCELADO/);
    expect(res.summary).toMatch(/cancelación incierta: cancelado según sus datos, en circulación según los otros.*también circula como Cercanías C5 71874 \(Bilbao la Concordia → Karrantza, sin cancelación en esos datos\)/);
  });
});
