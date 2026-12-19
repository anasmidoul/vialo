/**
 * checkJourney over the SYNTHETIC network (test/journey/fake-store.ts) with a SYNTHETIC real-time
 * service and fare engine. Nothing here is real Catalan data: ids, times, prices and alerts are
 * invented to pin one behaviour each.
 */
import { describe, expect, it } from "vitest";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { ALERT_DESCRIPTION_MAX_CHARS, alertText, checkJourney, quoteDescription, SIGNIFICANT_DELAY_SECONDS, type CheckDeps } from "../../src/disruption/check.js";
import { planAndCompare } from "../../src/journey/compare.js";
import { CsaPlanner } from "../../src/journey/csa.js";
import type { TransitLeg } from "../../src/journey/types.js";
import type { OverlayInput } from "../../src/realtime/overlay.js";
import type { RtAlert, RtSnapshot } from "../../src/realtime/types.js";
import { DATE, FakeNetwork, type FakeStore, hm, overlayOf, stubFareEngine, TEST_REGION } from "../journey/fake-store.js";

const OP = "synthetic-rail";
const NOW = serviceTimeToEpoch(DATE, hm("08:00"), TEST_REGION.timezone);
const PROV = { operatorId: OP, feedId: "synthetic-trip-updates", source: "Synthetic GTFS-RT", fetchedAt: "2026-12-11T07:00:00.000Z", feedTimestamp: "2026-12-11T07:00:00.000Z", ageSeconds: 20, fromCache: false };

/** Cheap SR_SLOW (08:12→08:33) is the planned journey; SR_FAST (dearer) and SR_SLOW2 (cheap, later) are the options. */
function network(): FakeStore {
  return new FakeNetwork()
    .stop("SR_A")
    .stop("SR_B")
    .trip("SR_FAST", "SR_EXP", [["SR_A", "08:10", "08:10"], ["SR_B", "08:30"]])
    .trip("SR_SLOW", "SR_CHEAP", [["SR_A", "08:12", "08:12"], ["SR_B", "08:33"]])
    .trip("SR_SLOW2", "SR_CHEAP", [["SR_A", "08:14", "08:14"], ["SR_B", "08:34"]])
    .build();
}
const snap = <T,>(kind: "trip-updates" | "alerts", coverage: "live" | "no-data", items: T[] = [], reason: string | null = null): RtSnapshot<T> =>
  ({
    feedId: `synthetic-${kind}`,
    operatorId: OP,
    coverage,
    note: { coverage, reason, detail: coverage === "live" ? "" : "Synthetic feed unavailable." },
    provenance: coverage === "live" ? { ...PROV, feedId: `synthetic-${kind}` } : null,
    items,
    resolution: null,
    sourceUrl: null,
  }) as RtSnapshot<T>;
const alert = (over: Partial<RtAlert>): RtAlert => ({
  entityId: "synthetic-alert",
  cause: "UNKNOWN_CAUSE",
  effect: "UNKNOWN_EFFECT",
  header: {},
  description: {},
  url: {},
  activePeriods: [],
  informedEntities: [{ agencyId: null, rtRouteId: "SR_CHEAP", routeId: "SR_CHEAP", rtStopId: null, stopId: null, rtTripId: null, tripId: null, resolved: true } as RtAlert["informedEntities"][number]],
  ...over,
});

function deps(
  store: FakeStore,
  states: Parameters<typeof overlayOf>[0],
  opts: { alerts?: RtSnapshot<RtAlert>; locationConsent?: boolean; liveOverlay?: boolean; languages?: string[] } = {},
): CheckDeps {
  const live = opts.liveOverlay ?? true;
  const input: OverlayInput = live
    ? { coverage: "live", reason: null, detail: "", ...PROV }
    : { operatorId: OP, coverage: "no-data", reason: "fetch-failed", detail: "Synthetic feed unavailable.", feedId: PROV.feedId, source: null, fetchedAt: null, feedTimestamp: null, ageSeconds: null, fromCache: null };
  const base = overlayOf(live ? states : []);
  const overlay = { ...base, operators: () => [{ operatorId: OP, coverage: input.coverage, reason: input.reason }], inputs: () => [input] };
  return {
    store,
    region: TEST_REGION,
    fareEngine: stubFareEngine({ SR_EXP: 300, SR_CHEAP: 100 }),
    realtime: {
      buildOverlay: async () => overlay,
      tripUpdates: async () => snap("trip-updates", live ? "live" : "no-data"),
      alerts: async () => opts.alerts ?? snap<RtAlert>("alerts", "live"),
    } as unknown as CheckDeps["realtime"],
    riderCategoryIds: null,
    now: () => NOW * 1000,
    locationConsent: opts.locationConsent,
    languages: opts.languages,
  };
}
const journey = { from: { kind: "stop" as const, stopId: "SR_A" }, to: { kind: "stop" as const, stopId: "SR_B" }, date: DATE, departSeconds: hm("08:00") };
const trips = (legs: Array<{ mode: string }>) => legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.tripId);
// The journey a rider chose earlier from the timetable (no live data), checked as an itinerary. A from/to check plans
// live (as plan_journey does), so it would steer around the disruption these tests put on the timetable's choice.
const chosen = async (j: typeof journey, d: CheckDeps) => {
  const p = await planAndCompare(j, d);
  return { itinerary: p.alternatives[p.recommended!]!.itinerary };
};
const checkChosen = async (d: CheckDeps, j = journey) => checkJourney(await chosen(j, d), d);

