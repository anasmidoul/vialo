/**
 * Regression (2026-12-13 readiness assessment, journey item 2): a leg on an operator the region does
 * not configure was labelled "trip-absent-from-overlay", which implies a live feed exists and only
 * this trip is missing from it. SYNTHETIC network and region; nothing here is real data.
 */
import { describe, expect, it } from "vitest";
import { assessItinerary } from "../../src/journey/assess.js";
import { CsaPlanner, noTripFeedReason, UNCONFIGURED_OPERATOR_REASON } from "../../src/journey/csa.js";
import type { Itinerary, TransitLeg } from "../../src/journey/types.js";
import { DATE, FakeNetwork, hm, overlayOf, TEST_PLANNER, TEST_REGION } from "./fake-store.js";

// synthetic-rail has a trip-updates feed; synthetic-bus is configured without one; "XX_" is configured by nobody.
const REGION = { ...TEST_REGION, realtimeFeeds: [{ id: "sr-trip-updates", kind: "trip-updates" as const, operatorId: "synthetic-rail" }] };
const rides = (it: Itinerary) => it.legs.filter((l): l is TransitLeg => l.mode === "transit");

async function leg(prefix: string, overlayTrips: Array<{ tripId: string; delays: Array<{ stopSequence: number; arrivalDelay: number; departureDelay: number }> }>) {
  const store = new FakeNetwork()
    .stop(`${prefix}A`)
    .stop(`${prefix}B`)
    .trip(`${prefix}T`, `${prefix}R`, [[`${prefix}A`, "08:00", "08:00"], [`${prefix}B`, "08:20"]])
    .build();
  const res = await new CsaPlanner(store, REGION).plan({ from: { kind: "stop", stopId: `${prefix}A` }, to: { kind: "stop", stopId: `${prefix}B` }, date: DATE, departSeconds: hm("07:50"), overlay: overlayOf(overlayTrips) });
  const it = res.itineraries[0]!;
  return { planned: rides(it)[0]!, assessed: assessItinerary(it, overlayOf(overlayTrips), store, TEST_PLANNER, REGION).legs[0]! };
}

describe("no-trip-feed reason by operator configuration", () => {
  it("operator with a configured live feed and the trip in it: live", async () => {
    const { planned, assessed } = await leg("SR_", [{ tripId: "SR_T", delays: [{ stopSequence: 10, arrivalDelay: 0, departureDelay: 0 }] }]);
    expect(planned.operatorId).toBe("synthetic-rail");
    expect(planned.realtime.status).toBe("live");
    expect(assessed.status).toBe("on-time");
  });

  it("operator with a configured live feed but this trip missing from it: trip-absent-from-overlay", async () => {
    const { planned, assessed } = await leg("SR_", []);
    expect(planned.realtime).toMatchObject({ status: "scheduled-only", reason: "trip-absent-from-overlay" });
    expect(assessed).toMatchObject({ status: "scheduled-only", reason: "trip-absent-from-overlay" });
  });

  it("configured scheduled-only operator: operator-has-no-trip-feed with its own reason", async () => {
    const { planned, assessed } = await leg("SB_", []);
    expect(planned.realtime).toMatchObject({ status: "scheduled-only", reason: "operator-has-no-trip-feed", detail: "Synthetic bus operator publishes no real-time." });
    expect(assessed).toMatchObject({ status: "scheduled-only", reason: "operator-has-no-trip-feed" });
  });

  it("operator the region does not configure (null operator id): operator-has-no-trip-feed, board wording", async () => {
    const { planned, assessed } = await leg("XX_", []);
    expect(planned.operatorId).toBeNull();
    expect(planned.realtime).toMatchObject({ status: "scheduled-only", reason: "operator-has-no-trip-feed", detail: UNCONFIGURED_OPERATOR_REASON });
    expect(assessed).toMatchObject({ status: "scheduled-only", reason: "operator-has-no-trip-feed", detail: UNCONFIGURED_OPERATOR_REASON });
    expect(planned.realtime.reason).not.toBe("trip-absent-from-overlay");
  });

  it("unknown operator identifier and null both have no feed; a region with no feed list stays undecided", () => {
    expect(noTripFeedReason(REGION, "not-an-operator")).toBe(UNCONFIGURED_OPERATOR_REASON);
    expect(noTripFeedReason(REGION, null)).toBe(UNCONFIGURED_OPERATOR_REASON);
    expect(noTripFeedReason(REGION, "synthetic-rail")).toBeNull();
    expect(noTripFeedReason(TEST_REGION, null)).toBeNull();
  });
});
