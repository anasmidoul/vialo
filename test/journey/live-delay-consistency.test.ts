/**
 * Live delays must never make a journey impossible. SYNTHETIC network and overlays (fake-store.ts):
 * ids and times are invented. The first block copies the shape of a real case (an AMB bus, captured
 * 2026-12-15): predictions ~17 min late at the first stops, none in the middle, then an exact
 * prediction close to schedule. Carrying the early delay forward put the middle stops after that
 * exact prediction, and the planner rode the trip backwards (boarded at a later stop, alighted at an
 * earlier one: "scheduled arrival is before scheduled departure").
 */
import { describe, expect, it } from "vitest";
import { assessItinerary } from "../../src/journey/assess.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { Itinerary, PlanRequest, TransitLeg } from "../../src/journey/types.js";
import { itineraryProblem } from "../../src/mcp/tools/disruption.js";
import { DATE, FakeNetwork, hm, overlayOf, TEST_PLANNER, TEST_REGION } from "./fake-store.js";

const TZ = TEST_REGION.timezone;
const hms = (s: string): number => hm(s.slice(0, 5)) + Number(s.slice(6) || 0);
const rides = (it: Itinerary) => it.legs.filter((l): l is TransitLeg => l.mode === "transit");
const req = (from: string, to: string, depart: string): PlanRequest => ({
  from: { kind: "stop", stopId: from },
  to: { kind: "stop", stopId: to },
  date: DATE,
  departSeconds: hm(depart),
});

/** Every invariant a journey must keep, whatever the live data says. */
function expectPossible(it: Itinerary, store: ReturnType<FakeNetwork["build"]>): void {
  for (const l of rides(it)) {
    expect(l.toStopSequence, `${l.tripId} rides backwards`).toBeGreaterThan(l.fromStopSequence);
    expect(l.scheduledArrivalSeconds).toBeGreaterThanOrEqual(l.scheduledDepartureSeconds);
    expect(l.arrivalEpoch).toBeGreaterThanOrEqual(l.departureEpoch);
  }
  for (let i = 1; i < it.legs.length; i++) expect(it.legs[i]!.departureEpoch).toBeGreaterThanOrEqual(it.legs[i - 1]!.arrivalEpoch);
  expect(itineraryProblem(it as never, TZ, store)).toBeNull();
}

/**
 * SR_X: P1 19:00 … P6 19:14, then a long gap to P7 19:26 and P8 19:34 (seq 10…80).
 * Live: P1–P2 +17 min (exact), nothing for P3–P6, P7 +2 min (exact), P8 +15 min (exact).
 * SR_Y leaves P5 at 19:25 for Z.
 */
function capturedShape() {
  const net = new FakeNetwork()
    .stop("SR_P1").stop("SR_P2").stop("SR_P3").stop("SR_P4").stop("SR_P5").stop("SR_P6").stop("SR_P7").stop("SR_P8").stop("SR_Z")
    .trip("SR_X", "SR_RX", [
      ["SR_P1", "19:00", "19:00"], ["SR_P2", "19:02", "19:02"], ["SR_P3", "19:06", "19:06"], ["SR_P4", "19:10", "19:10"],
      ["SR_P5", "19:12", "19:12"], ["SR_P6", "19:14", "19:14"], ["SR_P7", "19:26", "19:26"], ["SR_P8", "19:34"],
    ])
    .trip("SR_Y", "SR_RY", [["SR_P5", "19:25", "19:25"], ["SR_Z", "19:40"]]);
  const overlay = overlayOf([
    {
      tripId: "SR_X",
      delays: [
        { stopSequence: 10, arrivalDelay: 1020, departureDelay: 1020 },
        { stopSequence: 20, arrivalDelay: 1020, departureDelay: 1020 },
        { stopSequence: 70, arrivalDelay: 120, departureDelay: 120 },
        { stopSequence: 80, arrivalDelay: 900, departureDelay: null },
      ],
    },
  ]);
  const store = net.build();
  return { store, csa: new CsaPlanner(store, TEST_REGION), overlay };
}