describe("checkJourney (synthetic)", () => {
  it("re-plan picks the alternative on FARE and the explanation says so; the window is fetched once", async () => {
    const store = network();
    const d = deps(store, [{ tripId: "SR_SLOW", canceled: true }]);
    const planned = await chosen(journey, d);
    const before = store.windowCalls.length;
    const r = await checkJourney(planned, d);
    expect(trips(r.original.legs)).toEqual(["SR_SLOW"]);
    expect(r.status).toBe("disrupted");
    expect(trips(r.alternative!.itinerary.legs)).toEqual(["SR_SLOW2"]);
    expect(r.explanation).toContain("Why this alternative: It is 4 min slower than the fastest option but costs €1.00 instead of €3.00 with Synthetic single.");
    expect(r.explanation).toContain("Fare: same as the original (€1.00 with Synthetic single), no extra cost.");
    // Item 13: the check reads one connection window (the from/to tests below cover plan + re-plan sharing it).
    expect(store.windowCalls.length - before).toBe(1);
  });

  it("from/to: plans with the live overlay like plan_journey, so a cancelled timetable choice is never the checked journey; one window read", async () => {
    const store = network();
    const d = deps(store, [{ tripId: "SR_SLOW", canceled: true }]);
    const live = await planAndCompare({ ...journey, overlay: await d.realtime.buildOverlay(), applyRealtime: true }, { ...d, store: network() });
    const r = await checkJourney(journey, d);
    expect(trips(r.original.legs)).toEqual(trips(live.alternatives[live.recommended!]!.itinerary.legs));
    expect(trips(r.original.legs)).not.toEqual(["SR_SLOW"]);
    expect(r.status).not.toBe("disrupted");
    expect(r.explanation).toContain("Checked journey: the one plan_journey recommends");
    expect(store.windowCalls).toHaveLength(1);
  });

  it("from/to planned for now and at risk: the re-plan from the origin reuses that live plan (no second search)", async () => {
    const store = network();
    // 6 min late, every trip of the network: the planned journey stays the best and is at-risk.
    const late = ["SR_SLOW", "SR_SLOW2", "SR_FAST"].map((tripId) => ({ tripId, delays: [10, 20].map((stopSequence) => ({ stopSequence, arrivalDelay: 360, departureDelay: 360 })) }));
    const r = await checkJourney(journey, deps(store, late));
    expect(r.status).toBe("at-risk");
    expect(trips(r.alternative!.itinerary.legs)).toEqual(trips(r.original.legs));
    expect(r.explanation).toContain("Best option with the live data available is still the planned journey");
    expect(store.windowCalls).toHaveLength(1);
  });

  // Review cycle 2 (#2): stricter than before — a worrying alert from a LIVE alert feed is live
  // evidence, so a journey with no live leg is at-risk and re-planned (was: cannot-assess).
  it("no live leg + a disruptive alert from a live alert feed → at-risk, re-planned, legs still not verified", async () => {
    const store = network();
    const a = snap<RtAlert>("alerts", "live", [alert({ effect: "NO_SERVICE", header: { en: "SYNTHETIC: no service" } })]);
    const r = await checkJourney(journey, deps(store, [], { alerts: a }));
    expect(r.assessment.liveLegs).toBe(0);
    expect(r.status).toBe("at-risk");
    expect(r.alerts.map((x) => x.classification)).toEqual(["disruptive"]);
    expect(r.replannedFrom).not.toBeNull();
    expect(r.explanation).toContain("No leg has live trip data, so no leg is verified");
    expect(r.explanation).toContain("SYNTHETIC: no service");
    expect(r.explanation).toMatch(/Coverage caveats: CHEAP \(synthetic-rail\) 08:12 .*scheduled only/);
    expect(r.explanation).not.toContain("Cannot assess");
  });

  it("no live leg and only an informational alert, or no alert → cannot-assess", async () => {
    const info = snap<RtAlert>("alerts", "live", [alert({ effect: "ADDITIONAL_SERVICE", header: { en: "SYNTHETIC: extra trains" } })]);
    for (const alerts of [info, undefined]) {
      const r = await checkJourney(journey, deps(network(), [], { alerts }));
      expect(r.status).toBe("cannot-assess");
      expect(r.replannedFrom).toBeNull();
      expect(r.explanation).toContain("Cannot assess this journey");
    }
  });

  it("UNKNOWN_EFFECT / OTHER_EFFECT alerts are unclassified (may be disruptive) → partially-unknown (H1: never at-risk on their own), never all clear", async () => {
    for (const effect of ["UNKNOWN_EFFECT", "OTHER_EFFECT"]) {
      const store = network();
      const a = snap<RtAlert>("alerts", "live", [alert({ effect, header: { en: "SYNTHETIC: works on the line" } })]);
      const r = await checkJourney(journey, deps(store, [{ tripId: "SR_SLOW", delays: [{ stopSequence: 10, arrivalDelay: 0, departureDelay: 0 }, { stopSequence: 20, arrivalDelay: 0, departureDelay: 0 }] }], { alerts: a }));
      expect(r.assessment.liveLegs).toBe(1);
      expect(r.alerts[0]!.classification).toBe("unclassified");
      expect(r.status).toBe("partially-unknown");
      expect(r.replannedFrom).toBeNull();
      expect(r.explanation).toContain(`unclassified effect ${effect} — may be disruptive, read the text`);
      expect(r.explanation).toContain("1 operator notice(s) on a line or stop of this journey publish no usable effect, so whether they affect your trip is unknown (read below)");
    }
  });

  it("a non-live alert feed is stated as a caveat for that operator", async () => {
    const store = network();
    const a = snap<RtAlert>("alerts", "no-data", [], "fetch-failed");
    const r = await checkJourney(journey, deps(store, [{ tripId: "SR_SLOW", delays: [{ stopSequence: 10, arrivalDelay: 0, departureDelay: 0 }, { stopSequence: 20, arrivalDelay: 0, departureDelay: 0 }] }], { alerts: a }));
    // Review cycle 2 (#5): stricter — unchecked alerts mean the journey is not fully verified (was: no-disruption-found).
    expect(r.status).toBe("partially-unknown");
    expect(r.explanation).toContain("Alerts could not be checked for synthetic-rail, so the journey as a whole is NOT verified.");
    expect(r.explanation).toContain("Alerts could not be checked for synthetic-rail: fetch-failed — Synthetic feed unavailable.");
  });

  it("coordinate endpoints of a supplied itinerary are reused only with location consent", async () => {
    const store = network();
    const res = await new CsaPlanner(store, TEST_REGION).plan({
      from: { kind: "coord", lat: 41.002, lon: 2.17 },
      to: { kind: "coord", lat: 41.052, lon: 2.17 },
      date: DATE,
      departSeconds: hm("08:00"),
    });
    const itinerary = res.itineraries.find((i) => trips(i.legs)[0] === "SR_SLOW")!;
    expect(itinerary.legs[0]).toMatchObject({ mode: "walk", from: { kind: "coord" } });
    const canceled = [{ tripId: "SR_SLOW", canceled: true }];

    const noConsent = await checkJourney({ itinerary }, deps(store, canceled));
    expect(noConsent.replannedFrom!.place).toEqual({ kind: "stop", stopId: "SR_A" });
    expect(noConsent.replannedFrom!.reason).toContain("origin coordinates in the supplied itinerary were not reused without location consent");
    expect(noConsent.explanation).toContain("destination coordinates in the supplied itinerary were not reused without location consent; used stop SR_B");
    expect(noConsent.alternative!.itinerary.legs.at(-1)).not.toMatchObject({ to: { kind: "coord" } });

    const consent = await checkJourney({ itinerary }, deps(store, canceled, { locationConsent: true }));
    expect(consent.replannedFrom!.place).toEqual({ kind: "coord", lat: 41.002, lon: 2.17 });
    expect(consent.replannedFrom!.reason).not.toContain("location consent");
  });
});

