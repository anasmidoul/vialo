import { describe, expect, it } from "vitest";
import { decodeFeed, FeedDecodeError, parsePlatformHint } from "../../src/realtime/gtfs-rt-decode.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { fixture, FX, RENFE_TU_TS } from "./helpers.js";

describe("decode: recorded Renfe GTFS-RT (2026-12-11 20:45Z, real)", () => {
  const tu = decodeFeed(fixture(FX.renfeTu));

  it("header and entity counts", () => {
    expect(tu.gtfsRealtimeVersion).toBe("2.0");
    expect(tu.timestamp).toBe(RENFE_TU_TS);
    expect(tu.tripUpdates).toHaveLength(353);
    expect(tu.tripUpdates.filter((t) => t.trip.tripId?.startsWith("51"))).toHaveLength(84);
  });

  it("standard field layout: trip_id only, arrival with delay+time, TripUpdate.delay", () => {
    const first = tu.tripUpdates[0]!;
    expect(first.entityId).toBe("TUUPDATE_3044V23667C4");
    expect(first.trip).toMatchObject({ tripId: "3044V23667C4", startDate: null, routeId: null });
    expect(first.delay).toBe(180);
    expect(first.stopTimeUpdates).toHaveLength(1);
    expect(first.stopTimeUpdates[0]).toMatchObject({
      stopId: "51003",
      stopSequence: null,
      arrival: { delay: 180, time: 1797024600 },
      departure: null,
    });
  });

  it("CANCELED trips and SKIPPED stop-time updates", () => {
    const canceled = tu.tripUpdates.filter((t) => t.trip.scheduleRelationship === "CANCELED");
    expect(canceled).toHaveLength(7);
    expect(canceled.every((t) => t.stopTimeUpdates.length === 0)).toBe(true);
    const skipped = tu.tripUpdates.flatMap((t) => t.stopTimeUpdates).filter((s) => s.scheduleRelationship === "SKIPPED");
    expect(skipped).toHaveLength(17);
    // A SKIPPED stop carries no times at all: nothing to (mis)read as a delay.
    expect(skipped.every((s) => s.arrival === null && s.departure === null)).toBe(true);
  });

  it("a published delay of 0 is kept as 0 (from the feed), an absent one is null", () => {
    const zero = tu.tripUpdates.find((t) => t.trip.tripId === "3044V35735C5")!;
    expect(zero.stopTimeUpdates[0]!.arrival!.delay).toBe(0);
    const canceled = tu.tripUpdates.find((t) => t.trip.tripId === "5144V77992R4")!;
    expect(canceled.delay).toBeNull();
  });

  it("vehicle labels carry a non-standard platform hint, parsed only with the operator-configured pattern", () => {
    const vp = decodeFeed(fixture(FX.renfeVp));
    const v = vp.vehiclePositions.find((x) => x.entityId === "VP_C1-23574")!;
    expect(v.vehicleLabel).toBe("C1-23574-PLATF.(6)");
    const renfe = new RegExp(catalonia.realtimeFeeds.find((f) => f.id === "renfe-vehicle-positions")!.vehicleLabelPlatformPattern!);
    expect(parsePlatformHint(v.vehicleLabel, renfe)).toBe("6");
    expect(parsePlatformHint("R2N-23574-PLATF.(6)", renfe)).toBe("6");
    expect(parsePlatformHint("C4-23667", renfe)).toBeNull();
    expect(parsePlatformHint(null, renfe)).toBeNull();
    // No pattern configured (any other operator/region): the Renfe convention is NOT applied.
    expect(parsePlatformHint("R2N-23574-PLATF.(6)", null)).toBeNull();
    expect(catalonia.realtimeFeeds.find((f) => f.id === "fgc-vehicle-positions")!.vehicleLabelPlatformPattern ?? null).toBeNull();
  });

  it("alerts: Spanish only, route ids in Renfe static format", () => {
    const al = decodeFeed(fixture(FX.renfeAlerts));
    expect(al.alerts).toHaveLength(61);
    const cat = al.alerts.filter((a) => a.informedEntities.some((e) => e.routeId?.startsWith("51T")));
    expect(cat).toHaveLength(10);
    expect(cat.some((a) => a.informedEntities.some((e) => e.routeId === "51T0210R3"))).toBe(true);
    expect(al.alerts.every((a) => Object.keys(a.description).every((l) => l === "es"))).toBe(true);
  });
});

describe("decode: recorded FGC GTFS-RT (real)", () => {

  it("rejects garbage bytes without throwing anything but FeedDecodeError", () => {
    expect(() => decodeFeed(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x0f]))).toThrow(FeedDecodeError);
  });
});