describe("live delays keep journeys possible (regression: captured AMB case, synthetic copy)", () => {
  it("never rides a trip backwards: from P7 there is no ride on SR_X to any earlier stop", async () => {
    const { csa, overlay, store } = capturedShape();
    for (const to of ["SR_P1", "SR_P2", "SR_P3", "SR_P4", "SR_P5", "SR_P6"]) {
      const res = await csa.plan({ ...req("SR_P7", to, "19:20"), overlay });
      for (const it of res.itineraries) expectPossible(it, store);
      expect(res.itineraries.flatMap(rides).some((l) => l.tripId === "SR_X"), `P7 → ${to}`).toBe(false);
    }
  });

  it("a delay carried forward from an earlier stop never passes the next exact prediction: interpolated, labelled an estimate", async () => {
    const { csa, overlay, store } = capturedShape();
    const it = (await csa.plan({ ...req("SR_P1", "SR_P5", "18:55"), overlay })).itineraries[0]!;
    expectPossible(it, store);
    const leg = rides(it)[0]!;
    expect(leg.realtimeDepartureSeconds).toBe(hms("19:17:00")); // exact at P1
    // P2 leaves 19:19:00, P7 is predicted 19:28:00 (exact): P5 is 600 of 1440 scheduled seconds along → +225 s.
    expect(leg.realtimeArrivalSeconds).toBe(hms("19:22:45"));
    expect(leg.realtime).toMatchObject({ status: "live", reason: "live-estimate", arrivalEstimate: "carried-forward-from-earlier-stop" });
  });

  it("the stops in the gap stay in order and never later than the exact prediction after them", async () => {
    const { csa, overlay, store } = capturedShape();
    const arrivals: number[] = [];
    for (const to of ["SR_P3", "SR_P4", "SR_P5", "SR_P6", "SR_P7"]) {
      const it = (await csa.plan({ ...req("SR_P1", to, "18:55"), overlay })).itineraries[0]!;
      expectPossible(it, store);
      arrivals.push(rides(it)[0]!.realtimeArrivalSeconds!);
    }
    expect(arrivals).toEqual([hms("19:20:30"), hms("19:22:00"), hms("19:22:45"), hms("19:23:30"), hms("19:28:00")]);
  });

  it("exact predictions are used as published: delayed departure at P7, delayed arrival at P8", async () => {
    const { csa, overlay, store } = capturedShape();
    const it = (await csa.plan({ ...req("SR_P7", "SR_P8", "19:20"), overlay })).itineraries[0]!;
    expectPossible(it, store);
    const leg = rides(it)[0]!;
    expect(leg.realtimeDepartureSeconds).toBe(hms("19:28:00"));
    expect(leg.realtimeArrivalSeconds).toBe(hms("19:49:00"));
    expect(leg.realtime).toMatchObject({ status: "live", reason: null, departureEstimate: null, arrivalEstimate: null });
  });

  it("a transfer is judged on the corrected arrival: P5 at 19:22:45 + 2 min change makes SR_Y at 19:25", async () => {
    const { csa, overlay, store } = capturedShape();
    const it = (await csa.plan({ ...req("SR_P1", "SR_Z", "18:55"), overlay })).itineraries[0]!;
    expectPossible(it, store);
    expect(rides(it).map((l) => l.tripId)).toEqual(["SR_X", "SR_Y"]);
  });

  it("check_journey_disruptions predicts the same arrival as plan_journey for the estimated stop", async () => {
    const { csa, overlay, store } = capturedShape();
    const it = (await csa.plan({ ...req("SR_P1", "SR_P5", "18:55"), overlay })).itineraries[0]!;
    const a = assessItinerary(it, overlay, store, TEST_PLANNER);
    expect(a.legs[0]).toMatchObject({ predictedArrivalSeconds: hms("19:22:45"), arrivalEstimate: "carried-forward-from-earlier-stop" });
  });
});