describe("checkJourney (synthetic) — review cycle 2", () => {
  const onTime = (seqs: number[]) => [{ tripId: "SR_SLOW", delays: seqs.map((stopSequence) => ({ stopSequence, arrivalDelay: 0, departureDelay: 0 })) }];

  it("#3 a carried-forward on-time leg is an estimate, never 'live-verified'", async () => {
    const r = await checkJourney(journey, deps(network(), onTime([10])));
    expect(r.status).toBe("no-disruption-found");
    expect(r.explanation).not.toContain("live-verified");
    expect(r.explanation).toContain("some times are estimates, not exact predictions, so they are not verified");
    expect(r.explanation).toContain("estimate: arrival carried-forward-from-earlier-stop");
    // Exact predictions on both ends keep the verified wording.
    const exact = await checkJourney(journey, deps(network(), onTime([10, 20])));
    expect(exact.explanation).toContain("No disruption found; every leg is live-verified");
  });

  it("#8 an alert with an empty effect is unclassified → partially-unknown (H1: never at-risk on its own, never all clear)", async () => {
    const a = snap<RtAlert>("alerts", "live", [alert({ effect: "", header: { en: "SYNTHETIC: notice" } })]);
    const r = await checkJourney(journey, deps(network(), onTime([10, 20]), { alerts: a }));
    expect(r.alerts[0]!.classification).toBe("unclassified");
    expect(r.status).toBe("partially-unknown");
    expect(r.replannedFrom).toBeNull();
    expect(r.explanation).toContain("unclassified effect none — may be disruptive, read the text");
  });

  it("#8 the time comparison says it relies on estimates only when it does", async () => {
    const late = (seqs: number[]) => [{ tripId: "SR_SLOW", delays: seqs.map((stopSequence) => ({ stopSequence, arrivalDelay: 360, departureDelay: 360 })) }];
    const est = await checkChosen(deps(network(), late([10])));
    expect(est.status).toBe("at-risk");
    expect(est.explanation).toMatch(/later than staying on the delayed journey|earlier than staying on the delayed journey/);
    expect(est.explanation).toContain("These time differences rely on estimated live times");
    const exact = await checkChosen(deps(network(), late([10, 20])));
    expect(exact.explanation).toMatch(/than staying on the delayed journey/);
    expect(exact.explanation).not.toContain("rely on estimated live times");
  });

  it("SIGNIFICANT_DELAY_SECONDS boundary (SYNTHETIC delays): 299 s is reported but not at-risk; 300 s is at-risk and re-planned", async () => {
    expect(SIGNIFICANT_DELAY_SECONDS).toBe(300);
    const late = (s: number) => [{ tripId: "SR_SLOW", delays: [10, 20].map((stopSequence) => ({ stopSequence, arrivalDelay: s, departureDelay: s })) }];
    const under = await checkChosen(deps(network(), late(299)));
    expect(under.assessment.legs.map((l) => [l.status, l.arrivalDelaySeconds])).toEqual([["delayed", 299]]);
    expect(under.status).toBe("no-disruption-found");
    expect(under.replannedFrom).toBeNull();
    expect(under.alternative).toBeNull();
    expect(under.explanation).toContain("(delayed;");
    const at = await checkChosen(deps(network(), late(300)));
    expect(at.assessment.legs.map((l) => [l.status, l.arrivalDelaySeconds])).toEqual([["delayed", 300]]);
    expect(at.status).toBe("at-risk");
    expect(at.replannedFrom).not.toBeNull();
    expect(at.alternative).not.toBeNull();
    expect(at.explanation).toContain("Affected: CHEAP (synthetic-rail) 08:12");
  });

  it("#7 when the planned journey is still best there is no 'Why this alternative'", async () => {
    // H1: a known disruptive effect drives the at-risk re-plan (an effect-less notice no longer does).
    const a = snap<RtAlert>("alerts", "live", [alert({ effect: "SIGNIFICANT_DELAYS", header: { en: "SYNTHETIC: works" } })]);
    const r = await checkJourney(journey, deps(network(), onTime([10, 20]), { alerts: a }));
    expect(r.status).toBe("at-risk");
    // Every leg live: "with the live data available", and the live share is stated.
    expect(r.explanation).toContain("Best option with the live data available is still the planned journey, now arriving 08:33");
    expect(r.explanation).toContain("every leg has live data");
    expect(r.explanation).not.toContain("Why this alternative");
    // M1 (review): the re-plan ignores alerts, so keeping the alerted journey is not presented as safe.
    expect(r.replannedFrom!.reason).toContain("Re-planning applies live trip updates only; service alerts (closures, detours) are not taken into account.");
    expect(r.explanation).toContain("The alert above still names this journey, so keeping it is NOT confirmed safe");
    expect(r.explanation).not.toContain("current conditions");
  });

  it("M1 (review): no live leg + an alert → the unchanged journey's times are called SCHEDULED, never 'now arriving'", async () => {
    // H1: a known disruptive effect drives the at-risk re-plan (an effect-less notice no longer does).
    const a = snap<RtAlert>("alerts", "live", [alert({ effect: "MODIFIED_SERVICE", header: { en: "SYNTHETIC: Enllaç tancat" } })]);
    const r = await checkJourney(journey, deps(network(), [], { alerts: a }));
    expect(r.status).toBe("at-risk");
    expect(trips(r.alternative!.itinerary.legs)).toEqual(trips(r.original.legs));
    expect(r.explanation).toContain("Re-planning found nothing better than the planned journey; no leg of it has live data, so its times are SCHEDULED (timetable), not current conditions: scheduled arrival 08:33.");
    expect(r.explanation).not.toMatch(/now arriving|Best option under current conditions/);
    expect(r.explanation).toContain("keeping it is NOT confirmed safe");
  });

  it("M1 (review): an alternative chosen without alerts says so and says which of its times are scheduled", async () => {
    const a = snap<RtAlert>("alerts", "live", [alert({ effect: "OTHER_EFFECT", header: { en: "SYNTHETIC: notice" } })]);
    const d = deps(network(), [{ tripId: "SR_SLOW", canceled: true }], { alerts: a });
    const r = await checkChosen(d);
    expect(r.status).toBe("disrupted");
    expect(trips(r.alternative!.itinerary.legs)).not.toEqual(["SR_SLOW"]);
    expect(r.explanation).toMatch(/Alternative: .*\((no leg of it has live data, so its times are SCHEDULED \(timetable\), not current conditions|\d\/\d legs have live data; the other legs' times are scheduled|every leg has live data)\)\./);
    expect(r.explanation).toContain("The alternative was not chosen to avoid the alert above; check the alert text against it.");
  });

  it("M4 (review): a selector naming a line AND a stop matches only a leg of that line at that stop", async () => {
    const at = (routeId: string, stopId: string) =>
      alert({ entityId: `${routeId}@${stopId}`, effect: "DETOUR", header: { en: `SYNTHETIC: ${routeId} at ${stopId}` }, informedEntities: [{ ...alert({}).informedEntities[0]!, routeId, rtRouteId: routeId, stopId, rtStopId: stopId }] });
    // Another line at the journey's boarding stop: not this journey's leg → no match.
    const other = await checkJourney(journey, deps(network(), [{ tripId: "SR_SLOW", delays: [{ stopSequence: 10, arrivalDelay: 0, departureDelay: 0 }, { stopSequence: 20, arrivalDelay: 0, departureDelay: 0 }] }], { alerts: snap<RtAlert>("alerts", "live", [at("SR_EXP", "SR_A")]) }));
    expect(other.alerts).toEqual([]);
    expect(other.status).toBe("no-disruption-found");
    // The journey's own line at its boarding stop: matches, labelled with both.
    const own = await checkJourney(journey, deps(network(), [{ tripId: "SR_SLOW", delays: [{ stopSequence: 10, arrivalDelay: 0, departureDelay: 0 }, { stopSequence: 20, arrivalDelay: 0, departureDelay: 0 }] }], { alerts: snap<RtAlert>("alerts", "live", [at("SR_CHEAP", "SR_A")]) }));
    expect(own.alerts.map((x) => x.matches)).toEqual([["route SR_CHEAP at stop SR_A"]]);
    expect(own.status).toBe("at-risk");
  });

  it("#7 the same notice under several entity ids is listed once, with every match", async () => {
    const stopEntity = { ...alert({}).informedEntities[0]!, routeId: null, rtRouteId: null, stopId: "SR_A", rtStopId: "SR_A" };
    const a = snap<RtAlert>("alerts", "live", [
      alert({ entityId: "n1", header: { en: "SYNTHETIC: works" } }),
      alert({ entityId: "n2", header: { en: "SYNTHETIC: works" }, informedEntities: [stopEntity] }),
    ]);
    const r = await checkJourney(journey, deps(network(), onTime([10, 20]), { alerts: a }));
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0]!.matches).toEqual(["route SR_CHEAP", "stop SR_A"]);
    expect(r.explanation.match(/SYNTHETIC: works/g)).toHaveLength(1);
  });

  it("#4 a region without fare data still checks and re-plans; fares are reported unknown", async () => {
    // Without fares the ranking is by time: the planned journey is SR_FAST.
    const d = { ...deps(network(), [{ tripId: "SR_FAST", canceled: true }]), fareEngine: null };
    const r = await checkChosen(d);
    expect(trips(r.original.legs)).toEqual(["SR_FAST"]);
    expect(r.status).toBe("disrupted");
    expect(r.alternative!.fare).toMatchObject({ status: "unknown", reason: "region has no fare data", reference: null });
    expect(r.explanation).toContain("Fare comparison unavailable: region has no fare data.");
  });

  it("#1 an expired timetable is said, and 'no journey' at an expired end is NOT 'no service'", async () => {
    const expired = () => [{ operatorId: OP, name: "Synthetic Rail", lastServiceDate: "20261210" }];
    const ok = await checkJourney(journey, { ...deps(network(), onTime([10, 20])), expiredTimetables: expired });
    expect(ok.explanation).toContain(`The loaded timetable does not cover ${DATE} for: Synthetic Rail (ends 20261210).`);
    const later = { ...journey, date: "20261215" };
    await expect(checkJourney(later, { ...deps(network(), []), expiredTimetables: expired })).rejects.toMatchObject({
      code: "timetable-expired",
      message: expect.stringContaining("the timetable has expired. This is NOT evidence that there is no service."),
    });
    await expect(checkJourney(later, deps(network(), []))).rejects.toMatchObject({ code: "no-journey" });
  });

  it("a line-level expiry is said only when the journey rides that line (regression of the per-line horizon)", async () => {
    const base = await checkJourney(journey, deps(network(), onTime([10, 20])));
    const leg = base.original.legs.find((l) => l.mode === "transit")!;
    const line = (leg as { routeShortName: string | null; routeId: string }).routeShortName || (leg as { routeId: string }).routeId;
    const partial = (routes: string[]) => () => [{ operatorId: OP, name: "Synthetic Rail", lastServiceDate: "20261210", routes }];
    const other = await checkJourney(journey, { ...deps(network(), onTime([10, 20])), expiredTimetables: partial(["ZZ9"]) });
    expect(other.explanation).not.toContain("does not cover");
    const own = await checkJourney(journey, { ...deps(network(), onTime([10, 20])), expiredTimetables: partial([line]) });
    expect(own.explanation).toContain(`Synthetic Rail lines ${line} (timetable ends 20261210; other lines of this operator continue)`);
  });
});

describe("checkJourney (synthetic) — N1 + M4: station-level and trip-specific alerts", () => {
  // SYNTHETIC: station SR_STA with platforms SR_A1 / SR_A2 (static parent_station), like FGC_PE / FGC_PE3.
  // SR_T1 (planned, from SR_A1) and SR_T2 (same line, from SR_A2) both run SR_CHEAP. All ids invented.
  const stationNet = () =>
    new FakeNetwork()
      .stop("SR_STA", 41, 2.17, { station: true })
      .stop("SR_A1", 41, 2.17, { parent: "SR_STA" })
      .stop("SR_A2", 41, 2.17, { parent: "SR_STA" })
      .stop("SR_B", 41.2, 2.17)
      .trip("SR_T1", "SR_CHEAP", [["SR_A1", "08:12", "08:12"], ["SR_B", "08:33"]])
      .trip("SR_T2", "SR_CHEAP", [["SR_A2", "08:40", "08:40"], ["SR_B", "09:01"]])
      .build();
  const fromA1 = { ...journey, from: { kind: "stop" as const, stopId: "SR_A1" } };
  const t1OnTime = [{ tripId: "SR_T1", delays: [10, 20].map((stopSequence) => ({ stopSequence, arrivalDelay: 0, departureDelay: 0 })) }];
  const ie = (o: Partial<RtAlert["informedEntities"][number]>): RtAlert["informedEntities"][number] => ({
    agencyId: null, rtRouteId: null, routeId: null, rtStopId: null, stopId: null, rtTripId: null, tripId: null, startDate: null, resolved: true, ...o,
  });
  const run = (effect: string, entity: RtAlert["informedEntities"][number], live = true) =>
    checkJourney(
      fromA1,
      deps(stationNet(), live ? t1OnTime : [], {
        alerts: snap<RtAlert>("alerts", "live", [alert({ entityId: "syn", effect, header: { en: "SYNTHETIC notice" }, informedEntities: [entity] })]),
        liveOverlay: live,
      }),
    );

  it("planned journey rides SR_T1 from platform SR_A1 (sanity)", async () => {
    const r = await run("UNKNOWN_EFFECT", ie({ stopId: "SR_ELSEWHERE", rtStopId: "SR_ELSEWHERE" }));
    expect(trips(r.original.legs)).toEqual(["SR_T1"]);
    expect(r.alerts).toEqual([]);
    expect(r.status).toBe("no-disruption-found");
  });

  it("rules 1 + 6: a station alert without a trip matches the platform leg through parent_station (stop alone, and line AND station)", async () => {
    const stop = await run("DETOUR", ie({ stopId: "SR_STA", rtStopId: "SR_STA" }));
    expect(stop.alerts.map((a) => [a.matches, a.appliesTo, a.classification])).toEqual([[["station SR_STA (platform SR_A1)"], "line-or-stop", "disruptive"]]);
    expect(stop.status).toBe("at-risk");
    const line = await run("UNKNOWN_EFFECT", ie({ routeId: "SR_CHEAP", rtRouteId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }));
    expect(line.alerts.map((a) => [a.matches, a.appliesTo])).toEqual([[["route SR_CHEAP at station SR_STA (platform SR_A1)"], "line-or-stop"]]);
    expect(line.status).toBe("partially-unknown"); // H1: unclassified line/station alert → impact unknown, never at-risk on its own
    expect(line.alerts.map((a) => a.classification)).toEqual(["unclassified"]);
    // A sibling platform is not the leg's stop.
    const sibling = await run("DETOUR", ie({ stopId: "SR_A2", rtStopId: "SR_A2" }));
    expect(sibling.alerts).toEqual([]);
  });

  it("rules 2 + 3: a trip-specific alert for another train of the same line at the same station does not touch the journey", async () => {
    for (const effect of ["NO_SERVICE", "UNKNOWN_EFFECT"]) {
      const r = await run(effect, ie({ rtTripId: "SR_T2", tripId: "SR_T2", startDate: DATE, routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }));
      expect(r.alerts).toEqual([]);
      expect(r.status).toBe("no-disruption-found");
    }
    const tripOnly = await run("NO_SERVICE", ie({ rtTripId: "SR_T2", tripId: "SR_T2", startDate: DATE, routeId: "SR_CHEAP" }));
    expect(tripOnly.alerts).toEqual([]);
  });

  it("rule 4: a trip-specific alert for the journey's own train with a known disruptive effect → at-risk", async () => {
    const r = await run("NO_SERVICE", ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate: DATE, routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }));
    expect(r.alerts.map((a) => [a.matches, a.appliesTo, a.classification])).toEqual([[["trip SR_T1 at station SR_STA (platform SR_A1)"], "trip", "disruptive"]]);
    expect(r.status).toBe("at-risk");
    expect(r.replannedFrom).not.toBeNull();
    const tripOnly = await run("REDUCED_SERVICE", ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate: DATE, routeId: "SR_CHEAP" }));
    expect(tripOnly.alerts.map((a) => a.matches)).toEqual([["trip SR_T1"]]);
    expect(tripOnly.status).toBe("at-risk");
  });

  it("rule 5: the journey's own train with an UNKNOWN / OTHER / empty effect → partially-unknown (live leg on time), never at-risk, no re-plan", async () => {
    for (const effect of ["UNKNOWN_EFFECT", "OTHER_EFFECT", ""]) {
      const r = await run(effect, ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate: DATE, routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }));
      expect(r.assessment.liveLegs).toBe(1);
      expect(r.alerts.map((a) => [a.appliesTo, a.classification])).toEqual([["trip", "unclassified"]]);
      expect(r.status).toBe("partially-unknown");
      expect(r.replannedFrom).toBeNull();
      // H1 follow-up: a notice for the own train is not "no disruption found"; the trip data is stated as such.
      expect(r.explanation).not.toContain("No disruption found");
      expect(r.explanation).toContain("The live trip data shows no cancellation, missed connection or delay of 5 min or more on the live-verified legs");
      expect(r.explanation).toContain("1 operator notice(s) for your specific train: no effect published, so the impact is unknown");
      expect(r.explanation).toContain("applies to your train only");
    }
    // An informational effect for the own train changes nothing.
    const info = await run("ACCESSIBILITY_ISSUE", ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate: DATE, routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }));
    expect(info.status).toBe("no-disruption-found");
  });

  it("rule 5 without any live leg: partially-unknown (the alert is live evidence of unknown impact), not cannot-assess and not at-risk", async () => {
    const r = await run("UNKNOWN_EFFECT", ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate: DATE, routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }), false);
    expect(r.assessment.liveLegs).toBe(0);
    expect(r.status).toBe("partially-unknown");
    expect(r.explanation).toContain("No leg has live trip data, so no leg is verified. 1 leg could not be checked (no live data); 1 operator notice(s) for your specific train");
  });

  it("rule 7: a trip selector whose trip is not in the timetable is NOT widened to the station or line; kept, labelled and explained", async () => {
    const ghost = ie({ rtTripId: "GHOST_9", tripId: null, rtRouteId: "SR_CHEAP", routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA", resolved: false });
    const r = await run("NO_SERVICE", ghost);
    expect(r.alerts.map((a) => [a.matches, a.appliesTo, a.classification])).toEqual([[["train GHOST_9 (not found in the timetable) at station SR_STA (platform SR_A1)"], "unresolved-trip", "unclassified"]]);
    expect(r.status).toBe("partially-unknown");
    expect(r.explanation).toContain("1 operator notice(s) naming a train that could not be identified (not in the timetable, or no service date to tell its run apart), at a stop or on a line of this journey");
    expect(r.explanation).toContain("it may or may not be yours (not applied to the whole stop or line)");
    // The same selector without its trip WOULD be a line-at-station alert (at-risk): the trip is what limits it.
    const widened = await run("NO_SERVICE", { ...ghost, rtTripId: null, resolved: true });
    expect(widened.status).toBe("at-risk");
    // Elsewhere (stop and line not on the journey): not reported at all.
    const away = await run("NO_SERVICE", { ...ghost, routeId: "SR_EXP", rtRouteId: "SR_EXP", stopId: "SR_ELSEWHERE", rtStopId: "SR_ELSEWHERE" });
    expect(away.alerts).toEqual([]);
  });

  it("an unknown train naming NO stop and NO line (SYNTHETIC): kept as undetermined, never widened, never at-risk", async () => {
    const scopeless = ie({ rtTripId: "GHOST_0", tripId: null, startDate: DATE, resolved: false });
    const label = "train GHOST_0 (not found in the timetable; the alert names no stop or line, so whether it concerns this journey cannot be determined)";
    for (const live of [true, false]) {
      for (const effect of ["NO_SERVICE", "UNKNOWN_EFFECT"]) {
        const r = await run(effect, scopeless, live);
        expect(r.alerts.map((a) => [a.matches, a.appliesTo, a.classification])).toEqual([[[label], "undetermined", "unclassified"]]);
        expect(r.status).toBe("partially-unknown");
        expect(r.replannedFrom).toBeNull();
        expect(r.explanation).toContain("1 operator notice(s) naming a train not found in the timetable and no stop or line, so whether they concern this journey cannot be determined");
        expect(r.explanation).toContain("whether it concerns this journey cannot be determined (not applied to any stop or line)");
      }
    }
    // Informational: still listed, no effect on the status.
    const info = await run("ACCESSIBILITY_ISSUE", scopeless);
    expect(info.alerts.map((a) => a.appliesTo)).toEqual(["undetermined"]);
    expect(info.status).toBe("no-disruption-found");
  });

  it("service date: the same trip id on ANOTHER service date is another train — no match, even when disruptive", async () => {
    for (const effect of ["NO_SERVICE", "UNKNOWN_EFFECT"]) {
      const r = await run(effect, ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate: "20261210", routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }));
      expect(r.alerts).toEqual([]);
      expect(r.status).toBe("no-disruption-found");
    }
  });

  it("service date: a selector without a (valid) date is never a confident match — uncertain, not at-risk, not widened", async () => {
    for (const startDate of [null, "2026-12-11"]) {
      const r = await run("NO_SERVICE", ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate, routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" }));
      expect(r.alerts.map((a) => [a.matches, a.appliesTo, a.classification])).toEqual([
        [["trip SR_T1 at station SR_STA (platform SR_A1), run not identified (the alert gives no service date): may or may not be your train"], "unresolved-trip", "unclassified"],
      ]);
      expect(r.status).toBe("partially-unknown");
      expect(r.replannedFrom).toBeNull();
      expect(r.explanation).toContain("naming a train that could not be identified (not in the timetable, or no service date to tell its run apart)");
    }
  });

  it("service date: a supplied itinerary whose leg has no (valid) service date gets no confident trip match", async () => {
    const planned = await run("UNKNOWN_EFFECT", ie({ stopId: "SR_ELSEWHERE", rtStopId: "SR_ELSEWHERE" }));
    const dated = ie({ rtTripId: "SR_T1", tripId: "SR_T1", startDate: DATE, routeId: "SR_CHEAP", stopId: "SR_STA", rtStopId: "SR_STA" });
    for (const serviceDate of [undefined, "11/12/2026"]) {
      const itinerary = structuredClone(planned.original);
      const leg = itinerary.legs.find((l) => l.mode === "transit") as Omit<TransitLeg, "serviceDate"> & { serviceDate?: string };
      if (serviceDate === undefined) delete leg.serviceDate;
      else leg.serviceDate = serviceDate;
      const r = await checkJourney(
        { itinerary },
        deps(stationNet(), t1OnTime, { alerts: snap<RtAlert>("alerts", "live", [alert({ entityId: "syn", effect: "NO_SERVICE", header: { en: "SYNTHETIC notice" }, informedEntities: [dated] })]) }),
      );
      expect(r.alerts.map((a) => [a.matches, a.appliesTo, a.classification])).toEqual([
        [["trip SR_T1 at station SR_STA (platform SR_A1), run not identified (the journey leg has no service date): may or may not be your train"], "unresolved-trip", "unclassified"],
      ]);
      expect(r.status).not.toBe("at-risk");
    }
  });
});

