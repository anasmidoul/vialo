/**
 * compareItineraries ranking over SYNTHETIC itineraries and a SYNTHETIC fare engine (invented
 * routes and prices; not real ATM fares). Pins the ranking rule: within TIME_TOLERANCE_SECONDS of
 * the earliest arrival the cheaper option wins; at equal fare, fewer transfers win.
 */
import { describe, expect, it } from "vitest";
import { compareItineraries, TIME_TOLERANCE_SECONDS } from "../../src/journey/compare.js";
import type { Itinerary, TransitLeg, WalkLeg } from "../../src/journey/types.js";
import { DATE, hm, stubFareEngine } from "./fake-store.js";

const ride = (routeId: string, dep: string, arr: string): TransitLeg => ({
  mode: "transit",
  tripId: `T_${routeId}_${dep}`,
  routeId,
  operatorId: "synthetic-rail",
  routeShortName: routeId,
  headsign: null,
  fromStopId: "SR_A",
  toStopId: "SR_B",
  fromStopSequence: 10,
  toStopSequence: 20,
  serviceDate: DATE,
  scheduledDepartureSeconds: hm(dep),
  scheduledArrivalSeconds: hm(arr),
  realtimeDepartureSeconds: null,
  realtimeArrivalSeconds: null,
  realtime: { status: "scheduled-only", reason: "realtime-not-applied", detail: "", feedId: null, feedTimestamp: null, departureEstimate: null, arrivalEstimate: null },
  departureEpoch: hm(dep),
  arrivalEpoch: hm(arr),
  intermediateStopCount: 0,
  departureInterpolated: false,
  arrivalInterpolated: false,
});
function itinerary(legs: Array<TransitLeg | WalkLeg>): Itinerary {
  const first = legs[0]!;
  const dep = first.mode === "transit" ? first.scheduledDepartureSeconds : first.departureSeconds;
  const last = legs.at(-1)!;
  const arr = last.mode === "transit" ? last.scheduledArrivalSeconds : last.arrivalSeconds;
  const rides = legs.filter((l) => l.mode === "transit");
  return {
    legs,
    departureSeconds: dep,
    arrivalSeconds: arr,
    departureEpoch: dep,
    arrivalEpoch: arr,
    durationSeconds: arr - dep,
    transfers: Math.max(0, rides.length - 1),
    walkSeconds: legs.filter((l): l is WalkLeg => l.mode === "walk").reduce((s, l) => s + l.durationSeconds, 0),
    realtimeApplied: false,
    legConfidence: legs.flatMap((l, legIndex) => (l.mode === "transit" ? [{ legIndex, status: l.realtime.status, reason: l.realtime.reason }] : [])),
  };
}

