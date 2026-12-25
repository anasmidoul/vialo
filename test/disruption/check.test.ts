/**
 * checkJourney on the REAL fixture slice (20261211) with REAL recorded Renfe/FGC GTFS-RT payloads
 * served by fakeFetch, clock at the Renfe recording time + 30 s (~21:45 local). The slice resolves
 * below the 90 % floor, so (as in test/realtime) the floor is lowered by config to 50 %.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import { checkJourney, type CheckDeps } from "../../src/disruption/check.js";
import { FareEngine } from "../../src/fares/index.js";
import { planAndCompare } from "../../src/journey/compare.js";
import type { TransitLeg } from "../../src/journey/types.js";
import { RealtimeService } from "../../src/realtime/service.js";
import type { RegionConfig } from "../../src/config/types.js";
import { catalonia } from "../../src/regions/catalonia.js";
import type { StaticStore } from "../../src/store/types.js";
import { buildRenfeFixtureStore, SLICE_DATE } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

const relaxed = {
  ...catalonia,
  operators: catalonia.operators.map((o) => (o.resolution ? { ...o, resolution: { ...o.resolution, minResolutionRate: 0.5 } } : o)),
};
const stop = (stopId: string) => ({ kind: "stop" as const, stopId });
const hms = (h: number, m: number) => h * 3600 + m * 60;
let store: StaticStore;
let fareEngine: FareEngine;

function deps(nowS = RENFE_TU_TS + 30, offline = false, renfeAlerts?: Uint8Array, rtRegion: RegionConfig = relaxed): CheckDeps {
  const now = () => nowS * 1000;
  const base = fakeFetch().fetch;
  const fetch = (async (input: string | URL | Request) =>
    renfeAlerts && String(input) === "https://gtfsrt.renfe.com/alerts.pb"
      ? new Response(renfeAlerts, { status: 200, headers: { "content-type": "application/octet-stream" } })
      : base(input)) as typeof globalThis.fetch;
  return {
    store,
    region: catalonia,
    fareEngine,
    realtime: new RealtimeService(rtRegion, store, { fetch, env: {}, now, offline }),
    riderCategoryIds: null,
    now,
  };
}
const trips = (legs: Array<{ mode: string }>) => legs.filter((l): l is TransitLeg => l.mode === "transit").map((l) => l.tripId);

beforeAll(async () => {
  store = (await buildRenfeFixtureStore()).store;
  fareEngine = new FareEngine(store.fareTables(), catalonia.fares!);
}, 120_000);

describe("checkJourney (real slice + recorded real-time)", () => {
  const canceledTrip = { from: stop("ROD_71708"), to: stop("ROD_79004"), date: SLICE_DATE, departSeconds: hms(21, 46) };

  const lateR2 = { from: stop("ROD_71801"), to: stop("ROD_71708"), date: SLICE_DATE, departSeconds: hms(21, 40) };

  it("14-min-late R2 (chosen from the timetable) → at-risk, recommends the later but faster ROD_5144V28558R2", async () => {
    const d = deps();
    const timetable = await planAndCompare(lateR2, d);
    const r = await checkJourney({ itinerary: timetable.alternatives[timetable.recommended!]!.itinerary }, d);
    expect(trips(r.original.legs)).toEqual(["ROD_5144V28389R2"]);
    expect(r.status).toBe("at-risk");
    expect(r.assessment.legs[0]).toMatchObject({ status: "delayed", arrivalDelaySeconds: 840 });
    expect(trips(r.alternative!.itinerary.legs)).toEqual(["ROD_5144V28558R2"]);
    expect(r.explanation).toContain("Running 14 min late");
    expect(r.explanation).toContain("3 min earlier than staying on the delayed journey");
    // The feed reports this delay at an earlier stop only: it is an ESTIMATE, labelled as such.
    expect(r.assessment.legs[0]).toMatchObject({ reason: "live-estimate", arrivalEstimate: "carried-forward-from-earlier-stop" });
    expect(r.explanation).toContain("Running 14 min late (estimate, not an exact prediction");
    expect(r.alternative!.itinerary.legs[0]).toMatchObject({ realtime: { departureEstimate: "carried-forward-from-earlier-stop", arrivalEstimate: "carried-forward-from-earlier-stop" } });
    expect(r.alternative!.summary).toContain("(1 estimated, not exact)");
    expect(r.explanation).toContain("These time differences rely on estimated live times");
  });

  it("from/to: checks the journey plan_journey recommends with the same live data (the faster R2), not the timetable's late one", async () => {
    const d = deps();
    const live = await planAndCompare({ ...lateR2, overlay: await d.realtime.buildOverlay(), applyRealtime: true }, d);
    const r = await checkJourney(lateR2, d);
    expect(trips(live.alternatives[live.recommended!]!.itinerary.legs)).toEqual(["ROD_5144V28558R2"]);
    expect(trips(r.original.legs)).toEqual(["ROD_5144V28558R2"]);
    expect(r.status).not.toBe("disrupted");
    expect(r.explanation).toContain("Checked journey: the one plan_journey recommends for this origin, destination and time with the same live data.");
  });

  it("stale feeds (clock 2 h after recording) → no live claims", async () => {
    const r = await checkJourney(canceledTrip, deps(RENFE_TU_TS + 7200));
    expect(r.status).toBe("cannot-assess");
    expect(r.assessment.liveLegs).toBe(0);
    expect(r.provenance.find((p) => p.kind === "trip-updates")).toMatchObject({ coverage: "scheduled-only", reason: "stale-feed" });
  });

  it("offline → no-data, cannot-assess", async () => {
    const r = await checkJourney(canceledTrip, deps(RENFE_TU_TS + 30, true));
    expect(r.status).toBe("cannot-assess");
    const renfe = r.provenance.filter((p) => p.operatorId === "renfe-rodalies");
    expect(renfe.map((p) => p.kind).sort()).toEqual(["alerts", "trip-updates"]);
    expect(renfe.every((p) => p.coverage === "no-data" && p.reason === "offline")).toBe(true);
    expect(r.provenance.every((p) => p.coverage !== "live")).toBe(true);
  });

  it("accepts a JSON round-tripped itinerary from planAndCompare", async () => {
    const d = deps();
    const planned = await planAndCompare(canceledTrip, d);
    const itinerary = JSON.parse(JSON.stringify(planned.alternatives[planned.recommended!]!.itinerary));
    const r = await checkJourney({ itinerary }, d);
    expect(r.status).toBe("disrupted");
    expect(r.alternative).not.toBeNull();
  });

  it("real catalonia config (90 % floor) on the slice → cannot-assess, reason low-resolution-rate", async () => {
    const r = await checkJourney(canceledTrip, deps(RENFE_TU_TS + 30, false, undefined, catalonia));
    expect(r.status).toBe("cannot-assess");
    expect(r.assessment.legs.map((l) => [l.status, l.reason])).toEqual([["scheduled-only", "low-resolution-rate"]]);
    expect(r.provenance.filter((p) => p.operatorId === "renfe-rodalies").map((p) => [p.kind, p.coverage, p.reason])).toEqual([
      ["trip-updates", "scheduled-only", "low-resolution-rate"],
      ["alerts", "scheduled-only", "low-resolution-rate"],
    ]);
    expect(r.explanation).toContain("Alerts could not be checked for renfe-rodalies: low-resolution-rate");
  });

  describe("REAL recorded Renfe alerts (UNKNOWN_EFFECT, text only in the description), floor 20 %", () => {
    // Review cycle 2 (#2): live unclassified alerts on a journey with no live leg are live evidence (never cannot-assess).
    // H1 (release audit): an effect-less notice is evidence of UNKNOWN impact → partially-unknown, not at-risk, no re-plan.
    it("no live leg + live unclassified alerts naming the route → partially-unknown (never cannot-assess, never at-risk), not re-planned, legs not verified", async () => {
      const r = await checkJourney({ from: stop("ROD_79004"), to: stop("ROD_71802"), date: SLICE_DATE, departSeconds: hms(22, 30) }, deps(RENFE_TU_TS + 30, false, undefined, sliceRegion));
      expect(r.assessment.liveLegs).toBe(0);
      expect(r.status).toBe("partially-unknown");
      expect(r.replannedFrom).toBeNull();
      expect(r.explanation).toMatch(/\d+ operator notice\(s\) on a line or stop of this journey publish no usable effect, so whether they affect your trip is unknown \(read below\)/);
      expect(r.explanation).toContain("No leg has live trip data, so no leg is verified");
      expect(r.explanation).toMatch(/Coverage caveats: R2 \(renfe-rodalies\) .*scheduled only/);
      // The operator publishes the same notice under several ids: each text is listed once.
      const texts = r.alerts.map((a) => a.text);
      expect(new Set(texts).size).toBe(texts.length);
      expect(r.alerts.length).toBeGreaterThan(0);
      expect(r.alerts.every((a) => a.effect === "UNKNOWN_EFFECT" && a.classification === "unclassified" && a.language === "es" && a.text.length > 0)).toBe(true);
      expect(r.explanation).toContain("unclassified effect UNKNOWN_EFFECT — may be disruptive, read the text): Por las obras de Adif");
    });

    it("live on-time leg + unclassified alert → partially-unknown (H1: never at-risk on an effect-less notice), never no-disruption-found", async () => {
      const r = await checkJourney({ from: stop("ROD_71707"), to: stop("ROD_79009"), date: SLICE_DATE, departSeconds: hms(22, 0) }, deps(RENFE_TU_TS + 30, false, undefined, sliceRegion));
      expect(r.assessment.legs.map((l) => l.status)).toEqual(["on-time"]);
      expect(r.status).toBe("partially-unknown");
      expect(r.replannedFrom).toBeNull();
      expect(r.explanation).not.toContain("consider another route");
      expect(r.alerts.some((a) => a.classification === "unclassified")).toBe(true);
    });
  });

  describe("SYNTHETIC GTFS-RT alert (invented payload, real slice)", () => {
    /** Encodes a SYNTHETIC Renfe ServiceAlert informing a static route (RT id = static id without ROD_). */
    const syntheticAlert = (routeId: string, end: number) =>
      GtfsRealtimeBindings.transit_realtime.FeedMessage.encode(
        GtfsRealtimeBindings.transit_realtime.FeedMessage.fromObject({
          header: { gtfsRealtimeVersion: "2.0", timestamp: RENFE_TU_TS },
          entity: [
            {
              id: "synthetic-alert-1",
              alert: {
                activePeriod: [{ start: RENFE_TU_TS - 3600, end }],
                informedEntity: [{ routeId: routeId.replace(/^ROD_/, "") }],
                cause: "TECHNICAL_PROBLEM",
                effect: "SIGNIFICANT_DELAYS",
                headerText: { translation: [{ text: "SYNTHETIC: incidència a la línia", language: "ca" }] },
              },
            },
          ],
        }),
      ).finish();
    const journey = { from: stop("ROD_71707"), to: stop("ROD_79009"), date: SLICE_DATE, departSeconds: hms(22, 0) };

    it("an active SIGNIFICANT_DELAYS alert on the leg's route → at-risk, listed and explained (synthetic)", async () => {
      const clean = await checkJourney(journey, deps());
      // The recorded alert snapshot resolves below this test's 50 % floor, so alerts are unchecked:
      // never a plain "no disruption" (review cycle 2, #5; was no-disruption-found).
      expect(clean.status).toBe("partially-unknown");
      expect(clean.explanation).toContain("Alerts could not be checked for renfe-rodalies, so the journey as a whole is NOT verified.");
      const routeId = (clean.original.legs.find((l) => l.mode === "transit") as TransitLeg).routeId;
      const r = await checkJourney(journey, deps(RENFE_TU_TS + 30, false, syntheticAlert(routeId, RENFE_TU_TS + 3600)));
      expect(r.status).toBe("at-risk");
      expect(r.alerts).toEqual([
        expect.objectContaining({ operatorId: "renfe-rodalies", entityId: "synthetic-alert-1", effect: "SIGNIFICANT_DELAYS", classification: "disruptive", matches: [`route ${routeId}`] }),
      ]);
      expect(r.provenance.find((p) => p.kind === "alerts")).toMatchObject({ operatorId: "renfe-rodalies", coverage: "live", ageSeconds: 30 });
      expect(r.explanation).toContain("Alert (renfe-rodalies, disruptive SIGNIFICANT_DELAYS): SYNTHETIC: incidència a la línia");
    });

    it("an alert whose active period has ended is not relevant (synthetic)", async () => {
      const clean = await checkJourney(journey, deps());
      const routeId = (clean.original.legs.find((l) => l.mode === "transit") as TransitLeg).routeId;
      const r = await checkJourney(journey, deps(RENFE_TU_TS + 30, false, syntheticAlert(routeId, RENFE_TU_TS - 60)));
      expect(r.alerts).toEqual([]);
      expect(r.status).toBe("no-disruption-found");
    });
  });
});