describe("checkJourney (synthetic) — DST: 'now' in SERVICE seconds (review cycle 2, #9)", () => {
  const dstNet = (date: string, dep: [string, string], dep2: [string, string]) =>
    new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .trip("SR_X", "SR_CHEAP", [["SR_A", dep[0], dep[0]], ["SR_B", dep[1]]], date)
      .trip("SR_Y", "SR_CHEAP", [["SR_A", dep2[0], dep2[0]], ["SR_B", dep2[1]]], date)
      .build();
  const at = (store: FakeStore, date: string, nowUtcMs: number) => ({
    ...deps(store, [{ tripId: "SR_X", serviceDate: date, canceled: true }]),
    now: () => nowUtcMs,
  });

  it("spring forward (2027-03-28, 00:30 CET wall clock) re-plans from service time 01:30", async () => {
    const store = dstNet("20270328", ["01:40", "02:00"], ["01:50", "02:10"]);
    const d = at(store, "20270328", Date.UTC(2027, 2, 27, 23, 30));
    const r = await checkChosen(d, { ...journey, date: "20270328", departSeconds: hm("01:30") });
    expect(r.status).toBe("disrupted");
    expect(r.replannedFrom).toMatchObject({ date: "20270328", departSeconds: hm("01:30") });
    expect(trips(r.alternative!.itinerary.legs)).toEqual(["SR_Y"]);
  });

  it("fall back (2027-10-31, 00:30 CEST wall clock) is still the previous service day, at 24:30", async () => {
    const store = dstNet("20271030", ["24:40", "25:00"], ["24:50", "25:10"]);
    const d = at(store, "20271030", Date.UTC(2027, 9, 30, 22, 30));
    const r = await checkChosen(d, { ...journey, date: "20271030", departSeconds: hm("24:30") });
    expect(r.status).toBe("disrupted");
    expect(r.replannedFrom).toMatchObject({ date: "20271030", departSeconds: hm("24:30") });
    expect(trips(r.alternative!.itinerary.legs)).toEqual(["SR_Y"]);
  });
});