describe("compareItineraries ranking (synthetic)", () => {
  it("within the time tolerance the cheaper option ranks first; beyond it, time wins", () => {
    const fast = itinerary([ride("EXP", "08:10", "08:30")]);
    const cheapClose = itinerary([ride("CHEAP", "08:12", "08:33")]);
    const cheapestLate = itinerary([ride("BUDGET", "08:20", "08:46")]);
    expect(hm("08:46") - hm("08:30")).toBeGreaterThan(TIME_TOLERANCE_SECONDS);
    const r = compareItineraries([fast, cheapClose, cheapestLate], stubFareEngine({ EXP: 300, CHEAP: 100, BUDGET: 50 }), null);
    expect(r.alternatives.map((a) => a.itinerary)).toEqual([cheapClose, fast, cheapestLate]);
    expect(r.alternatives.map((a) => a.rank)).toEqual([1, 2, 3]);
    expect(r.recommendationReason).toBe("It is 3 min slower than the fastest option but costs €1.00 instead of €3.00 with Synthetic single.");
  });

  it("at equal fare, fewer transfers ranks first", () => {
    const twoLegs = itinerary([ride("R1", "08:00", "08:15"), ride("R2", "08:18", "08:30")]);
    const direct = itinerary([ride("R3", "08:05", "08:32")]);
    const r = compareItineraries([twoLegs, direct], stubFareEngine({ R1: 100, R2: 100, R3: 200 }), null);
    expect(r.alternatives[0]!.itinerary).toBe(direct);
    expect(r.alternatives[0]!.fare.reference!.cents).toBe(r.alternatives[1]!.fare.reference!.cents);
    expect(r.recommendationReason).toBe("It is 2 min slower than the fastest option but has 0 transfers instead of 1.");
  });

  it("the walk-only reference fare is formatted in the region currency, never a hard-coded €", () => {
    const walk: WalkLeg = {
      mode: "walk",
      kind: "direct",
      from: { kind: "stop", stopId: "SR_A" },
      to: { kind: "stop", stopId: "SR_B" },
      durationSeconds: 900,
      durationSource: "estimated",
      departureSeconds: hm("08:00"),
      arrivalSeconds: hm("08:15"),
      departureEpoch: hm("08:00"),
      arrivalEpoch: hm("08:15"),
    };
    const r = compareItineraries([itinerary([walk]), itinerary([ride("R1", "08:05", "08:12")])], stubFareEngine({ R1: 250 }, "CHF"), null);
    const w = r.alternatives.find((a) => a.itinerary.legs[0]!.mode === "walk")!;
    expect(w.fare.reference).toMatchObject({ title: "walk", cents: 0, display: "CHF 0.00" });
    expect(w.summary).toContain("fare CHF 0.00 (walk)");
  });

  it("says whether walking times are operator-published transfer times or straight-line estimates", () => {
    const walkLeg = (seconds: number, durationSource: WalkLeg["durationSource"], at: string): WalkLeg => ({
      mode: "walk",
      kind: "transfer",
      from: { kind: "stop", stopId: "SR_B" },
      to: { kind: "stop", stopId: "SB_X" },
      durationSeconds: seconds,
      durationSource,
      departureSeconds: hm(at),
      arrivalSeconds: hm(at) + seconds,
      departureEpoch: hm(at),
      arrivalEpoch: hm(at) + seconds,
    });
    const summary = (walks: WalkLeg[]) =>
      compareItineraries([itinerary([ride("R1", "08:00", "08:10"), ...walks, ride("R2", "08:20", "08:30")])], stubFareEngine({ R1: 100, R2: 100 }), null)
        .alternatives[0]!.summary;
    expect(summary([walkLeg(240, "published", "08:10")])).toContain("4 min walking (operator-published transfer times)");
    expect(summary([walkLeg(240, "estimated", "08:10")])).toContain("4 min walking (estimated from straight-line distance, not street-routed)");
    expect(summary([walkLeg(240, "published", "08:10"), walkLeg(180, "estimated", "08:14")])).toContain(
      "7 min walking (3 min of it estimated from straight-line distance, not street-routed; the rest operator-published transfer times)",
    );
    expect(summary([])).toContain("0 min walking, ");
    // A non-zero walk never reads "0 min" (seen on real data: a 21 s estimated walk).
    expect(summary([walkLeg(21, "estimated", "08:10")])).toContain("under 1 min walking (estimated from straight-line distance, not street-routed)");
    expect(summary([walkLeg(240, "published", "08:10"), walkLeg(20, "estimated", "08:14")])).toContain(
      "4 min walking (under 1 min of it estimated from straight-line distance",
    );
    expect(summary([walkLeg(30, "published", "08:10")])).toContain("1 min walking (operator-published");
  });

  it("labels interpolated timetable times as estimated in the summary and explanation", () => {
    const leg = { ...ride("R1", "08:05", "08:12"), arrivalInterpolated: true };
    const r = compareItineraries([itinerary([leg])], stubFareEngine({ R1: 100 }), null);
    expect(r.alternatives[0]!.summary).toContain("1 leg with estimated timetable times (interpolated, not published)");
    expect(r.explanation).toContain("Some timetable times are estimated timetable times interpolated between published stops, not published times.");
  });

  it("without a fare engine (region fares: null) fares are unknown with the reason, and no 'cheaper' claim", () => {
    const r = compareItineraries([itinerary([ride("R1", "08:05", "08:12")]), itinerary([ride("R2", "08:06", "08:20")])], null, null);
    expect(r.alternatives.map((a) => a.fare)).toEqual([
      expect.objectContaining({ status: "unknown", reason: "region has no fare data", reference: null }),
      expect.objectContaining({ status: "unknown", reason: "region has no fare data", reference: null }),
    ]);
    expect(r.alternatives[0]!.summary).toContain("fare unknown: region has no fare data");
    expect(r.recommendationReason).toBe("It is the fastest; fares could not be compared.");
  });
});

