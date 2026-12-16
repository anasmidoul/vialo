/**
 * Planner features the national network needs: an arrival horizon separate from the departure window
 * (long journeys), per-route transfer buffers stated as assumptions, train numbers on legs. The first
 * two run on the SYNTHETIC network of test/journey/fake-store.ts; the last on the Renfe fixture.
 */
import { describe, expect, it } from "vitest";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { Itinerary, PlanRequest, TransitLeg } from "../../src/journey/types.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { trainLegLabel } from "../../src/trains/build.js";
import { DATE, FakeNetwork, hm, TEST_PLANNER, TEST_REGION } from "../journey/fake-store.js";
import { buildSpainRailStore, SPAIN_RAIL_DATE } from "../helpers/spain-rail-fixture.js";

const stop = (stopId: string) => ({ kind: "stop" as const, stopId });
const req = (from: string, to: string, depart: string, extra: Partial<PlanRequest> = {}): PlanRequest => ({
  from: stop(from),
  to: stop(to),
  date: DATE,
  departSeconds: hm(depart),
  ...extra,
});
const rides = (legs: Itinerary["legs"]) => legs.filter((l): l is TransitLeg => l.mode === "transit");

const BUFFERED = {
  ...TEST_REGION,
  planner: { ...TEST_PLANNER, transferBuffers: [{ routeIdPattern: "^SR_LD", seconds: 900, reason: "after a long-distance train (synthetic)" }] },
};

describe("transfer buffers (synthetic)", () => {
  const net = () =>
    new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .stop("SR_C")
      .stop("SR_D")
      .trip("SR_LD1", "SR_LD", [["SR_A", "08:00", "08:00"], ["SR_B", "10:00", "10:00"]])
      .trip("SR_F1", "SR_FEED", [["SR_B", "10:05", "10:05"], ["SR_C", "10:30"]])
      .trip("SR_F2", "SR_FEED", [["SR_B", "10:20", "10:20"], ["SR_C", "10:45"]])
      .trip("SR_K1", "SR_LOCAL", [["SR_D", "09:50", "09:50"], ["SR_B", "10:00", "10:00"]]);

  it("after a long-distance train the configured buffer applies, and is stated as an assumption", async () => {
    const res = await new CsaPlanner(net().build(), BUFFERED).plan(req("SR_A", "SR_C", "07:50"));
    expect(rides(res.itineraries[0]!.legs).map((l) => l.tripId)).toEqual(["SR_LD1", "SR_F2"]);
    const note = res.notes.find((n) => n.code === "transfer-buffer-assumption")!;
    expect(note.message).toMatch(/assumptions, not published minimums: 15 min after a long-distance train/);
  });

  it("without the rule (or after another route) the default change time applies", async () => {
    const plain = await new CsaPlanner(net().build(), TEST_REGION).plan(req("SR_A", "SR_C", "07:50"));
    expect(rides(plain.itineraries[0]!.legs).map((l) => l.tripId)).toEqual(["SR_LD1", "SR_F1"]);
    expect(plain.notes.some((n) => n.code === "transfer-buffer-assumption")).toBe(false);
    const local = await new CsaPlanner(net().build(), BUFFERED).plan(req("SR_D", "SR_C", "09:40"));
    expect(rides(local.itineraries[0]!.legs).map((l) => l.tripId)).toEqual(["SR_K1", "SR_F1"]);
    // The assumption is stated only where it applied.
    expect(local.notes.some((n) => n.code === "transfer-buffer-assumption")).toBe(false);
  });

  it("each trip's route is looked up once per store, not once per planner (a planner is built per request)", async () => {
    const store = net().build();
    let lookups = 0;
    const getTrip = store.getTrip.bind(store);
    store.getTrip = (id) => (lookups++, getTrip(id));
    await new CsaPlanner(store, BUFFERED).plan(req("SR_A", "SR_C", "07:50"));
    const first = lookups;
    await new CsaPlanner(store, BUFFERED).plan(req("SR_A", "SR_C", "07:50"));
    // Leg building still reads trips on every plan; only the buffer rule's lookups are kept.
    expect(lookups - first).toBeLessThan(first);
  });
});

describe("arrival horizon (synthetic)", () => {
  // A 13-hour train: its second segment departs after the 3 h departure window.
  const net = () =>
    new FakeNetwork()
      .stop("SR_A")
      .stop("SR_M")
      .stop("SR_Z")
      .trip("SR_LONG", "SR_LD", [["SR_A", "09:00", "09:00"], ["SR_M", "12:30", "12:35"], ["SR_Z", "22:00"]])
      .trip("SR_LATE", "SR_LD", [["SR_A", "12:00", "12:00"], ["SR_Z", "20:00"]]);

  it("without a horizon a long journey is cut at the departure window", async () => {
    const res = await new CsaPlanner(net().build(), TEST_REGION).plan(req("SR_A", "SR_Z", "08:30"));
    expect(res.itineraries).toEqual([]);
    expect(res.notes.find((n) => n.code === "no-connection")).toBeDefined();
  });

  it("with one, arrivals up to the horizon count, departures stay inside the window, and the note says so", async () => {
    const res = await new CsaPlanner(net().build(), TEST_REGION).plan(req("SR_A", "SR_Z", "08:30", { arrivalHorizonSeconds: 16 * 3600 }));
    expect(res.itineraries.map((it) => rides(it.legs).map((l) => l.tripId))).toEqual([["SR_LONG"]]);
    expect(res.itineraries[0]!.arrivalSeconds).toBe(hm("22:00"));
    // SR_LATE (12:00) arrives earlier but leaves after the 08:30 + 3 h window: not offered.
    expect(res.notes.find((n) => n.code === "search-horizon")?.message).toMatch(/within 180 min .* within 16 h/);
  });
});

describe("national network (Renfe fixture)", () => {
  it("legs carry the train number and a product label; nothing about booking", async () => {
    const { store } = await buildSpainRailStore();
    const res = await new CsaPlanner(store, spainRail).plan({
      from: stop("ROD_60000"),
      to: stop("ROD_71801"),
      date: SPAIN_RAIL_DATE,
      departSeconds: hm("16:00"),
    });
    expect(res.itineraries.length).toBeGreaterThan(0);
    const label = trainLegLabel(spainRail, store);
    const leg = rides(res.itineraries[0]!.legs)[0]!;
    expect(leg.tripShortName).toMatch(/^\d{5}$/);
    expect(label(leg)).toMatch(/^(AVE|Avlo|AVE Internacional|Alvia|Intercity|Euromed) \d{5}$/);
  });
});