describe("alertText", () => {
  it("falls back from an empty header to the description", () => {
    expect(alertText({ header: { es: "  " }, description: { es: "Obras en la línea" } })).toEqual({ text: "Obras en la línea", language: "es", description: null });
  });
  it("uses the record's own language order by default and the caller's preference when given", () => {
    const a = { header: { es: "Obras", ca: "Obres", en: "Works" }, description: {} };
    expect(alertText(a)).toEqual({ text: "Obras", language: "es", description: null });
    expect(alertText(a, ["en", "ca"])).toEqual({ text: "Works", language: "en", description: null });
    expect(alertText(a, ["fr"])).toEqual({ text: "Obras", language: "es", description: null });
  });
  it("adds the description when it says more than the header, in the header's language, without repeating it", () => {
    const desc = { es: "SINTÉTICO: andén 2 cerrado. Use el andén 1.", en: "SYNTHETIC: platform 2 closed. Use platform 1." };
    expect(alertText({ header: { es: "Obras", en: "Works" }, description: desc }, ["en"])).toEqual({ text: "Works", language: "en", description: desc.en });
    // Header language without a description in it: the preferred languages, then the record's order.
    expect(alertText({ header: { ca: "Obres" }, description: desc }, ["en"]).description).toBe(desc.en);
    // Same text (case, whitespace, final full stop aside): no description.
    expect(alertText({ header: { es: "Andén cerrado." }, description: { es: "  andén   CERRADO " } }).description).toBeNull();
    // Contained in the header: nothing new.
    expect(alertText({ header: { es: "Andén 2 cerrado por obras" }, description: { es: "andén 2 cerrado" } }).description).toBeNull();
    // Starts with the header: only the rest is kept.
    expect(alertText({ header: { es: "Andén 2 cerrado" }, description: { es: "Andén 2 cerrado. Use el andén 1 hasta el lunes." } }).description).toBe(
      "Use el andén 1 hasta el lunes.",
    );
  });
  it("quotes a description in full up to the limit; past it, cut at a word with a visible marker (never silently)", () => {
    expect(quoteDescription("  Línea\n\n desviada.  ")).toBe("Línea desviada.");
    const long = `${"SINTÉTICO palabra ".repeat(60)}Use la parada alternativa 123.`;
    expect(long.length).toBeGreaterThan(ALERT_DESCRIPTION_MAX_CHARS);
    const q = quoteDescription(long);
    const [kept, marker] = q.split("… ");
    expect(kept!.length).toBeLessThanOrEqual(ALERT_DESCRIPTION_MAX_CHARS);
    expect(long.startsWith(kept!)).toBe(true);
    expect(long[kept!.length]).toBe(" "); // cut at a word boundary
    expect(marker).toBe(`[description shortened here: ${long.trim().length} characters in full, see alerts[].description]`);
    // One unbroken token longer than the limit is cut at the limit.
    expect(quoteDescription("x".repeat(700)).startsWith(`${"x".repeat(ALERT_DESCRIPTION_MAX_CHARS)}… [description shortened`)).toBe(true);
  });
  it("lists two notices with the same header but different descriptions separately, each with its description", async () => {
    const store = network();
    const a = snap<RtAlert>("alerts", "live", [
      alert({ entityId: "SA_1", effect: "DETOUR", header: { es: "SINTÉTICO: desvío" }, description: { es: "Parada alternativa: Plaza A." } }),
      alert({ entityId: "SA_2", effect: "DETOUR", header: { es: "SINTÉTICO: desvío" }, description: { es: "Parada alternativa: Plaza B." } }),
      alert({ entityId: "SA_3", effect: "DETOUR", header: { es: "SINTÉTICO: desvío" }, description: { es: "Parada alternativa: Plaza B." } }),
    ]);
    const r = await checkJourney(journey, deps(store, [], { alerts: a }));
    expect(r.alerts.map((x) => [x.text, x.description])).toEqual([
      ["SINTÉTICO: desvío", "Parada alternativa: Plaza A."],
      ["SINTÉTICO: desvío", "Parada alternativa: Plaza B."],
    ]);
    expect(r.explanation).toContain("SINTÉTICO: desvío — Parada alternativa: Plaza A. [");
    expect(r.explanation).toContain("SINTÉTICO: desvío — Parada alternativa: Plaza B. [");
  });
  it("is used for the report (languages parameter honoured)", async () => {
    const store = network();
    const a = snap<RtAlert>("alerts", "live", [alert({ effect: "NO_SERVICE", header: {}, description: { es: "SINTÉTICO: sin servicio", en: "SYNTHETIC: no service" } })]);
    const r = await checkJourney(journey, deps(store, [], { alerts: a, languages: ["en"] }));
    expect(r.alerts[0]).toMatchObject({ text: "SYNTHETIC: no service", language: "en" });
  });
});

