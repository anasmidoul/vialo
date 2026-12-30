/**
 * CSA planner tests over a SYNTHETIC in-memory network (see fake-store.ts). Nothing here is real
 * Catalan data; ids, times and coordinates are invented to exercise one behaviour each.
 */
import { describe, expect, it } from "vitest";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { CsaPlanner, REALTIME_LOOKBACK_SECONDS } from "../../src/journey/csa.js";
import type { Itinerary, PlanRequest, TransitLeg, WalkLeg } from "../../src/journey/types.js";
import { NO_ALIGHTING, NO_BOARDING } from "../../src/store/types.js";
import { DATE, FakeNetwork, hm, overlayOf, PREV_DATE, TEST_REGION } from "./fake-store.js";

const TZ = TEST_REGION.timezone;
const stop = (stopId: string) => ({ kind: "stop" as const, stopId });
const rides = (it: Itinerary) => it.legs.filter((l): l is TransitLeg => l.mode === "transit");
const tripsOf = (it: Itinerary) => rides(it).map((l) => l.tripId);
const walks = (it: Itinerary) => it.legs.filter((l): l is WalkLeg => l.mode === "walk");

function planner(net: FakeNetwork) {
  const store = net.build();
  return { store, csa: new CsaPlanner(store, TEST_REGION) };
}
function req(from: string, to: string, depart: string, extra: Partial<PlanRequest> = {}): PlanRequest {
  return { from: stop(from), to: stop(to), date: DATE, departSeconds: hm(depart), ...extra };
}

/** A→B→C line with a slow and an express trip, plus a B→C feeder for transfers. */
function transferNet() {
  return new FakeNetwork()
    .stop("SR_A")
    .stop("SR_B")
    .stop("SR_C")
    .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:20", "08:20"]])
    .trip("SR_T2", "SR_R2", [["SR_B", "08:25", "08:25"], ["SR_C", "08:40"]])
    .trip("SR_T3", "SR_R2", [["SR_B", "08:35", "08:35"], ["SR_C", "08:55"]]);
}

