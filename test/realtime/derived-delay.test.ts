/**
 * Delays derived from the timetable (feeds that publish absolute times only, like FGC and AMB), on a
 * SYNTHETIC trip: the recorded FGC/AMB cases are maintainer-only (docs/data-licensing.md), so this
 * keeps the rule covered publicly (test review, finding 2).
 */
import { describe, expect, it } from "vitest";
import type { RawStopTimeUpdate, RawTripUpdate } from "../../src/realtime/gtfs-rt-decode.js";
import { MAX_PLAUSIBLE_DERIVED_DELAY_S, normalizeTripUpdates } from "../../src/realtime/normalize.js";
import { EntityResolver } from "../../src/realtime/resolver.js";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import type { StaticStore, StopTimeRow, TripRow } from "../../src/store/types.js";
import { buildFakeStore } from "./fake-store.js";

const TZ = "Europe/Madrid";
const DAY = "20261212";
const at = (h: number, m: number, s = 0) => h * 3600 + m * 60 + s;

/** One invented trip X_T1 (service active every day) with three stops; X_S2's time was interpolated at ingest. */
function store(): StaticStore {
  const trip: TripRow = { tripId: "X_T1", routeId: "X_R", serviceId: "X_DAILY", headsign: null, directionId: null, feedId: "x" };
  const row = (stopId: string, seq: number, t: number, interpolated = false): StopTimeRow => ({ tripId: "X_T1", stopId, stopSequence: seq, arrivalSeconds: t, departureSeconds: t, interpolated });
  const rows = [row("X_S1", 1, at(13, 23, 30)), row("X_S2", 2, at(13, 30), true), row("X_S3", 3, at(13, 40))];
  return {
    ...buildFakeStore(),
    getTrip: (id: string) => (id === "X_T1" ? trip : undefined),
    tripStopTimes: (id: string) => (id === "X_T1" ? rows : []),
    isServiceActive: (sid: string) => sid === "X_DAILY",
    getStop: (id: string) =>
      rows.some((r) => r.stopId === id) ? { stopId: id, stopCode: null, name: id, lat: 41.4, lon: 2.1, locationType: 0, parentStation: null, feedId: "x" } : undefined,
  };
}

const cfg = (delaySemantics: "absolute-times" | "delay-field") => ({ tripIdPrefix: "X_", stopIdPrefix: "X_", stopMatchByCode: false, delaySemantics, strategy: "synthetic" });
const stu = (stopId: string, seq: number, time: number | null, delay: number | null = null): RawStopTimeUpdate => ({
  stopSequence: seq,
  stopId,
  arrival: { time, delay },
  departure: null,
  scheduleRelationship: "SCHEDULED",
});
const feed = (updates: RawStopTimeUpdate[]) => {
  const tu: RawTripUpdate = { entityId: "e1", trip: { tripId: "T1", routeId: null, startDate: DAY, startTime: null, scheduleRelationship: "SCHEDULED" }, vehicleId: null, vehicleLabel: null, stopTimeUpdates: updates, timestamp: null, delay: null };
  return { gtfsRealtimeVersion: "2.0", timestamp: serviceTimeToEpoch(DAY, at(13, 20), TZ), tripUpdates: [tu], alerts: [], vehiclePositions: [], entityCount: 1 };
};
const run = (semantics: "absolute-times" | "delay-field", updates: RawStopTimeUpdate[]) =>
  normalizeTripUpdates(feed(updates), new EntityResolver(store(), cfg(semantics), TZ), serviceTimeToEpoch(DAY, at(13, 20), TZ));
const epoch = (t: number) => serviceTimeToEpoch(DAY, t, TZ);

describe("delays derived from the timetable (absolute-times feeds)", () => {
  it("delay = predicted − scheduled of the matched stop_time, labelled derived-from-schedule", () => {
    const out = run("absolute-times", [stu("S1", 1, epoch(at(13, 28, 38)))]);
    expect(out.items[0]!.tripId).toBe("X_T1");
    expect(out.items[0]!.stopTimeUpdates[0]).toMatchObject({ stopId: "X_S1", arrivalDelay: 308, delaySource: "derived-from-schedule" });
  });

  it("a scheduled time interpolated at ingest yields no delay (it would be partly invented)", () => {
    const out = run("absolute-times", [stu("S2", 2, epoch(at(13, 35)))]);
    expect(out.items[0]!.stopTimeUpdates[0]).toMatchObject({ stopId: "X_S2", arrivalDelay: null, delaySource: null });
    expect(out.stats.unresolvedReasons["scheduled-time-interpolated"]).toBe(1);
  });

  it("a derived 'delay' beyond the plausible maximum is refused, not reported", () => {
    const out = run("absolute-times", [stu("S3", 3, epoch(at(13, 40)) + MAX_PLAUSIBLE_DERIVED_DELAY_S + 60)]);
    expect(out.items[0]!.stopTimeUpdates[0]).toMatchObject({ stopId: "X_S3", arrivalDelay: null, delaySource: null });
    expect(out.stats.unresolvedReasons["implausible-derived-delay"]).toBe(1);
  });

  it("a delay-field feed uses the published delay as is, not a derived one", () => {
    const out = run("delay-field", [stu("S1", 1, epoch(at(13, 28, 38)), 60)]);
    expect(out.items[0]!.stopTimeUpdates[0]).toMatchObject({ arrivalDelay: 60, delaySource: "feed" });
  });

  // AMB's feed calls the first stop 1 where the timetable says 0: its first two updates are both number 1.
  it("an update under another stop's number is the stop its id names, with the timetable's number", () => {
    const [first, second] = run("absolute-times", [stu("S3", 1, epoch(at(13, 41))), stu("S1", 1, epoch(at(13, 24, 30)))]).items[0]!.stopTimeUpdates;
    expect(first).toMatchObject({ stopId: "X_S3", stopSequence: 3, arrivalDelay: 60 });
    expect(second).toMatchObject({ stopId: "X_S1", stopSequence: 1, arrivalDelay: 60 });
  });

  it("an arrival before the first stop's departure time is the previous run coming in, not an early departure", () => {
    const early = run("absolute-times", [stu("S1", 1, epoch(at(13, 12)))]).items[0]!.stopTimeUpdates[0]!;
    expect(early).toMatchObject({ arrivalDelay: null, departureDelay: null, delaySource: null });
    // A published departure is used, early or not; so is a late arrival (first test above) and an early one further on.
    const dep = run("absolute-times", [{ ...stu("S1", 1, null), arrival: null, departure: { time: epoch(at(13, 22, 30)), delay: null } }]).items[0]!.stopTimeUpdates[0]!;
    expect(dep).toMatchObject({ departureDelay: -60, delaySource: "derived-from-schedule" });
    expect(run("absolute-times", [stu("S3", 3, epoch(at(13, 39)))]).items[0]!.stopTimeUpdates[0]).toMatchObject({ arrivalDelay: -60 });
  });
});
