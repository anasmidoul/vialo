/**
 * assessItinerary + walk-only option over the SYNTHETIC network (fake-store.ts; invented data).
 */
import { describe, expect, it } from "vitest";
import type { RealtimeOverlay } from "../../src/core/overlay.js";
import { assessItinerary } from "../../src/journey/assess.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { Itinerary } from "../../src/journey/types.js";
import { DATE, FakeNetwork, hm, overlayOf, TEST_PLANNER, TEST_REGION } from "./fake-store.js";

/** A→B on SR_T1 (arr 08:20), B→C on SR_T2 (dep 08:25): 5 min scheduled gap. */
function setup() {
  const store = new FakeNetwork()
    .stop("SR_A")
    .stop("SR_B")
    .stop("SR_C")
    .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:20", "08:20"]])
    .trip("SR_T2", "SR_R2", [["SR_B", "08:25", "08:25"], ["SR_C", "08:40"]])
    .build();
  return { store, csa: new CsaPlanner(store, TEST_REGION) };
}
async function planned(): Promise<{ it: Itinerary; store: ReturnType<typeof setup>["store"] }> {
  const { store, csa } = setup();
  const res = await csa.plan({ from: { kind: "stop", stopId: "SR_A" }, to: { kind: "stop", stopId: "SR_C" }, date: DATE, departSeconds: hm("07:55") });
  return { it: res.itineraries[0]!, store };
}
const delay = (tripId: string, seconds: number) => ({ tripId, delays: [{ stopSequence: 10, arrivalDelay: seconds, departureDelay: seconds }] });

describe("assessItinerary (synthetic)", () => {
  it("absent trips are scheduled-only and the transfer verdict is unknown — never 'on time'", async () => {
    const { it: iti, store } = await planned();
    const a = assessItinerary(iti, overlayOf([]), store, TEST_PLANNER);
    expect(a.legs.map((l) => l.status)).toEqual(["scheduled-only", "scheduled-only"]);
    expect(a.transfers[0]).toMatchObject({ basis: "scheduled", verdict: "unknown" });
    expect(a.overall).toBe("partially-unknown");
  });

  it("live on time on both sides → ok", async () => {
    const { it: iti, store } = await planned();
    const a = assessItinerary(iti, overlayOf([delay("SR_T1", 0), delay("SR_T2", 30)]), store, TEST_PLANNER);
    expect(a.legs.map((l) => l.status)).toEqual(["on-time", "on-time"]);
    expect(a.transfers[0]).toMatchObject({ basis: "live-both", gapSeconds: 330, verdict: "ok" });
    expect(a.overall).toBe("ok");
  });

  it("delay shrinking the gap below minTransferSeconds → connection-endangered (live arrival, scheduled departure)", async () => {
    const { it: iti, store } = await planned();
    const a = assessItinerary(iti, overlayOf([delay("SR_T1", 240)]), store, TEST_PLANNER);
    expect(a.legs[0]).toMatchObject({ status: "delayed", arrivalDelaySeconds: 240, predictedArrivalSeconds: hm("08:24") });
    expect(a.legs[1]!.status).toBe("scheduled-only");
    expect(a.transfers[0]).toMatchObject({ basis: "live-arrival-only", gapSeconds: 60, requiredSeconds: 120, verdict: "connection-endangered" });
    expect(a.overall).toBe("at-risk");
  });

  it("delay past the next departure → connection-missed", async () => {
    const { it: iti, store } = await planned();
    const a = assessItinerary(iti, overlayOf([delay("SR_T1", 420)]), store, TEST_PLANNER);
    expect(a.transfers[0]).toMatchObject({ slackSeconds: -120, verdict: "connection-missed" });
    expect(a.overall).toBe("disrupted");
  });

  it("canceled trip and skipped stops are reported per leg", async () => {
    const { it: iti, store } = await planned();
    const c = assessItinerary(iti, overlayOf([{ tripId: "SR_T2", canceled: true }]), store, TEST_PLANNER);
    expect(c.legs[1]!.status).toBe("canceled");
    expect(c.transfers[0]!.verdict).toBe("leg-unusable");
    const s = assessItinerary(iti, overlayOf([{ tripId: "SR_T1", skippedStopSequences: [20] }]), store, TEST_PLANNER);
    expect(s.legs[0]!.status).toBe("alight-stop-skipped");
    expect(s.overall).toBe("disrupted");
  });

  it("an operator whose feed produced nothing is no-data", async () => {
    const { it: iti, store } = await planned();
    const ov: RealtimeOverlay = { get: () => undefined, operators: () => [{ operatorId: "synthetic-rail", coverage: "no-data", reason: "fetch-failed" }] };
    const a = assessItinerary(iti, ov, store, TEST_PLANNER);
    expect(a.legs[0]).toMatchObject({ status: "no-data", reason: "fetch-failed" });
  });
});

