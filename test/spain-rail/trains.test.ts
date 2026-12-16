/**
 * TrainService (train_status and the live map) on the Renfe fixture: the 2026-12-16 18:40 Madrid
 * snapshots (Renfe, CC BY 4.0) against the matching timetable slice. Each case names a real train of
 * that snapshot that shows the quirk.
 */
import { describe, expect, it } from "vitest";
import { spainRailTrains, SPAIN_RAIL_RT } from "../helpers/spain-rail-fixture.js";
import { lateness } from "../../src/trains/service.js";

const codes = (t: { noteCodes: Array<{ code: string }> }) => t.noteCodes.map((n) => n.code);

describe("train snapshot", () => {
  it("both Renfe operators are live; LD feed corrections are reported, not hidden", async () => {
    const { svc } = await spainRailTrains();
    const snap = await svc.snapshot();
    const ld = snap.feeds.find((f) => f.operatorId === "renfe-ld")!;
    const cer = snap.feeds.find((f) => f.operatorId === "renfe-cercanias")!;
    for (const f of [ld, cer]) {
      expect(f.tripUpdates.coverage).toBe("live");
      expect(f.vehiclePositions.coverage).toBe("live");
    }
    expect(ld.corrections.map((c) => c.split(":")[0]).sort()).toEqual(["duplicates", "header-clock", "shared-ids", "stop-times"]);
    expect(cer.corrections).toEqual([]);
    // Header corrected: the vehicle positions feed now reads ~1 s old, not ~1 h.
    expect(Math.max(...ld.provenance.map((p) => p.ageSeconds ?? 0))).toBeLessThan(60);
  });

  it("counts are over running trains; cancelled and finished trains are kept apart", async () => {
    const { svc } = await spainRailTrains();
    const snap = await svc.snapshot();
    const running = snap.trains.filter((t) => t.state === "running");
    expect(snap.counts.running).toBe(running.length);
    expect(snap.counts.running).toBeGreaterThan(300);
    expect(snap.counts.delayed).toBe(running.filter((t) => lateness(t) >= 300).length);
    expect(snap.counts.cancelled).toBe(snap.trains.filter((t) => t.state === "cancelled").length);
    expect(snap.counts.cancelled).toBeGreaterThan(0);
  });

  it("each live feed is fetched once per TTL, whatever the number of calls", async () => {
    const { svc, calls } = await spainRailTrains();
    await svc.snapshot();
    await svc.snapshot();
    await svc.status({ trainNumber: "437" });
    for (const url of Object.keys(SPAIN_RAIL_RT).filter((u) => !u.endsWith("alerts.pb"))) expect(calls.filter((c) => c === url).length).toBe(1);
  });

  it("position classes: reported (fresh Renfe report), estimated (delay, no report), stale (after arrival)", async () => {
    const { svc } = await spainRailTrains();
    const t = (n: string) => svc.snapshot().then((s) => s.trains.find((x) => x.trainNumber === n)!);
    const alvia = await t("00437");
    expect(alvia.position).toMatchObject({ class: "reported", source: "Reported position by Renfe", label: "LIVE" });
    const ave = await t("03180");
    expect(ave.state).toBe("running");
    expect(ave.position?.class).toBe("estimated");
    expect(ave.position?.label).toBe("LIVE ESTIMATE");
    const leftover = await t("08163");
    expect(leftover.state).toBe("finished");
    expect(leftover.position?.class).toBe("stale");
    expect(codes(leftover)).toEqual(expect.arrayContaining(["position-after-arrival", "leftover"]));
  });

  it("coupled portions and segment variants: one train, every report kept, variants listed", async () => {
    const { svc } = await spainRailTrains();
    const r = await svc.status({ trainNumber: "437" });
    expect(r.status).toBe("ok");
    const t = r.trains[0]!;
    expect(t.trainNumber).toBe("00437");
    expect(t.product).toBe("Alvia");
    expect(t.variants.length).toBe(3);
    expect(t.variants.filter((v) => v.main)).toHaveLength(1);
    expect(1 + t.position!.otherReports.length).toBe(3);
    expect(codes(t)).toEqual(expect.arrayContaining(["several-positions", "variants"]));
    // Delay from the trip, the next stop as timetable + delay (an estimate, never a published prediction).
    expect(t.delayLabel).toBe("LIVE");
    expect(t.nextStop?.label).toBe("LIVE ESTIMATE");
    expect(Date.parse(t.nextStop!.estimatedArrival!) - Date.parse(t.nextStop!.scheduledArrival!)).toBe(t.delaySeconds! * 1000);
  });

  it("a Cercanías train reporting a position before departure is 'not started', the report kept and explained", async () => {
    const { svc } = await spainRailTrains();
    const r = await svc.status({ trainNumber: "15017" });
    const t = r.trains[0]!;
    expect(t.state).toBe("not-started");
    expect(t.position?.class).toBe("reported");
    expect(codes(t)).toContain("position-before-departure");
  });

  it("cancelled trains carry no delay and no position", async () => {
    const { svc } = await spainRailTrains();
    const t = (await svc.status({ trainNumber: "04687" })).trains[0]!;
    expect(t.state).toBe("cancelled");
    expect(t.delaySeconds).toBeNull();
    expect(t.position).toBeNull();
  });

  it("not-found and another day: no invention", async () => {
    const { svc } = await spainRailTrains();
    const none = await svc.status({ trainNumber: "99999" });
    expect(none.status).toBe("not-found");
    expect(none.trains).toEqual([]);
    const tomorrow = await svc.status({ trainNumber: "00192", date: "20261217" });
    expect(tomorrow.trains[0]).toMatchObject({ state: "not-started", delayLabel: "NO LIVE DATA", position: null });
  });

  it("every summary says nothing is bookable and never claims a price", async () => {
    const { svc } = await spainRailTrains();
    for (const language of ["en", "es", "ca"]) {
      const r = await svc.status({ trainNumber: "437", language });
      expect(r.summary.length).toBeGreaterThan(50);
      expect(r.summary).not.toMatch(/€|\bEUR\b|book now|reservar ahora/i);
    }
    expect((await svc.status({ trainNumber: "437", language: "es" })).summary).toMatch(/precios/);
    expect((await svc.status({ trainNumber: "437", language: "ca" })).summary).toMatch(/preus/);
  });

  it("list filters: delayed only, minimum delay, product (exact), near a point", async () => {
    const { svc } = await spainRailTrains();
    const delayed = await svc.status({ delayedOnly: true, limit: 100 });
    expect(delayed.trains.length).toBeGreaterThan(0);
    // A train whose reported position contradicts the feed's delay counts by the lower bound the position sets.
    expect(delayed.trains.every((t) => (t.delaySeconds ?? t.delayConflict?.atLeastSeconds ?? 0) >= 300 && t.state === "running")).toBe(true);
    expect(delayed.totalMatching).toBe((await svc.snapshot()).counts.delayed);
    const big = await svc.status({ minDelayMinutes: 20, limit: 100 });
    expect(big.trains.every((t) => (t.delaySeconds ?? t.delayConflict?.atLeastSeconds ?? 0) >= 1200)).toBe(true);
    const ave = await svc.status({ product: "AVE", limit: 100 });
    expect(ave.trains.length).toBeGreaterThan(0);
    // Exact matches on product or GTFS label: AVE Internacional is labelled AVE; Euromed, Avant and Avlo are not.
    expect(ave.trains.every((t) => t.product === "AVE" || t.gtfsLabel?.toUpperCase() === "AVE")).toBe(true);
    expect(ave.trains.some((t) => ["Euromed", "Avant", "Avlo"].includes(t.product))).toBe(false);
    const commuter = await svc.status({ product: "commuter", limit: 5 });
    expect(commuter.trains.every((t) => t.category === "commuter")).toBe(true);
    const near = await svc.status({ near: { lat: 40.4065, lon: -3.6895, radiusKm: 30, label: "Madrid" }, limit: 100 });
    expect(near.trains.length).toBeGreaterThan(0);
    expect(near.trains.every((t) => t.position && Math.abs(t.position.lat - 40.4) < 0.4)).toBe(true);
  });

  it("feeds older than their stale threshold: no position is presented as current", async () => {
    // 10 minutes after the fetch, with the same (now old) snapshots.
    const { svc } = await spainRailTrains(10 * 60_000);
    const snap = await svc.snapshot();
    expect(snap.feeds.every((f) => f.vehiclePositions.coverage !== "live")).toBe(true);
    expect(snap.trains.filter((t) => t.position?.class === "reported")).toEqual([]);
  });
});