describe("compareItineraries with unknown fares (synthetic; AERO has no price, like the Aerobús)", () => {
  const prices = { RAIL: 300, MID: 200, BUS: 100 };

  it("an unknown fare more than the tolerance faster is recommended, its fare shown unknown, never called cheaper", () => {
    const aero = itinerary([ride("AERO", "08:00", "08:20")]);
    const rail = itinerary([ride("RAIL", "08:05", "08:40")]);
    const bus = itinerary([ride("BUS", "08:10", "08:50")]);
    const r = compareItineraries([rail, aero, bus], stubFareEngine(prices), null);
    expect(r.alternatives.map((a) => a.itinerary)).toEqual([aero, bus, rail]);
    const best = r.alternatives[0]!;
    expect(best.fare).toMatchObject({ status: "unknown", reference: null });
    expect(best.summary).toContain("fare unknown: route AERO is not in the integrated fare system");
    expect(r.recommendationReason).toBe(
      "It is the fastest, but its fare is unknown, so it is not presented as the cheaper option; option 2 has a known fare (€1.00 with Synthetic single) and arrives 30 min later, beyond the 5 min tolerance.",
    );
    expect(r.explanation).not.toMatch(/€0\.00|is cheaper|no alternative is cheaper/);
  });

  it("within the tolerance a priced alternative ranks before a faster unknown one, without a 'cheaper than unknown' claim", () => {
    const aero = itinerary([ride("AERO", "08:00", "08:20")]);
    const rail = itinerary([ride("RAIL", "08:02", "08:23")]);
    const r = compareItineraries([aero, rail], stubFareEngine(prices), null);
    expect(r.alternatives.map((a) => a.itinerary)).toEqual([rail, aero]);
    expect(r.recommendationReason).toBe(
      "It is 3 min slower than the fastest option but has a known fare (€3.00 with Synthetic single) and the fastest option's fare is unknown.",
    );
  });

  it("a fastest priced option is not called the cheapest when another fare is unknown", () => {
    const rail = itinerary([ride("RAIL", "08:00", "08:20")]);
    const aero = itinerary([ride("AERO", "08:05", "08:40")]);
    const r = compareItineraries([aero, rail], stubFareEngine(prices), null);
    expect(r.alternatives[0]!.itinerary).toBe(rail);
    expect(r.recommendationReason).toBe("It is the fastest and no alternative with a known fare is cheaper with Synthetic single.");
  });

  it("when every fast option's fare is unknown, the reason says fares could not be compared", () => {
    const twoLegs = itinerary([ride("AERO", "08:00", "08:10"), ride("AERO2", "08:12", "08:20")]);
    const direct = itinerary([ride("AERO3", "08:03", "08:23")]);
    const r = compareItineraries([twoLegs, direct], stubFareEngine(prices), null);
    expect(r.alternatives[0]!.itinerary).toBe(direct);
    expect(r.recommendationReason).toBe("It is 3 min slower than the fastest option but has 0 transfers instead of 1. Fares could not be compared.");
  });

  it("'option N' is the rank shown to the rider and the cheapest priced one, not the planner's order", () => {
    const fast = itinerary([ride("RAIL", "08:00", "08:20")]);
    const mid = itinerary([ride("MID", "08:05", "08:40")]);
    const cheap = itinerary([ride("BUS", "08:10", "08:50")]);
    const r = compareItineraries([mid, fast, cheap], stubFareEngine(prices), null);
    expect(r.alternatives.map((a) => a.itinerary)).toEqual([fast, cheap, mid]);
    expect(r.recommendationReason).toBe("It is the fastest; option 2 is cheaper (€1.00) but arrives 30 min later, beyond the 5 min tolerance.");
  });
});