describe("assessItinerary — estimated live times are labelled (review cycle 1)", () => {
  it("a delay carried forward from an earlier stop is an estimate on the leg AND on the transfer verdict", async () => {
    const { it: iti, store } = await planned();
    // SR_T1 reports a delay only at its boarding stop (seq 10); the alighting time (seq 20) is carried forward.
    const a = assessItinerary(iti, overlayOf([delay("SR_T1", 240)]), store, TEST_PLANNER);
    expect(a.legs[0]).toMatchObject({ status: "delayed", reason: "live-estimate", departureEstimate: null, arrivalEstimate: "carried-forward-from-earlier-stop" });
    expect(a.legs[0]!.detail).toContain("estimate, not an exact prediction");
    expect(a.transfers[0]).toMatchObject({ verdict: "connection-endangered", basedOnEstimates: true });
    expect(a.transfers[0]!.detail).toContain("ESTIMATED live times");
  });

  it("an exact per-stop prediction on both sides is not labelled an estimate", async () => {
    const { it: iti, store } = await planned();
    const exact = (tripId: string, seqs: number[], s: number) => ({ tripId, delays: seqs.map((stopSequence) => ({ stopSequence, arrivalDelay: s, departureDelay: s })) });
    const a = assessItinerary(iti, overlayOf([exact("SR_T1", [10, 20], 240), exact("SR_T2", [10, 20], 0)]), store, TEST_PLANNER);
    expect(a.legs.map((l) => [l.departureEstimate, l.arrivalEstimate])).toEqual([[null, null], [null, null]]);
    expect(a.legs[0]!.reason).toBeNull();
    expect(a.transfers[0]!.basedOnEstimates).toBe(false);
  });

  it("an arrival-only delay used for the departure is flagged other-side", async () => {
    const { it: iti, store } = await planned();
    const a = assessItinerary(iti, overlayOf([{ tripId: "SR_T1", delays: [{ stopSequence: 10, arrivalDelay: 60, departureDelay: null }, { stopSequence: 20, arrivalDelay: 60, departureDelay: 60 }] }]), store, TEST_PLANNER);
    expect(a.legs[0]).toMatchObject({ departureEstimate: "other-side-delay-applied", arrivalEstimate: null });
  });
});

describe("assessItinerary — operator coverage reason (review cycle 2, #6)", () => {
  it("a trip absent because the operator's feed is unusable carries that reason and detail, not 'no live information'", async () => {
    const { it: iti, store } = await planned();
    const detail = "SYNTHETIC: the feed clock is 2 h ahead of this server.";
    const ov = {
      get: () => undefined,
      operators: () => [{ operatorId: "synthetic-rail", coverage: "scheduled-only" as const, reason: "clock-skew" }],
      inputs: () => [{ operatorId: "synthetic-rail", coverage: "scheduled-only" as const, reason: "clock-skew", detail, feedId: "f", source: null, fetchedAt: null, feedTimestamp: null, ageSeconds: null, fromCache: null }],
    };
    const a = assessItinerary(iti, ov, store, TEST_PLANNER);
    expect(a.legs[0]).toMatchObject({ status: "scheduled-only", reason: "clock-skew" });
    expect(a.legs[0]!.detail).toContain(detail);
    expect(a.legs[0]!.detail).not.toContain("No live information for this trip");
    // A live operator that simply has no update for the trip keeps the trip-absent wording.
    expect(assessItinerary(iti, overlayOf([]), store, TEST_PLANNER).legs[0]).toMatchObject({ reason: "trip-absent-from-overlay" });
  });
});

describe("walk-only option", () => {
  it("is offered when origin and destination are within accessRadiusM", async () => {
    const store = new FakeNetwork()
      .stop("SR_A", 41.4, 2.17)
      .stop("SR_B", 41.403, 2.17) // ≈ 333 m
      .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:02"]])
      .build();
    const res = await new CsaPlanner(store, TEST_REGION).plan({
      from: { kind: "stop", stopId: "SR_A" },
      to: { kind: "stop", stopId: "SR_B" },
      date: DATE,
      departSeconds: hm("07:50"),
    });
    const walk = res.itineraries.find((i) => i.legs.length === 1 && i.legs[0]!.mode === "walk")!;
    expect(walk.legs[0]).toMatchObject({ kind: "direct", durationSeconds: Math.round((333.6 * 1.3) / 1.2) });
    expect(walk).toMatchObject({ departureSeconds: hm("07:50"), transfers: 0, legConfidence: [] });
    expect(res.notes.map((n) => n.code)).toContain("walk-only-option");
  });
});
