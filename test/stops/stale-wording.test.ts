/**
 * Wording regressions: a stale feed is never described as current or live.
 *  - stop_board: alerts from a stale alert feed are "not current", even when another non-live alert feed at the stop
 *    (no alerts there, e.g. missing credentials or an unverified source) is not stale (seen on the spain Preview,
 *    2026-12-19: AMB alerts 2,686 s old next to TMB without a key → "the alert feed is current but not usable as live").
 *  - train_status: the list header does not say "running with live data" when no trip-update feed is live.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { stopBoard } from "../../src/stops/index.js";
import type { StaticStore } from "../../src/store/types.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { spainRailTrains } from "../helpers/spain-rail-fixture.js";
import { makeDeps, NOW, sliceRegion } from "./helpers.js";

let store: StaticStore;
beforeAll(async () => {
  store = (await buildRenfeFixtureStore()).store;
}, 120_000);

/** The slice region plus a second Rodalies alert source that is never fetched (no-data, not for its age; no alerts). */
const withIdleAlertFeed: RegionConfig = {
  ...sliceRegion,
  realtimeFeeds: [
    ...sliceRegion.realtimeFeeds,
    {
      id: "test-idle-alerts",
      operatorId: "renfe-rodalies",
      kind: "alerts",
      adapter: "unverified",
      transport: { kind: "unverified", note: "test: a second alert source that answers no-data" },
      auth: { kind: "none" },
      ttlSeconds: 60,
      staleAfterSeconds: 600,
      sourceLabel: "Second alert source (test)",
    },
  ],
};

describe("stop_board: alerts from a stale feed are never described as current", () => {
  const STALE = NOW + 3600; // the recorded Renfe alert snapshot is then an hour old (threshold 600 s)

  it("next to another non-live alert feed without alerts, the stale feed's alerts are 'not current'", async () => {
    const b = await stopBoard(makeDeps(store, { now: STALE, region: withIdleAlertFeed }), { stopId: "ROD_71802", now: STALE });
    expect(b.alerts.length).toBeGreaterThan(0);
    expect(b.alerts.every((a) => a.snapshotCoverage !== "live")).toBe(true);
    expect(b.summary).toMatch(/\d+ alert\(s\) from a snapshot that is not current \(not verified\), e\.g\. "/);
    expect(b.summary).not.toMatch(/is current|not usable as live/);
  });

  it("the same in Spanish and Catalan: never 'es actual' / 'és actual'", async () => {
    for (const [language, notCurrent] of [["es", "de una captura que no es actual"], ["ca", "d'una captura que no és actual"]] as const) {
      const b = await stopBoard(makeDeps(store, { now: STALE, region: withIdleAlertFeed }), { stopId: "ROD_71802", now: STALE, language });
      expect(b.summary).toContain(notCurrent);
      expect(b.summary).not.toMatch(/feed de avisos es actual|feed d'avisos és actual/);
    }
  });

  it("unchanged without the second feed: still 'not current'", async () => {
    const b = await stopBoard(makeDeps(store, { now: STALE }), { stopId: "ROD_71802", now: STALE });
    expect(b.summary).toMatch(/\d+ alert\(s\) from a snapshot that is not current \(not verified\)/);
  });
});

describe("train_status: the list header claims live data only when a trip-update feed is live", () => {
  it("fresh feeds: 'running with live data', with the feed age", async () => {
    const { svc } = await spainRailTrains(0);
    const r = await svc.status({ limit: 3 });
    expect(r.summary).toMatch(/^\d+ train\(s\) running with live data \(live data \d+ s old\):/);
  });

  it("stale feeds (the recorded snapshots read 10 min later): no live-data claim, says the report is not current", async () => {
    const { svc } = await spainRailTrains(600_000);
    const r = await svc.status({ limit: 3 });
    expect(r.feeds.every((f) => f.tripUpdates.coverage !== "live")).toBe(true);
    expect(r.trains.length).toBeGreaterThan(0);
    expect(r.summary).toMatch(/^\d+ train\(s\) in the last live report, which is not current: no live data now:/);
    expect(r.summary).not.toContain("running with live data");
    expect(r.feedAgeSeconds).toBeNull();
    for (const [language, claim, notCurrent] of [
      ["es", "con datos en tiempo real", "que no es actual: sin datos en tiempo real ahora"],
      ["ca", "que tenen dades en temps real", "que no és actual: sense dades en temps real ara"],
    ] as const) {
      const s = (await svc.status({ limit: 3, language })).summary;
      expect(s).toContain(notCurrent);
      expect(s).not.toContain(claim);
    }
  });

  it("feeds unavailable (every download fails): says there is no live data, not that no train is running", async () => {
    const none = Object.fromEntries(["trip_updates_LD", "vehicle_positions_LD", "trip_updates", "vehicle_positions", "alerts"].map((f) => [`https://example.invalid/${f}`, "x"]));
    const { svc } = await spainRailTrains(0, none);
    const r = await svc.status({ limit: 3 });
    expect(r.trains).toHaveLength(0);
    expect(r.summary).toMatch(/^No live train data now: the live feeds are not current or not available\./);
    expect(r.summary).not.toContain("No running train with live data");
  });
});