describe("L10 (review): an alert that names no line, stop or train is reported, never dropped", () => {
  const onTime = (seqs: number[]) => [{ tripId: "SR_SLOW", delays: seqs.map((stopSequence) => ({ stopSequence, arrivalDelay: 0, departureDelay: 0 })) }];

  it("a live NO_SERVICE notice with no selector: listed as undetermined, may be disruptive, journey partially-unknown (never at-risk on its own)", async () => {
    const strike = alert({ entityId: "network-wide", effect: "NO_SERVICE", header: { en: "SYNTHETIC: network-wide strike" }, informedEntities: [] });
    const r = await checkJourney(journey, deps(network(), onTime([10, 20]), { alerts: snap<RtAlert>("alerts", "live", [strike]) }));
    expect(r.alerts).toHaveLength(1);
    expect(r.alerts[0]).toMatchObject({ entityId: "network-wide", appliesTo: "undetermined", classification: "unclassified" });
    expect(r.status).toBe("partially-unknown");
    expect(r.explanation).toContain("SYNTHETIC: network-wide strike");
    expect(r.explanation).toMatch(/names no line, stop or train/);
    expect(r.explanation).not.toMatch(/naming a train not found/);
    expect(r.explanation).not.toContain("No disruption found");
  });

  it("round 2: a notice whose only selector names the agency (the GTFS-RT way to say 'whole network') is handled the same", async () => {
    const strike = alert({ entityId: "agency-wide", effect: "NO_SERVICE", header: { en: "SYNTHETIC: agency-wide strike" }, informedEntities: [{ ...alert({}).informedEntities[0]!, agencyId: "SR", rtRouteId: null, routeId: null }] });
    const r = await checkJourney(journey, deps(network(), onTime([10, 20]), { alerts: snap<RtAlert>("alerts", "live", [strike]) }));
    expect(r.alerts.map((a) => [a.entityId, a.appliesTo])).toEqual([["agency-wide", "undetermined"]]);
    expect(r.status).toBe("partially-unknown");
    expect(r.explanation).toMatch(/names no line, stop or train/);
    expect(r.explanation).not.toContain("No disruption found");
  });

  it("negative case: a notice naming another line stays unmatched; the journey's own line still matches as before", async () => {
    const other = alert({ entityId: "other", effect: "NO_SERVICE", header: { en: "SYNTHETIC: other line" }, informedEntities: [{ ...alert({}).informedEntities[0]!, routeId: "SR_NOT_HERE", rtRouteId: "SR_NOT_HERE" }] });
    const r = await checkJourney(journey, deps(network(), onTime([10, 20]), { alerts: snap<RtAlert>("alerts", "live", [other]) }));
    expect(r.alerts).toEqual([]);
    expect(r.status).toBe("no-disruption-found");
  });
});