describe("live delays: unchanged behaviour where the feed is consistent", () => {
  /** A 4-stop line, live +4 min at seq 20, then +1 min at seq 40: carrying +4 to seq 30 stays before seq 40. */
  function consistent() {
    const net = new FakeNetwork()
      .stop("SR_A").stop("SR_B").stop("SR_C").stop("SR_D")
      .trip("SR_T", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:10", "08:10"], ["SR_C", "08:20", "08:20"], ["SR_D", "08:30"]]);
    const overlay = overlayOf([
      { tripId: "SR_T", delays: [{ stopSequence: 20, arrivalDelay: 240, departureDelay: 240 }, { stopSequence: 40, arrivalDelay: 60, departureDelay: null }] },
    ]);
    const store = net.build();
    return { store, csa: new CsaPlanner(store, TEST_REGION), overlay };
  }

  it("partial predictions: upstream of the first entry stays scheduled, the gap carries the delay forward (GTFS-RT propagation)", async () => {
    const { csa, overlay, store } = consistent();
    const leg = rides((await csa.plan({ ...req("SR_A", "SR_C", "07:50"), overlay })).itineraries[0]!)[0]!;
    expect(leg.realtimeDepartureSeconds).toBeNull();
    expect(leg.realtime.reason).toBe("no-prediction-at-boarding-stop");
    expect(leg.realtimeArrivalSeconds).toBe(hm("08:24")); // +240 carried to seq 30: 08:24 is before D's 08:31
    expectPossible((await csa.plan({ ...req("SR_A", "SR_C", "07:50"), overlay })).itineraries[0]!, store);
  });

  it("falls back to scheduled times when the trip has no live entry", async () => {
    const { csa, store } = consistent();
    const overlay = overlayOf([{ tripId: "SR_T", delays: [] }]);
    const it = (await csa.plan({ ...req("SR_A", "SR_D", "07:50"), overlay })).itineraries[0]!;
    expectPossible(it, store);
    const leg = rides(it)[0]!;
    expect(leg.realtimeDepartureSeconds).toBeNull();
    expect(leg.realtimeArrivalSeconds).toBeNull();
    expect(leg.arrivalEpoch - leg.departureEpoch).toBe(hm("08:30") - hm("08:00"));
  });
});

describe("live delays: no impossible journey from any overlay (seeded random feeds, inconsistent ones included)", () => {
  it("every itinerary keeps leg order, arrival after departure, and passes check_journey_disruptions' validation", async () => {
    // Two lines crossing at SR_H, plus a parallel line; random delays (−5…+30 min) at random stops,
    // including feeds whose exact predictions go backwards along a trip.
    const net = new FakeNetwork();
    const stops = ["SR_A", "SR_B", "SR_C", "SR_H", "SR_D", "SR_E", "SR_F", "SR_G", "SR_I"];
    for (const s of stops) net.stop(s);
    const line1 = ["SR_A", "SR_B", "SR_C", "SR_H", "SR_D", "SR_E"];
    const line2 = ["SR_F", "SR_G", "SR_H", "SR_I"];
    const trips: Array<{ id: string; n: number }> = [];
    const at = (start: number, i: number) => {
      const s = start + i * 240;
      return `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}`;
    };
    for (let k = 0; k < 6; k++) {
      const s1 = hm("08:00") + k * 600;
      net.trip(`SR_L1_${k}`, "SR_R1", line1.map((st, i) => [st, at(s1, i), at(s1, i)] as [string, string, string]));
      trips.push({ id: `SR_L1_${k}`, n: line1.length });
      const s2 = hm("08:05") + k * 600;
      net.trip(`SR_L2_${k}`, "SR_R2", line2.map((st, i) => [st, at(s2, i), at(s2, i)] as [string, string, string]));
      trips.push({ id: `SR_L2_${k}`, n: line2.length });
    }
    const store = net.build();
    const csa = new CsaPlanner(store, TEST_REGION);
    let seed = 20261215;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    let checked = 0;
    for (let round = 0; round < 25; round++) {
      const overlay = overlayOf(
        trips.map((t) => ({
          tripId: t.id,
          delays: Array.from({ length: t.n }, (_, i) => (i + 1) * 10)
            .filter(() => rnd() < 0.45)
            .map((stopSequence) => {
              const d = Math.round(-300 + rnd() * 2100);
              return { stopSequence, arrivalDelay: rnd() < 0.8 ? d : null, departureDelay: rnd() < 0.8 ? d : null };
            }),
        })),
      );
      for (const from of stops) for (const to of stops) {
        if (from === to) continue;
        const res = await csa.plan({ ...req(from, to, "07:55"), overlay });
        for (const it of res.itineraries) {
          expectPossible(it, store);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
  });
});
