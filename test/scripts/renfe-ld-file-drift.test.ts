import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { describe, expect, it } from "vitest";
import { compareDay, compareSample, compareTrip, misleads, trainKey, type LdFile, type StopRow } from "../../scripts/renfe-ld-file-drift.js";

const { transit_realtime: T } = GtfsRealtimeBindings;
const h = (t: string) => Number(t.slice(0, 2)) * 3600 + Number(t.slice(3, 5)) * 60;
const row = (seq: number, stopId: string, t: string, pickup = "0", dropOff = "0"): StopRow => ({ seq, stopId, arr: h(t), dep: h(t), pickup, dropOff });

// SYNTHETIC rows shaped like 02073 Málaga → Madrid in Renfe's 2026-12-16 and 2026-12-17 files.
const OLD_02073 = [row(1, "54413", "07:00", "0", "1"), row(2, "60000", "09:44", "1", "0")];
const NEW_02073 = [row(1, "54413", "07:30", "0", "1"), row(2, "02003", "07:49"), row(3, "50500", "08:28"), row(4, "60000", "10:26", "1", "0")];

const file = (trips: Record<string, StopRow[]>): LdFile => ({
  trips: new Map(Object.keys(trips).map((id) => [id, "S"])),
  stopTimes: new Map(Object.entries(trips)),
  active: () => true,
  platformCodes: 0,
});

describe("renfe-ld-file-drift", () => {
  it("keys a dated id by train number + variant (the renfe-ld datedTripId pattern)", () => {
    expect(trainKey("0207312026-12-17")).toBe("020731");
    expect(trainKey("LD_0207312026-12-17")).toBeNull();
  });

  it("classifies a train's timetable change and the tools it misleads", () => {
    expect(compareTrip(OLD_02073, OLD_02073)).toEqual({ kind: "identical" });
    expect(compareTrip([row(1, "A", "10:00")], [row(1, "A", "10:05")])).toEqual({ kind: "times", maxShiftMin: 5, stopsShifted: 1 });
    expect(compareTrip([row(1, "A", "10:00")], [row(1, "A", "10:00", "1")])).toEqual({ kind: "rules", stops: ["A"] });
    const d = compareTrip(OLD_02073, NEW_02073);
    expect(d).toEqual({ kind: "stops", added: ["02003", "50500"], removed: [], maxShiftMin: 42 });
    expect(misleads(d)).toHaveLength(2);
    expect(misleads({ kind: "identical" })).toEqual([]);
  });

  it("counts a day's trains and a live sample against the two files", () => {
    const old = file({ "0207312026-12-15": OLD_02073, "0208312026-12-15": [row(1, "54413", "07:48")] });
    const cur = file({ "0207312026-12-17": NEW_02073, "0208312026-12-17": [row(1, "54413", "07:48")], "0999912026-12-17": [row(1, "X", "08:00")] });
    expect(compareDay(old, cur, "20261217")).toMatchObject({ trains: 3, identical: 1, stops: 1, newOnly: 1, maxShiftMin: 42 });
    // SYNTHETIC sample at 07:40 Madrid (06:40Z): 02073 has left Málaga; Antequera, Córdoba and Madrid are still ahead.
    const pb = T.FeedMessage.encode(
      T.FeedMessage.fromObject({
        header: { gtfsRealtimeVersion: "2.0", timestamp: 0 },
        entity: ["0207312026-12-17", "0208312026-12-17", "0999912026-12-17"].map((tripId) => ({
          id: tripId,
          tripUpdate: { trip: { tripId }, stopTimeUpdate: [{ stopId: tripId.startsWith("02073") ? "02003" : "54413", arrival: { delay: 60 } }] },
        })),
      }),
    ).finish();
    const s = compareSample(old, cur, "trip_updates_LD_20261217T064000Z.pb", pb);
    expect(s).toMatchObject({ day: "20261217", entities: 3, inOldFile: 0, matchedByNumber: 2, notMatched: 1, differ: 1, differAhead: 1, stopUpdatesOffTimetable: 1 });
    expect(s.examples[0]!.ahead).toEqual({ kind: "stops", added: ["02003", "50500"], removed: [], maxShiftMin: 42 });
  });
});
