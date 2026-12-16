/**
 * Cercanías Madrid real time: the recorded NATIONAL Renfe snapshots (2026-12-11 21:45, every núcleo) against the
 * real Renfe Madrid slice of that day, through the Madrid region config. Rodalies entities are out of scope here
 * (the same snapshots keep serving the Catalonia tests unchanged).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { RealtimeService } from "../../src/realtime/service.js";
import { madrid } from "../../src/regions/madrid.js";
import { buildMadridFixtureStore, type MadridFixture } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "./helpers.js";

const NOW = (RENFE_TU_TS + 10) * 1000;
const OP = "renfe-cercanias-madrid";
let fx: MadridFixture;
beforeAll(async () => {
  fx = await buildMadridFixtureStore();
});
const service = (now = NOW) => new RealtimeService(madrid, fx.store, { fetch: fakeFetch().fetch, env: {}, now: () => now });

describe("Renfe Madrid trip updates (national snapshot)", () => {
  it("are live: Madrid trips resolve ≥ 90%, every other núcleo is out of scope (not a failure)", async () => {
    const snap = await service().tripUpdates(OP);
    expect(snap.coverage).toBe("live");
    const r = snap.resolution!;
    expect(r.tripsTotal).toBe(100);
    expect(r.tripResolutionRate!).toBeGreaterThanOrEqual(0.9);
    expect(r.stopTimeUpdateMatchRate!).toBeGreaterThanOrEqual(0.9);
    // Rodalies (51…) and the other núcleos: dropped before resolution.
    expect(r.outOfScope).toBeGreaterThan(0);
    // Every resolved trip is a Madrid (10…) trip; the one unresolved entity is a trip the thinned slice dropped.
    const resolved = snap.items.filter((t) => t.tripId !== null);
    expect(resolved.length).toBe(99);
    expect(resolved.every((t) => t.tripId!.startsWith("REN_10"))).toBe(true);
    expect(snap.provenance).toMatchObject({ operatorId: OP, feedId: "renfe-madrid-trip-updates", ageSeconds: 10 });
  });

  it("reports cancellations", async () => {
    const snap = await service().tripUpdates(OP);
    expect(snap.items.filter((t) => t.scheduleRelationship === "CANCELED").length).toBe(5);
  });

  it("vehicle positions are live and tied to Madrid trips", async () => {
    const snap = await service().vehiclePositions(OP);
    expect(snap.coverage).toBe("live");
    expect(snap.resolution!.tripResolutionRate!).toBeGreaterThanOrEqual(0.9);
    expect(snap.items.length).toBe(95);
    // Renfe carries the platform only in the vehicle label ("C10-75366-PLATF.(8)").
    expect(snap.items.find((v) => v.vehicleLabel === "C10-75366-PLATF.(8)")?.platformHint).toBe("8");
  });

  it("alerts: only Madrid's, resolved to Madrid routes", async () => {
    const snap = await service().alerts(OP);
    expect(snap.coverage).toBe("live");
    expect(snap.items.length).toBeGreaterThan(0);
    for (const a of snap.items) {
      for (const e of a.informedEntities) if (e.routeId) expect(e.routeId).toMatch(/^REN_10T/);
    }
  });

  it("a stale feed is scheduled-only with the stale reason", async () => {
    const snap = await service((RENFE_TU_TS + 181) * 1000).tripUpdates(OP);
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note.reason).toBe("stale-feed");
  });
});