describe("CSA planner — static routing (synthetic network)", () => {
  it("finds the earliest arrival, preferring a later express that overtakes", async () => {
    const net = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .stop("SR_C")
      .trip("SR_SLOW", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:30", "08:30"], ["SR_C", "09:00"]])
      .trip("SR_FAST", "SR_R9", [["SR_A", "08:10", "08:10"], ["SR_C", "08:40"]]);
    const { csa, store } = planner(net);
    const res = await csa.plan(req("SR_A", "SR_C", "07:50"));
    expect(tripsOf(res.itineraries[0]!)).toEqual(["SR_FAST"]);
    expect(res.itineraries[0]!.arrivalSeconds).toBe(hm("08:40"));
    // Only [departSeconds, departSeconds + searchWindowSeconds] is fetched.
    expect(store.windowCalls[0]).toEqual({ date: DATE, from: hm("07:50"), to: hm("07:50") + TEST_REGION.planner.searchWindowSeconds });
  });

  it("enforces minTransferSeconds when changing trips, but not when staying on board", async () => {
    const net = transferNet().trip("SR_T0", "SR_R2", [["SR_B", "08:21", "08:21"], ["SR_C", "08:30"]]);
    const { csa } = planner(net);
    const res = await csa.plan(req("SR_A", "SR_C", "07:55"));
    const best = res.itineraries[0]!;
    // 08:21 departure is within the 120 s change time after an 08:20 arrival → missed.
    expect(tripsOf(best)).toEqual(["SR_T1", "SR_T2"]);
    expect(best.transfers).toBe(1);

    const through = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .stop("SR_C")
      .trip("SR_TT", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:20", "08:20"], ["SR_C", "08:30"]]);
    const r2 = await planner(through).csa.plan(req("SR_A", "SR_C", "07:55"));
    expect(tripsOf(r2.itineraries[0]!)).toEqual(["SR_TT"]);
    expect(r2.itineraries[0]!.transfers).toBe(0);
    expect(rides(r2.itineraries[0]!)[0]!.intermediateStopCount).toBe(1);
  });

  it("transfers via a footpath (walk ≥ min change time)", async () => {
    const net = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .stop("SB_X")
      .stop("SB_C")
      .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:20"]])
      .trip("SB_BUS", "SB_L1", [["SB_X", "08:24", "08:24"], ["SB_C", "08:40"]])
      .walk("SR_B", "SB_X", 180);
    const res = await planner(net).csa.plan(req("SR_A", "SB_C", "07:55"));
    const it = res.itineraries[0]!;
    expect(it.legs.map((l) => l.mode)).toEqual(["transit", "walk", "transit"]);
    const w = it.legs[1] as WalkLeg;
    expect(w).toMatchObject({ kind: "transfer", from: stop("SR_B"), to: stop("SB_X"), durationSeconds: 180, durationSource: "estimated" });
    expect(rides(it).map((l) => l.operatorId)).toEqual(["synthetic-rail", "synthetic-bus"]);
  });

  it("labels a transfer walk with the source of its duration: published transfer time or estimate", async () => {
    const net = new FakeNetwork()
      .stop("SR_A", 41.4, 2.17)
      .stop("SR_B")
      .stop("SB_X")
      .stop("SB_C", 41.6, 2.17)
      .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:20"]])
      .trip("SB_BUS", "SB_L1", [["SB_X", "08:24", "08:24"], ["SB_C", "08:40"]])
      .walk("SR_B", "SB_X", 180, true);
    const pub = (await planner(net).csa.plan(req("SR_A", "SB_C", "07:55"))).itineraries[0]!;
    expect(walks(pub)).toEqual([expect.objectContaining({ kind: "transfer", durationSeconds: 180, durationSource: "published" })]);

    // A coordinate destination adds an egress walk, a straight-line estimate; the published transfer keeps its label.
    const mixed = (
      await planner(net).csa.plan({ from: stop("SR_A"), to: { kind: "coord", lat: 41.6005, lon: 2.17 }, date: DATE, departSeconds: hm("07:55") })
    ).itineraries[0]!;
    expect(walks(mixed).map((w) => [w.kind, w.durationSource])).toEqual([["transfer", "published"], ["egress", "estimated"]]);
  });

  it("routes coordinate origin/destination via nearby stops, with access/egress walks", async () => {
    // 0.001° latitude ≈ 111 m.
    const net = new FakeNetwork()
      .stop("SR_A", 41.4, 2.17)
      .stop("SR_C", 41.5, 2.17)
      .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_C", "08:30"]]);
    const res = await planner(net).csa.plan({
      from: { kind: "coord", lat: 41.402, lon: 2.17, label: "home" },
      to: { kind: "coord", lat: 41.501, lon: 2.17 },
      date: DATE,
      departSeconds: hm("07:30"),
    });
    const it = res.itineraries[0]!;
    expect(it.legs.map((l) => (l.mode === "walk" ? l.kind : "transit"))).toEqual(["access", "transit", "egress"]);
    const [acc, egr] = walks(it);
    // ≈222 m × 1.3 / 1.2 m/s ≈ 241 s, anchored to arrive just at the 08:00 departure.
    expect(acc!.durationSeconds).toBeGreaterThan(230);
    expect(acc!.durationSeconds).toBeLessThan(250);
    expect(acc!.arrivalSeconds).toBe(hm("08:00"));
    expect(acc!.from).toMatchObject({ kind: "coord", label: "home" });
    expect(it.departureSeconds).toBe(hm("08:00") - acc!.durationSeconds);
    expect(it.arrivalSeconds).toBe(hm("08:30") + egr!.durationSeconds);
    expect(it.walkSeconds).toBe(acc!.durationSeconds + egr!.durationSeconds);

    const far = await planner(net).csa.plan({
      from: { kind: "coord", lat: 42.5, lon: 1.0 },
      to: stop("SR_C"),
      date: DATE,
      departSeconds: hm("07:30"),
    });
    expect(far.itineraries).toEqual([]);
    expect(far.notes.map((n) => n.code)).toContain("origin-no-nearby-stop");
  });

  it("expands a parent station to its child platforms", async () => {
    const net = new FakeNetwork()
      .stop("SR_P", 41.38, 2.17, { station: true })
      .stop("SR_P1", 41.38, 2.17, { parent: "SR_P" })
      .stop("SR_P2", 41.38, 2.17, { parent: "SR_P" })
      .stop("SR_Q")
      .trip("SR_T1", "SR_R1", [["SR_P2", "08:00", "08:00"], ["SR_Q", "08:20"]]);
    const res = await planner(net).csa.plan(req("SR_P", "SR_Q", "07:50"));
    expect(rides(res.itineraries[0]!)[0]!.fromStopId).toBe("SR_P2"); // platform-level id
  });

  it("handles a previous-service-day trip running past midnight", async () => {
    const net = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .trip("SR_NIGHT", "SR_N1", [["SR_A", "24:30", "24:30"], ["SR_B", "25:00"]], PREV_DATE);
    const res = await planner(net).csa.plan(req("SR_A", "SR_B", "00:10"));
    const it = res.itineraries[0]!;
    const leg = rides(it)[0]!;
    expect(leg.serviceDate).toBe(PREV_DATE);
    expect(leg.scheduledDepartureSeconds).toBe(hm("24:30"));
    expect(leg.scheduledArrivalSeconds).toBe(hm("25:00"));
    expect(it.departureSeconds).toBe(hm("00:30"));
    expect(leg.departureEpoch).toBe(serviceTimeToEpoch(DATE, hm("00:30"), TZ));
  });

  it("returns a note, not an exception, when there is no route", async () => {
    const net = transferNet().stop("SR_Z");
    const res = await planner(net).csa.plan(req("SR_A", "SR_Z", "07:50"));
    expect(res.itineraries).toEqual([]);
    expect(res.notes.map((n) => n.code)).toContain("no-connection");
    const unknown = await planner(net).csa.plan(req("SR_NOPE", "SR_C", "07:50"));
    expect(unknown.notes.map((n) => n.code)).toContain("unknown-origin-stop");
  });

  it("returns ≥ 2 deduplicated alternatives sorted by arrival", async () => {
    const net = transferNet()
      .trip("SR_D1", "SR_R5", [["SR_A", "08:05", "08:05"], ["SR_C", "08:50"]])
      .trip("SR_D2", "SR_R5", [["SR_A", "08:35", "08:35"], ["SR_C", "09:20"]])
      .trip("SR_D3", "SR_R5", [["SR_A", "09:05", "09:05"], ["SR_C", "09:50"]]);
    const res = await planner(net).csa.plan(req("SR_A", "SR_C", "07:55", { maxAlternatives: 3 }));
    expect(res.itineraries.length).toBe(3);
    const arrivals = res.itineraries.map((i) => i.arrivalSeconds);
    expect([...arrivals].sort((a, b) => a - b)).toEqual(arrivals);
    const sigs = res.itineraries.map((i) => tripsOf(i).join(","));
    expect(new Set(sigs).size).toBe(sigs.length);
    expect(sigs[0]).toBe("SR_T1,SR_T2"); // earliest arrival (1 transfer)
    expect(sigs).toContain("SR_D1"); // direct, later arrival, fewer transfers (Pareto)
  });
});

describe("CSA planner — real-time recomputation (synthetic overlay)", () => {
  it("a delay that makes a connection missed changes the chosen itinerary", async () => {
    const { csa } = planner(transferNet());
    const sched = await csa.plan(req("SR_A", "SR_C", "07:55"));
    expect(tripsOf(sched.itineraries[0]!)).toEqual(["SR_T1", "SR_T2"]);

    // T1 runs 5 min late from its first stop: arrives B 08:25, change needs until 08:27 > T2 08:25.
    const overlay = overlayOf([{ tripId: "SR_T1", delays: [{ stopSequence: 10, arrivalDelay: 300, departureDelay: 300 }] }]);
    const live = await csa.plan(req("SR_A", "SR_C", "07:55", { overlay }));
    const it = live.itineraries[0]!;
    expect(tripsOf(it)).toEqual(["SR_T1", "SR_T3"]);
    expect(it.realtimeApplied).toBe(true);
    const [t1, t3] = rides(it);
    expect(t1!.realtime.status).toBe("live");
    expect(t1!.scheduledArrivalSeconds).toBe(hm("08:20"));
    expect(t1!.realtimeArrivalSeconds).toBe(hm("08:25"));
    expect(t1!.arrivalEpoch).toBe(serviceTimeToEpoch(DATE, hm("08:25"), TZ));
    // Trip absent from the overlay: scheduled-only, never presented as live/on time.
    expect(t3!.realtime.status).toBe("scheduled-only");
    expect(t3!.realtime.reason).toBe("trip-absent-from-overlay");
    expect(t3!.realtimeDepartureSeconds).toBeNull();
    // The only entry is at seq 10, so the arrival at B (seq 20) is an ESTIMATE carried forward.
    expect(it.legConfidence).toEqual([
      { legIndex: 0, status: "live", reason: "live-estimate" },
      { legIndex: 1, status: "scheduled-only", reason: "trip-absent-from-overlay" },
    ]);
    expect(t1!.realtime).toMatchObject({ departureEstimate: null, arrivalEstimate: "carried-forward-from-earlier-stop" });
    expect(t1!.realtime.detail).toMatch(/^Live estimate, not an exact prediction/);
    expect(live.stats.realtime.tripsShifted).toBe(1);
  });

  it("propagates a delay downstream only until the next entry", async () => {
    const net = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .stop("SR_C")
      .stop("SR_D")
      .trip("SR_T", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:10", "08:10"], ["SR_C", "08:20", "08:20"], ["SR_D", "08:30"]]);
    const overlay = overlayOf([
      {
        tripId: "SR_T",
        delays: [
          { stopSequence: 20, arrivalDelay: 240, departureDelay: 180 },
          { stopSequence: 40, arrivalDelay: 60, departureDelay: null },
        ],
      },
    ]);
    const { csa } = planner(net);
    const leg = (await csa.plan(req("SR_A", "SR_C", "07:50", { overlay }))).itineraries[0]!.legs[0] as TransitLeg;
    // Departure from A (seq 10) is upstream of the first entry → no prediction.
    expect(leg.realtimeDepartureSeconds).toBeNull();
    expect(leg.realtime.reason).toBe("no-prediction-at-boarding-stop");
    // Arrival at C (seq 30) inherits the departure delay from seq 20.
    expect(leg.realtimeArrivalSeconds).toBe(hm("08:23"));
    const toD = (await csa.plan(req("SR_B", "SR_D", "07:50", { overlay }))).itineraries[0]!.legs[0] as TransitLeg;
    expect(toD.realtimeDepartureSeconds).toBe(hm("08:13")); // departureDelay at seq 20
    expect(toD.realtimeArrivalSeconds).toBe(hm("08:31")); // next entry (seq 40) arrivalDelay
  });

  it("sees a trip scheduled before the window that runs late into it (look-back)", async () => {
    const net = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .trip("SR_LATE", "SR_R1", [["SR_A", "07:55", "07:55"], ["SR_B", "08:15"]])
      .trip("SR_NEXT", "SR_R1", [["SR_A", "08:30", "08:30"], ["SR_B", "08:50"]]);
    const overlay = overlayOf([{ tripId: "SR_LATE", delays: [{ stopSequence: 10, arrivalDelay: 600, departureDelay: 600 }] }]);
    const { csa, store } = planner(net);
    const res = await csa.plan(req("SR_A", "SR_B", "08:00", { overlay }));
    expect(tripsOf(res.itineraries[0]!)).toEqual(["SR_LATE"]);
    expect(store.windowCalls[0]!.from).toBe(hm("08:00") - REALTIME_LOOKBACK_SECONDS);
  });

  it("avoids a canceled trip", async () => {
    const overlay = overlayOf([{ tripId: "SR_T2", canceled: true }]);
    const res = await planner(transferNet()).csa.plan(req("SR_A", "SR_C", "07:55", { overlay }));
    expect(tripsOf(res.itineraries[0]!)).toEqual(["SR_T1", "SR_T3"]);
    expect(res.itineraries.flatMap(tripsOf)).not.toContain("SR_T2");
    expect(res.stats.realtime.tripsCanceled).toBe(1);
  });

  it("cannot board or alight at a skipped stop, but rides through it", async () => {
    const net = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .stop("SR_C")
      .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:10", "08:10"], ["SR_C", "08:20"]])
      .trip("SR_T2", "SR_R1", [["SR_A", "08:30", "08:30"], ["SR_B", "08:40", "08:40"], ["SR_C", "08:50"]]);
    const overlay = overlayOf([{ tripId: "SR_T1", skippedStopSequences: [20] }]);
    const { csa } = planner(net);
    const fromB = await csa.plan(req("SR_B", "SR_C", "07:55", { overlay }));
    expect(tripsOf(fromB.itineraries[0]!)).toEqual(["SR_T2"]);
    const toB = await csa.plan(req("SR_A", "SR_B", "07:55", { overlay }));
    expect(tripsOf(toB.itineraries[0]!)).toEqual(["SR_T2"]);
    const through = await csa.plan(req("SR_A", "SR_C", "07:55", { overlay }));
    const leg = rides(through.itineraries[0]!)[0]!;
    expect(leg.tripId).toBe("SR_T1");
    expect(leg).toMatchObject({ fromStopSequence: 10, toStopSequence: 30, intermediateStopCount: 0 });
  });

  it("changes trips only where riders can alight and board, with and without live data", async () => {
    const net = (limits: { t1?: Record<number, number>; t2?: Record<number, number> }) =>
      new FakeNetwork()
        .stop("SR_A").stop("SR_B").stop("SR_C").stop("SR_D")
        .trip("SR_T1", "SR_R1", [["SR_A", "08:00"], ["SR_B", "08:10"], ["SR_C", "08:20"]], DATE, { limits: limits.t1 ?? {} })
        .trip("SR_T2", "SR_R2", [["SR_B", "08:30"], ["SR_C", "08:40"], ["SR_D", "08:50"]], DATE, { limits: limits.t2 ?? {} });
    const boardsT2At = async (n: FakeNetwork, overlay?: ReturnType<typeof overlayOf>) => {
      const it = (await planner(n).csa.plan(req("SR_A", "SR_D", "07:55", overlay ? { overlay } : {}))).itineraries[0];
      return it && rides(it)[1]!.fromStopId;
    };
    const live = overlayOf([
      { tripId: "SR_T1", delays: [{ stopSequence: 10, arrivalDelay: 60, departureDelay: 60 }] },
      { tripId: "SR_T2", delays: [{ stopSequence: 10, arrivalDelay: 60, departureDelay: 60 }] },
    ]);
    for (const overlay of [undefined, live]) {
      expect(await boardsT2At(net({}), overlay)).toBe("SR_B");
      expect(await boardsT2At(net({ t1: { 20: NO_ALIGHTING } }), overlay)).toBe("SR_C");
      expect(await boardsT2At(net({ t2: { 10: NO_BOARDING } }), overlay)).toBe("SR_C");
      expect(await boardsT2At(net({ t1: { 20: NO_ALIGHTING, 30: NO_ALIGHTING } }), overlay)).toBeUndefined();
    }
    // T2 skips SR_C: the merged hop SR_B → SR_D keeps the rule of the stop where it is boarded.
    const skipping = overlayOf([{ tripId: "SR_T2", skippedStopSequences: [20] }]);
    expect(await boardsT2At(net({}), skipping)).toBe("SR_B");
    expect(await boardsT2At(net({ t2: { 10: NO_BOARDING } }), skipping)).toBeUndefined();
  });

  it("applyRealtime: false yields exactly the scheduled plan", async () => {
    const { csa } = planner(transferNet());
    const overlay = overlayOf([
      { tripId: "SR_T1", delays: [{ stopSequence: 10, arrivalDelay: 300, departureDelay: 300 }] },
      { tripId: "SR_T3", canceled: true },
    ]);
    const sched = await csa.plan(req("SR_A", "SR_C", "07:55"));
    const off = await csa.plan(req("SR_A", "SR_C", "07:55", { overlay, applyRealtime: false }));
    expect(off.itineraries).toEqual(sched.itineraries);
    expect(off.realtimeApplied).toBe(false);
    expect(off.notes.map((n) => n.code)).toContain("realtime-not-applied");
    for (const l of off.itineraries.flatMap(rides)) {
      expect(l.realtime.status).toBe("scheduled-only");
      expect(l.realtimeDepartureSeconds).toBeNull();
    }
  });

  it("labels legs of trips absent from the overlay as scheduled-only (with operator reason)", async () => {
    const net = new FakeNetwork()
      .stop("SB_A")
      .stop("SB_B")
      .trip("SB_T", "SB_L1", [["SB_A", "08:00", "08:00"], ["SB_B", "08:20"]]);
    const res = await planner(net).csa.plan(req("SB_A", "SB_B", "07:50", { overlay: overlayOf([]) }));
    const leg = rides(res.itineraries[0]!)[0]!;
    expect(leg.realtime).toMatchObject({ status: "scheduled-only", reason: "trip-absent-from-overlay" });
    expect(leg.realtime.detail).toContain("no real-time");
    expect(leg.realtimeArrivalSeconds).toBeNull();
    expect(res.itineraries[0]!.realtimeApplied).toBe(true);
  });
});

describe("CSA planner — leg detail for fares", () => {
  it("exposes boarding/alighting stops, sequences, times, route and operator", async () => {
    const { csa } = planner(transferNet());
    const it = (await csa.plan(req("SR_A", "SR_C", "07:55"))).itineraries[0]!;
    const [a, b] = rides(it);
    expect(a).toMatchObject({
      mode: "transit",
      tripId: "SR_T1",
      routeId: "SR_R1",
      routeShortName: "R1",
      operatorId: "synthetic-rail",
      headsign: "to SR_B",
      fromStopId: "SR_A",
      toStopId: "SR_B",
      fromStopSequence: 10,
      toStopSequence: 20,
      serviceDate: DATE,
      scheduledDepartureSeconds: hm("08:00"),
      scheduledArrivalSeconds: hm("08:20"),
      realtimeDepartureSeconds: null,
      realtimeArrivalSeconds: null,
      departureEpoch: serviceTimeToEpoch(DATE, hm("08:00"), TZ),
      arrivalEpoch: serviceTimeToEpoch(DATE, hm("08:20"), TZ),
      intermediateStopCount: 0,
    });
    expect(b).toMatchObject({ tripId: "SR_T2", fromStopId: "SR_B", toStopId: "SR_C", scheduledDepartureSeconds: hm("08:25") });
    expect(a!.realtime.reason).toBe("realtime-not-applied");
    expect(it).toMatchObject({ departureSeconds: hm("08:00"), arrivalSeconds: hm("08:40"), durationSeconds: 2400, transfers: 1, walkSeconds: 0 });
  });
});

describe("CSA planner — operator attribution and timetable quality (review cycle 1)", () => {
  it("attributes un-prefixed routes by route.agency_id when operators declare agencyIds (two agencies)", async () => {
    const region = {
      ...TEST_REGION,
      operators: [
        { id: "agency-one", staticIdPrefixes: [], agencyIds: ["AG1"], noRealtimeReason: null },
        { id: "agency-two", staticIdPrefixes: [], agencyIds: ["AG2"], noRealtimeReason: "Agency two publishes no real-time." },
      ],
    };
    const net = new FakeNetwork()
      .stop("A")
      .stop("B")
      .stop("C")
      .trip("T1", "R1", [["A", "08:00", "08:00"], ["B", "08:20", "08:20"]], DATE, { agencyId: "AG1" })
      .trip("T2", "R2", [["B", "08:25", "08:25"], ["C", "08:40"]], DATE, { agencyId: "AG2" });
    const store = net.build();
    const csa = new CsaPlanner(store, region);
    const res = await csa.plan({ ...req("A", "C", "07:55"), overlay: overlayOf([]) });
    const [a, b] = rides(res.itineraries[0]!);
    expect([a!.operatorId, b!.operatorId]).toEqual(["agency-one", "agency-two"]);
    expect(b!.realtime.detail).toBe("Agency two publishes no real-time.");
    // The same helper is what the stops module uses.
    const { operatorOf } = await import("../../src/regions/operator-of.js");
    expect(operatorOf(region, "R2", store)?.id).toBe("agency-two");
    expect(operatorOf(region, "R2", null)).toBeNull();
  });

  it("flags legs whose boarding/alighting time is interpolated, and the summary says so", async () => {
    const net = new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .stop("SR_C")
      .trip("SR_T1", "SR_R1", [["SR_A", "08:00", "08:00"], ["SR_B", "08:10", "08:10"], ["SR_C", "08:20"]], DATE, { interpolated: [20] });
    const { csa } = planner(net);
    const viaB = rides((await csa.plan(req("SR_A", "SR_B", "07:55"))).itineraries[0]!)[0]!;
    expect(viaB).toMatchObject({ departureInterpolated: false, arrivalInterpolated: true });
    const full = rides((await csa.plan(req("SR_A", "SR_C", "07:55"))).itineraries[0]!)[0]!;
    expect(full).toMatchObject({ departureInterpolated: false, arrivalInterpolated: false });
  });
});

describe("CSA planner — platform changes (review cycle 2, #10)", () => {
  it("a live platform change of the same station reaches the leg and its detail; assess says it too", async () => {
    const { buildOverlayFromSnapshots } = await import("../../src/realtime/overlay.js");
    const { assessItinerary } = await import("../../src/journey/assess.js");
    const stu = (stopSequence: number, stopId: string, platformChanged: boolean) => ({
      rtStopId: stopId, stopId, stopSequence, arrivalTime: null, departureTime: null,
      arrivalDelay: 0, departureDelay: 0, delaySource: "feed" as const, scheduleRelationship: "SCHEDULED" as const, platformChanged,
    });
    const snapshot = {
      feedId: "synthetic-trip-updates", operatorId: "synthetic-rail", coverage: "live" as const,
      note: { coverage: "live" as const, reason: null, detail: "" }, provenance: null, resolution: null, sourceUrl: null,
      items: [{
        entityId: "e1", rtTripId: "SR_T1", tripId: "SR_T1", routeId: "SR_R1", startDate: DATE, startDateSource: "feed" as const,
        scheduleRelationship: "SCHEDULED" as const, tripDelay: null, vehicleLabel: null,
        stopTimeUpdates: [stu(10, "SR_A", true), stu(20, "SR_B", false)],
      }],
    };
    const overlay = buildOverlayFromSnapshots([snapshot as unknown as Parameters<typeof buildOverlayFromSnapshots>[0][number]]);
    const { csa, store } = planner(transferNet());
    const res = await csa.plan(req("SR_A", "SR_B", "07:55", { overlay }));
    const leg = rides(res.itineraries[0]!)[0]!;
    expect(leg.realtime.platformChanged).toEqual(["boarding"]);
    expect(leg.realtime.detail).toContain("Platform changed at the boarding stop");
    const a = assessItinerary(res.itineraries[0]!, overlay, store, TEST_REGION.planner);
    expect(a.legs[0]!.detail).toContain("Platform changed at the boarding stop");
    // No change reported → nothing said.
    const plain = buildOverlayFromSnapshots([{ ...snapshot, items: [{ ...snapshot.items[0]!, stopTimeUpdates: [stu(10, "SR_A", false), stu(20, "SR_B", false)] }] } as unknown as Parameters<typeof buildOverlayFromSnapshots>[0][number]]);
    const leg2 = rides((await csa.plan(req("SR_A", "SR_B", "07:55", { overlay: plain }))).itineraries[0]!)[0]!;
    expect(leg2.realtime.platformChanged).toBeUndefined();
    expect(leg2.realtime.detail).not.toContain("Platform changed");
  });
});