describe("L14 (review): an operator only the alternative uses gets the same 'alerts not checked' caveat", () => {
  // SYNTHETIC: synthetic-bus has two scoped alert feeds (lines SB_X*, SB_Y*); SB_Z is covered by neither.
  const busFeeds = (["SB_X", "SB_Y"] as const).map((p) => ({ id: `bus-alerts-${p}`, kind: "alerts", operatorId: "synthetic-bus", entityScopes: { [p]: { routeIdPrefixes: [p], stopIdPrefixes: [p] } } }));
  const withBus = (route: string) =>
    new FakeNetwork()
      .stop("SR_A")
      .stop("SR_B")
      .trip("SR_SLOW", "SR_CHEAP", [["SR_A", "08:12", "08:12"], ["SR_B", "08:33"]])
      .trip("SB_ALT", route, [["SR_A", "08:15", "08:15"], ["SR_B", "08:40"]])
      .build();
  const run = async (route: string) => {
    const d0 = deps(withBus(route), [{ tripId: "SR_SLOW", canceled: true }]);
    const d = { ...d0, region: { ...TEST_REGION, realtimeFeeds: busFeeds } as unknown as CheckDeps["region"], fareEngine: stubFareEngine({ SR_CHEAP: 100, [route]: 100 }) };
    return checkChosen(d);
  };
  const caveat = /Alerts could not be checked for synthetic-bus: none of its alert feeds covers the alternative's legs\./;

  it("alternative on a line no alert feed covers → caveat names the operator (was: silent)", async () => {
    const r = await run("SB_Z1");
    expect(r.status).toBe("disrupted");
    expect(trips(r.alternative!.itinerary.legs)).toEqual(["SB_ALT"]);
    expect(r.explanation).toMatch(caveat);
  });
  it("negative: alternative on a line a feed covers → no such caveat", async () => {
    const r = await run("SB_X1");
    expect(trips(r.alternative!.itinerary.legs)).toEqual(["SB_ALT"]);
    expect(r.explanation).not.toMatch(/none of its alert feeds covers/);
  });
});
