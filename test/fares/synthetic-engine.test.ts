/**
 * Fare engine behaviour on the fully SYNTHETIC network (synthetic-network.ts): zone matching, rider
 * eligibility, unknown stops, transfer windows and title recommendation. Expected amounts are
 * worked out by hand from the generator's formulas (single 150+60z, ten trips 1000+500z,
 * monthly 3000+1500z for 30 days, youth 4000+1000z for 90 days; cents). The same behaviours on the
 * real ATM tables are tested in the maintainer suite.
 */
import { describe, expect, it } from "vitest";
import { FareEngine, recommendTitle } from "../../src/fares/index.js";
import { SYNTH_ROUTE as R, syntheticFares, syntheticFareTables, synthStop as S } from "./synthetic-network.js";

const engine = new FareEngine(syntheticFareTables(), syntheticFares);
type Opt = { fareProductId: string; riderCategoryId: string | null };
const options = (q: ReturnType<FareEngine["fareBetweenStops"]>) => (q.effectiveLegs[0]!.match!.options as Opt[]).map((o) => o.fareProductId);

describe("zone matching", () => {
  it("a trip inside one ring is a 1-zone fare; across two rings a 2-zone fare", () => {
    expect(options(engine.fareBetweenStops(S(0, 0), S(5, 1), R, { riderCategoryIds: [] }))).toEqual(["SINGLE_1Z", "TEN_1Z", "MONTH_1Z"]);
    const q = engine.fareBetweenStops(S(0, 0), S(20, 1), R, { riderCategoryIds: [] });
    expect(q.status).toBe("complete");
    expect(q.effectiveLegs[0]!.match!.legGroups.map((g) => g.zoneCount)).toEqual([2]);
    expect(options(q)).toEqual(["SINGLE_2Z", "TEN_2Z", "MONTH_2Z"]);
  });

  it("a stop outside every fare area gives an unknown fare with the reason, never a guess", () => {
    const q = engine.fareBetweenStops("NOT_A_STOP", S(20, 1), R, { riderCategoryIds: [] });
    expect(q.status).toBe("unknown");
    expect(q.effectiveLegs[0]!.reason).toContain("No fare area for stop NOT_A_STOP");
  });
});

describe("rider eligibility", () => {
  it("a discounted title appears only for a rider who declared its category", () => {
    expect(options(engine.fareBetweenStops(S(0, 0), S(20, 1), R, { riderCategoryIds: [] }))).not.toContain("YOUTH_2Z");
    expect(options(engine.fareBetweenStops(S(0, 0), S(20, 1), R, { riderCategoryIds: ["youth"] }))).toContain("YOUTH_2Z");
  });

  it("not asked → the recommendation asks, and recommends only an undiscounted title", () => {
    const r = recommendTitle(engine, { tripsPerMonth: 44, fromStopId: S(0, 0), toStopId: S(20, 1), riderCategoryIds: null });
    expect(r.eligibilityQuestion?.question).toContain('"Under 30"');
    expect(r.recommended?.fareProductId).toBe("MONTH_2Z");
  });
});

describe("transfer windows", () => {
  const legs = (gap: number) =>
    engine.legOptions(
      [
        { fromStopId: S(0, 0), toStopId: S(20, 1), routeId: R, departureEpoch: 0, arrivalEpoch: 600 },
        { fromStopId: S(20, 1), toStopId: S(30, 1), routeId: R, departureEpoch: gap, arrivalEpoch: gap + 600 },
      ],
      { riderCategoryIds: [] },
    );

  it("within the 2-zone window (3600 + 900 s) the second leg is the same journey; after it a new fare", () => {
    expect(legs(900).transfers.map((t) => t.verdict)).toEqual(["same-journey"]);
    expect(legs(6000).transfers.map((t) => t.verdict)).toEqual(["new-fare-needed"]);
  });
});

describe("recommendation by monthly cost (2 zones)", () => {
  it.each([
    // trips, recommended, monthly cents: single 270/trip, ten trips 2000/10 trips, monthly 6000
    [4, "TEN_2Z", 800],
    [12, "TEN_2Z", 2400],
    [44, "MONTH_2Z", 6000],
  ])("%i trips/month → %s at %i cents", (trips, id, cents) => {
    const r = recommendTitle(engine, { tripsPerMonth: trips, fromStopId: S(0, 0), toStopId: S(20, 1), riderCategoryIds: [] });
    expect(r.status).toBe("ok");
    expect(r.recommended?.fareProductId).toBe(id);
    expect(r.recommended?.monthlyCost.cents).toBe(cents);
    expect(r.alternatives.find((a) => a.fareProductId === "SINGLE_2Z")?.monthlyCost.cents).toBe(270 * trips);
  });

  it("a declared youth rider gets the 90-day title at a third of its price per month", () => {
    const r = recommendTitle(engine, { tripsPerMonth: 44, fromStopId: S(0, 0), toStopId: S(20, 1), riderCategoryIds: ["youth"] });
    expect(r.recommended).toMatchObject({ fareProductId: "YOUTH_2Z", monthlyCost: { cents: 2000 }, price: { cents: 6000 } });
  });
});
