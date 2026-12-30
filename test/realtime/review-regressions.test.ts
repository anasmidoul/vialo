/**
 * Regression tests for review cycle 1 (WS-C findings 1–13). Synthetic GTFS-RT payloads are built
 * with the official bindings and labelled as such; static data comes from the real Renfe fixture rows.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { replayFetch, replayRegion } from "../../src/mcp/replay.js";
import { baselineFor, gtfsModeName } from "../../src/realtime/baseline.js";
import { TtlCache } from "../../src/realtime/cache.js";
import { EntityResolver } from "../../src/realtime/resolver.js";
import { CLOCK_SKEW_TOLERANCE_S, RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import type { ConnectionBatch, StaticStore, StopTimeRow, TripRow } from "../../src/store/types.js";
import { buildFakeStore } from "./fake-store.js";
import { decodeFeed } from "../../src/realtime/gtfs-rt-decode.js";
import { fakeFetch, fixture, FX, RENFE_TU_TS, replayDir } from "./helpers.js";

const { transit_realtime: T } = GtfsRealtimeBindings;
const NOW = (RENFE_TU_TS + 30) * 1000;
const TZ = "Europe/Madrid"; // BN2 seq 17: sched arr 21:42:30, dep 21:43:00 (2026-12-11)

/** SYNTHETIC GTFS-RT FeedMessage bytes. */
function encode(entity: Record<string, unknown>[], timestamp = RENFE_TU_TS): Uint8Array {
  return T.FeedMessage.encode(T.FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "2.0", timestamp }, entity })).finish();
}

/** Fetch serving `bytes` for every feed URL (Renfe URLs, FGC records API + file). */
function bytesFetch(bytes: Uint8Array): typeof fetch {
  return ((u: string) => {
    if (u.includes("/records?")) {
      const ds = /datasets\/([^/]+)\//.exec(u)![1]!;
      return Promise.resolve(
        new Response(JSON.stringify({ results: [{ file: { url: `https://dadesobertes.fgc.cat/api/explore/v2.1/catalog/datasets/${ds}/files/x` } }] })),
      );
    }
    return Promise.resolve(new Response(bytes));
  }) as typeof fetch;
}

const emptyBatch = (): ConnectionBatch => ({
  length: 0,
  depStop: new Int32Array(0),
  arrStop: new Int32Array(0),
  depTime: new Int32Array(0),
  arrTime: new Int32Array(0),
  trip: new Int32Array(0),
  depSeq: new Int32Array(0),
  limits: new Uint8Array(0),
  serviceDateOfTrip: new Map(),
});

describe("#1 coverage baseline is keyed by (region, operator) and records what it was measured on", () => {
  it("Catalonia's numbers never leak to another region's operator with the same id", () => {
    expect(baselineFor(catalonia, "fgc")?.status).toBe("measured");
    const other: RegionConfig = { ...catalonia, id: "second-region", realtimeCoverageBaseline: null };
    expect(baselineFor(other, "fgc")).toBeNull();
    // A baseline file whose regionId does not match the region is ignored, too.
    const mismatched: RegionConfig = { ...catalonia, id: "second-region" };
    expect(baselineFor(mismatched, "fgc")).toBeNull();
    const s = new RealtimeService(other, buildFakeStore(), { env: {}, now: () => NOW });
    expect(s.operatorStatus("fgc").baseline).toBeNull();
    expect(s.operatorStatus("fgc").summary).toContain("No measured coverage baseline");
  });

  it("the committed baseline records store version + static feed hashes, and its rates clear each operator's floor (#13c)", () => {
    const file = catalonia.realtimeCoverageBaseline!;
    expect(file.regionId).toBe("catalonia");
    expect(file.storeVersion).toBe("779af5972b3d");
    expect(file.measuredAt).toBe("2026-12-11T21:20:22.901Z");
    expect(file.feedVersions?.map((f) => f.feedId).sort()).toEqual(["atm", "renfe-cercanias"]);
    for (const b of file.operators.filter((o) => o.status === "measured")) {
      const op = catalonia.operators.find((o) => o.id === b.operatorId)!;
      const min = op.resolution?.minResolutionRate ?? 0.9;
      for (const r of [b.trips.rate, b.stops.rate, b.stopTimeUpdates.rate, b.alertInformedEntities.rate]) {
        expect(r).not.toBeNull();
        expect(r!).toBeGreaterThanOrEqual(min);
      }
    }
  });

  it("the summary states the baseline date and age, and warns when the open store's feed hashes differ", () => {
    const store = buildFakeStore();
    const hashes = catalonia.realtimeCoverageBaseline!.feedVersions!;
    const same = { ...store, provenance: () => ({ regionId: "catalonia", feeds: hashes.map((f) => ({ ...f, sourceLastModified: null })), storeVersion: "x", ingestedAt: "" }) };
    const diff = { ...store, provenance: () => ({ regionId: "catalonia", feeds: [{ feedId: "atm", version: "other", sourceLastModified: null }], storeVersion: "y", ingestedAt: "" }) };
    const now = Date.parse("2026-12-21T12:00:00Z");
    const ok = new RealtimeService(catalonia, same, { env: {}, now: () => now }).operatorStatus("fgc").summary;
    expect(ok).toContain("Measured 2026-12-11 (9 day(s) ago)");
    expect(ok).not.toContain("measured on an earlier static store");
    const warn = new RealtimeService(catalonia, diff, { env: {}, now: () => now }).operatorStatus("fgc").summary;
    expect(warn).toContain("Note: this baseline was measured on an earlier static store (feeds: atm)");
    // L15 (2026-12-12 review): the earlier "live answers are still checked trip by trip" was wrong for alert feeds.
    expect(warn).toContain("each live snapshot is still checked against the open timetable when fetched: trip updates trip by trip, alerts by the share of their selectors that match it");
    expect(warn).toContain("atm");
  });

  it("route types are described generically by GTFS mode name (#10)", () => {
    expect(gtfsModeName("2")).toBe("rail");
    expect(gtfsModeName("3")).toBe("bus");
    expect(gtfsModeName(7)).toBe("funicular");
    expect(gtfsModeName(109)).toBe("rail");
    const s = new RealtimeService(catalonia, buildFakeStore(), { env: {}, now: () => NOW }).operatorStatus("renfe-rodalies").summary;
    expect(s).toContain("rail (route_type 2) 82.7% (158/191)");
    expect(s).toContain("bus (route_type 3) 0.0% (0/136)");
    expect(s).not.toMatch(/replacement/);
  });
});

describe("#2 a timetable past its calendar horizon is reported as static-feed-expired, not low-resolution-rate", () => {
  it("feed date past the store-reported horizon (feedServiceRanges) → no-data static-feed-expired", async () => {
    const base = buildFakeStore();
    const ranges = (last: string) => () => [
      { feedId: "renfe-cercanias", idPrefix: "ROD_", firstServiceDate: "20261101", lastServiceDate: last },
      { feedId: "atm", idPrefix: null, firstServiceDate: "20261101", lastServiceDate: "20270630" },
    ];
    const expired: StaticStore = { ...base, isServiceActive: () => false, feedServiceRanges: ranges("20261210") };
    const snap = await new RealtimeService(catalonia, expired, { fetch: fakeFetch().fetch, env: {}, now: () => NOW }).tripUpdates("renfe-rodalies");
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).toBe("static-feed-expired");
    expect(snap.note.detail).toContain("ends on 20261210");
    // FGC lives in the un-namespaced ATM feed, whose horizon is later: unaffected.
    const fgc = await new RealtimeService(catalonia, expired, { fetch: fakeFetch().fetch, env: {}, now: () => NOW }).tripUpdates("fgc");
    expect(fgc.note.reason).not.toBe("static-feed-expired");
    // Horizon not yet passed → the normal resolution gate applies.
    const current: StaticStore = { ...base, feedServiceRanges: ranges("20270109") };
    expect((await new RealtimeService(catalonia, current, { fetch: fakeFetch().fetch, env: {}, now: () => NOW }).tripUpdates("renfe-rodalies")).coverage).toBe("live");
  });

  it("store without a horizon: no static service for the operator near the feed time → static-feed-expired", async () => {
    const base = buildFakeStore();
    const expired: StaticStore = { ...base, isServiceActive: () => false, connectionsInWindow: () => emptyBatch() };
    const s = new RealtimeService(catalonia, expired, { fetch: fakeFetch().fetch, env: {}, now: () => NOW });
    const snap = await s.tripUpdates("renfe-rodalies");
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).toBe("static-feed-expired");
    expect(snap.note.detail).toMatch(/Re-run ingestion/);
  });

  it("static service exists but ids do not join → still low-resolution-rate", async () => {
    const base = buildFakeStore();
    const batch = { ...emptyBatch(), length: 1, trip: new Int32Array([0]) };
    const outOfSync: StaticStore = {
      ...base,
      isServiceActive: () => false,
      connectionsInWindow: () => batch,
      // A real slice trip (route ROD_51T0027R2): the operator does have static service nearby.
      tripIdOf: () => "ROD_5144V77224R2",
    };
    const snap = await new RealtimeService(catalonia, outOfSync, { fetch: fakeFetch().fetch, env: {}, now: () => NOW }).tripUpdates("renfe-rodalies");
    expect(snap.note.reason).toBe("low-resolution-rate");
  });
});

describe("#4 clock skew", () => {
  it("a feed timestamp well ahead of our clock is flagged clock-skew and not presented as live", async () => {
    const t = (RENFE_TU_TS - 600) * 1000; // our clock 10 min behind the feed header
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: fakeFetch().fetch, env: {}, now: () => t }).tripUpdates("renfe-rodalies");
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note.reason).toBe("clock-skew");
    expect(snap.note.detail).toContain("600s AHEAD");
    expect(snap.items).toHaveLength(84);
  });

  it("small skew within tolerance stays live", async () => {
    const t = (RENFE_TU_TS - CLOCK_SKEW_TOLERANCE_S + 5) * 1000;
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: fakeFetch().fetch, env: {}, now: () => t }).tripUpdates("renfe-rodalies");
    expect(snap.coverage).toBe("live");
  });
});

describe("#5 operator status reflects offline and replay modes", () => {
  it("offline: capabilities 'offline', summary says OFFLINE, never 'live data available'", () => {
    const st = new RealtimeService(catalonia, buildFakeStore(), { env: { TRANSIT_MCP_OFFLINE: "1" }, now: () => NOW }).operatorStatus("renfe-rodalies");
    expect(st.mode).toBe("offline");
    expect(st.capabilities["trip-updates"]).toBe("offline");
    expect(st.summary).toContain("OFFLINE");
    expect(st.summary).not.toContain("live data available");
    // Unverified sources stay unverified offline (nothing would be fetched anyway).
    const tram = new RealtimeService(catalonia, buildFakeStore(), { env: { TRANSIT_MCP_OFFLINE: "1" }, now: () => NOW }).operatorStatus("tram");
    expect(tram.capabilities["trip-updates"]).toBe("unverified");
  });

  it("replay: mode 'replay', summary and snapshot notes say REPLAY", async () => {
    const s = new RealtimeService(replayRegion(catalonia), buildFakeStore(), { fetch: replayFetch(replayDir()), env: {}, now: () => NOW });
    const st = s.operatorStatus("renfe-rodalies");
    expect(st.mode).toBe("replay");
    expect(st.summary).toContain("REPLAY");
    const snap = await s.tripUpdates("renfe-rodalies");
    expect(snap.note.detail).toContain("REPLAY");
    expect(snap.provenance?.source).toContain("[REPLAY of recorded snapshot]");
  });
});

describe("#6 TMB stop arrivals: labelled unverified, countdown recomputed at read time", () => {
  it("a cache hit 10 s later reports 10 s less to arrival, same absolute prediction", async () => {
    let t = NOW;
    // SYNTHETIC payload in the documented iBus shape.
    const s = new RealtimeService(catalonia, buildFakeStore(), {
      fetch: (() => Promise.resolve(new Response(JSON.stringify({ data: { ibus: [{ line: "V15", destination: "X", "t-in-s": 420 }] } })))) as typeof fetch,
      env: { TMB_APP_ID: "a", TMB_APP_KEY: "b" },
      now: () => t,
    });
    const a = await s.stopArrivals("tmb", "108");
    // M3 (review): an unverified format is never presented as live; its items are still kept (and recomputed) for reference.
    expect(a.coverage).toBe("scheduled-only");
    expect(a.note.detail).toMatch(/^Not used as live: the source answered in a format never verified against real responses \(legacy iBus endpoint \(deprecated\); format not verified against live data/);
    expect(a.note.reason).toBe("unverified-source-shape");
    t += 10_000;
    const b = await s.stopArrivals("tmb", "108");
    expect(b.provenance?.fromCache).toBe(true);
    expect(b.items[0]!.predictedArrival).toBe(a.items[0]!.predictedArrival);
    expect(b.items[0]!.secondsToArrival).toBe(410);
  });
});

describe("#7 snapshot gate also checks stop-time updates; vehicles without trips are labelled", () => {
  it("trips match but stop updates do not → scheduled-only, note cites the stop-update rate", async () => {
    const base = buildFakeStore();
    // Static stop_times whose stops no longer match the RT stops (e.g. renumbered platforms).
    const renumbered: StaticStore = {
      ...base,
      tripStopTimes: (id: string): StopTimeRow[] => base.tripStopTimes(id).map((st) => ({ ...st, stopId: `${st.stopId}_OLD` })),
    };
    const snap = await new RealtimeService(catalonia, renumbered, { fetch: fakeFetch().fetch, env: {}, now: () => NOW }).tripUpdates("renfe-rodalies");
    expect(snap.resolution!.tripResolutionRate).toBe(1);
    expect(snap.resolution!.stopTimeUpdateMatchRate).toBe(0);
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note.reason).toBe("low-resolution-rate");
    expect(snap.note.detail).toContain("stop-time updates");
  });

  it("a live trip-updates note reports the stop-update match rate", async () => {
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: fakeFetch().fetch, env: {}, now: () => NOW }).tripUpdates("renfe-rodalies");
    expect(snap.note.detail).toContain("100.0% of stop-time updates matched");
  });

  it("vehicle positions without trip descriptors: live positions, reason no-trip-descriptors", async () => {
    // SYNTHETIC vehicle positions with no trip descriptor.
    const bytes = encode([{ id: "v1", vehicle: { position: { latitude: 41.39, longitude: 2.13 }, timestamp: RENFE_TU_TS, vehicle: { id: "1" } } }]);
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: bytesFetch(bytes), env: {}, now: () => NOW }).vehiclePositions("fgc");
    expect(snap.note.reason).toBe("no-trip-descriptors");
    expect(snap.note.detail).toContain("cannot be tied to timetable trips");
    expect(snap.resolution!.vehiclesWithoutTrip).toBe(1);
  });
});

describe("#8 stop-only alert selectors", () => {
  // SYNTHETIC alerts with stop-only selectors.
  const alertBytes = (stops: string[]) =>
    encode(stops.map((stopId, i) => ({ id: `a${i}`, alert: { informedEntity: [{ stopId }], headerText: { translation: [{ text: "x", language: "es" }] } } })));

  it("an in-store stop inside the region bbox is in scope and resolves", async () => {
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: bytesFetch(alertBytes(["71801"])), env: {}, now: () => NOW }).alerts("renfe-rodalies");
    expect(snap.items).toHaveLength(1);
    expect(snap.items[0]!.informedEntities[0]).toMatchObject({ stopId: "ROD_71801", resolved: true });
  });

  it("an in-store stop outside the region bbox is out of scope", async () => {
    const tiny: RegionConfig = { ...catalonia, bbox: [0, 0, 0.1, 0.1] };
    const snap = await new RealtimeService(tiny, buildFakeStore(), { fetch: bytesFetch(alertBytes(["71801"])), env: {}, now: () => NOW }).alerts("renfe-rodalies");
    expect(snap.items).toHaveLength(0);
    expect(snap.resolution!.outOfScope).toBe(1);
  });

  it("a stop absent from the store (national feed) is counted as scope-unknown, not silently resolved", async () => {
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: bytesFetch(alertBytes(["35009"])), env: {}, now: () => NOW }).alerts("renfe-rodalies");
    expect(snap.items).toHaveLength(0);
    expect(snap.resolution!.stopOnlyScopeUnknown).toBe(1);
  });

  it("without a national scope (FGC), an unknown stop is in scope and fails to resolve", async () => {
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: bytesFetch(alertBytes(["ZZ9"])), env: {}, now: () => NOW }).alerts("fgc");
    expect(snap.items[0]!.informedEntities[0]).toMatchObject({ stopId: null, resolved: false });
    expect(snap.resolution!.unresolvedReasons["stop-not-in-static"]).toBe(1);
    expect(snap.note.reason).toBe("low-resolution-rate");
  });
});

describe("#11 replay is config-driven", () => {

  it("works for another region's feed purely from its config", async () => {
    const other: RegionConfig = {
      ...catalonia,
      id: "replay-demo",
      realtimeFeeds: [{ ...catalonia.realtimeFeeds[0]!, id: "x-tu", transport: { kind: "gtfs-rt-url", url: "https://rt.example.invalid/tu.pb" }, replayFilePrefix: "renfe_trip_updates_" }],
    };
    const f = replayFetch(replayDir(), [other]);
    expect((await f("https://rt.example.invalid/tu.pb")).status).toBe(200);
    expect((await f("https://gtfsrt.renfe.com/trip_updates.pb")).status).toBe(404); // not configured in [other]
  });
});

describe("#12 cache bounds", () => {
  it("sweeps expired entries on set and caps the size", () => {
    let t = 0;
    const c = new TtlCache<number>(() => t, 3);
    for (let i = 0; i < 5; i++) c.set(`k${i}`, i, 10);
    expect(c.size).toBe(3);
    expect(c.get("k0")).toBeUndefined();
    expect(c.get("k4")).toBe(4);
    t = 20_000;
    c.set("fresh", 1, 10);
    expect(c.size).toBe(1);
  });
});

describe("#13b the test process cannot reach the network", () => {
  it("global fetch rejects", async () => {
    await expect(fetch("https://gtfsrt.renfe.com/trip_updates.pb")).rejects.toThrow(/Network access is disabled/);
  });
});

describe("#13d start-date inference across midnight on a multi-day calendar", () => {
  /** Minimal store: one trip on a service active EVERY day. */
  function multiDayStore(stopTimes: Array<[string, number, number]>): StaticStore {
    const trip: TripRow = { tripId: "X_T1", routeId: "X_R", serviceId: "X_DAILY", headsign: null, directionId: null, feedId: "x" };
    const rows: StopTimeRow[] = stopTimes.map(([stopId, a, d], i) => ({
      tripId: "X_T1",
      stopId,
      stopSequence: i + 1,
      arrivalSeconds: a,
      departureSeconds: d,
      interpolated: false,
    }));
    return {
      ...buildFakeStore(),
      getTrip: (id: string) => (id === "X_T1" ? trip : undefined),
      tripStopTimes: (id: string) => (id === "X_T1" ? rows : []),
      isServiceActive: (sid: string) => sid === "X_DAILY",
    };
  }
  const cfg = { tripIdPrefix: "X_", stopIdPrefix: "X_", stopMatchByCode: false, delaySemantics: "delay-field" as const, strategy: "t" };

  it("a 23:50 trip observed at 00:10 resolves to the PREVIOUS service day", () => {
    const store = multiDayStore([
      ["X_A", 23 * 3600 + 50 * 60, 23 * 3600 + 50 * 60],
      ["X_B", 24 * 3600 + 20 * 60, 24 * 3600 + 20 * 60],
    ]);
    const r = new EntityResolver(store, cfg, TZ);
    const at0010 = serviceTimeToEpoch("20261212", 10 * 60, TZ);
    const viaHint = r.resolveTrip("T1", null, at0010, [{ stopId: "X_B", stopSequence: null, time: serviceTimeToEpoch("20261212", 22 * 60, TZ) }]);
    expect(viaHint).toMatchObject({ ok: true, startDate: "20261211", startDateSource: "inferred" });
    const viaSpan = r.resolveTrip("T1", null, at0010);
    expect(viaSpan).toMatchObject({ ok: true, startDate: "20261211" });
  });

  it("when two service days are about equally close, it refuses to guess (start-date-ambiguous)", () => {
    // A ~23 h trip: observed between the end of one run and the start of the next.
    const store = multiDayStore([
      ["X_A", 30 * 60, 30 * 60],
      ["X_B", 23 * 3600 + 30 * 60, 23 * 3600 + 30 * 60],
    ]);
    const r = new EntityResolver(store, cfg, TZ);
    const at2345 = serviceTimeToEpoch("20261211", 23 * 3600 + 45 * 60, TZ);
    expect(r.resolveTrip("T1", null, at2345)).toEqual({ ok: false, reason: "start-date-ambiguous" });
  });
});

// ---------------------------------------------------------------------------------------------
// Review cycle 2
// ---------------------------------------------------------------------------------------------

describe("R2-1 stop-update gate counts only stop updates of RESOLVED trips", () => {
  it("~90% trip resolution does not also fail the stop-update gate (no double counting)", async () => {
    const renfeTrips = decodeRenfeCatalanTrips();
    const drop = renfeTrips.slice(0, 8).map((id) => `ROD_${id}`); // 76/84 = 90.5% resolve
    const snap = await new RealtimeService(catalonia, buildFakeStore({ dropTrips: drop }), {
      fetch: fakeFetch().fetch,
      env: {},
      now: () => NOW,
    }).tripUpdates("renfe-rodalies");
    expect(snap.resolution!.tripsResolved).toBe(76);
    const r = snap.resolution!;
    // Every counted stop update belongs to a resolved trip, and all of them matched.
    const resolvedStus = snap.items.filter((i) => i.tripId !== null).reduce((n, i) => n + i.stopTimeUpdates.length, 0);
    expect(r.stopTimeUpdatesTotal).toBe(resolvedStus);
    expect(r.stopTimeUpdateMatchRate).toBe(1);
    expect(snap.coverage).toBe("live");
  });
});

describe("R2-2 mutation killers", () => {
  it("N4b: a ~120 s skew (beyond the 60 s tolerance) is flagged clock-skew", async () => {
    expect(CLOCK_SKEW_TOLERANCE_S).toBe(60);
    const t = (RENFE_TU_TS - 120) * 1000;
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: fakeFetch().fetch, env: {}, now: () => t }).tripUpdates("renfe-rodalies");
    expect(snap.note.reason).toBe("clock-skew");
  });

  const rangesStore = (last: string): StaticStore => ({
    ...buildFakeStore(),
    feedServiceRanges: () => [
      { feedId: "renfe-cercanias", idPrefix: "ROD_", firstServiceDate: "20261101", lastServiceDate: last },
      { feedId: "atm", idPrefix: null, firstServiceDate: "20261101", lastServiceDate: "20270630" },
    ],
  });
  /** SYNTHETIC Renfe-shaped TripUpdates with header timestamp `ts` (one Catalan trip). */
  const tuAt = (ts: number) =>
    encode([{ id: "t", tripUpdate: { trip: { tripId: "5144V77224R2" }, stopTimeUpdate: [{ stopId: "79103", arrival: { delay: 60, time: ts + 600 } }] } }], ts);

  it("N5b: the horizon's own last service day is NOT expired", async () => {
    const snap = await new RealtimeService(catalonia, rangesStore("20261211"), { fetch: fakeFetch().fetch, env: {}, now: () => NOW }).tripUpdates("renfe-rodalies");
    expect(snap.note.reason).not.toBe("static-feed-expired");
    expect(snap.coverage).toBe("live");
  });

  it("N5: 00:30 after the last service day still belongs to that service day (not expired); 07:00 is expired", async () => {
    const at0030 = serviceTimeToEpoch("20261211", 24 * 3600 + 30 * 60, TZ);
    const a = await new RealtimeService(catalonia, rangesStore("20261211"), { fetch: bytesFetch(tuAt(at0030)), env: {}, now: () => (at0030 + 10) * 1000 }).tripUpdates("renfe-rodalies");
    expect(a.note.reason).not.toBe("static-feed-expired");
    const at0700 = serviceTimeToEpoch("20261212", 7 * 3600, TZ);
    const b = await new RealtimeService(catalonia, rangesStore("20261211"), { fetch: bytesFetch(tuAt(at0700)), env: {}, now: () => (at0700 + 10) * 1000 }).tripUpdates("renfe-rodalies");
    expect(b.coverage).toBe("no-data");
    expect(b.note.reason).toBe("static-feed-expired");
  });
});

describe("R2-3 operator attribution uses route agencies (operator with agencyIds and no id prefixes)", () => {
  /** A TMB-like operator identified ONLY by agency; two stops share stop_code 108. */
  const agencyRegion: RegionConfig = {
    ...catalonia,
    operators: catalonia.operators.map((o) =>
      o.id === "tmb" ? { ...o, staticIdPrefixes: [], agencyIds: ["AG_BUS"] } : o.id === "fgc" ? { ...o, staticIdPrefixes: [], agencyIds: ["AG_F"] } : o,
    ),
    // An operator identified only by agency has no stop-id prefixes to route feeds by.
    realtimeFeeds: catalonia.realtimeFeeds.map((f) => (f.operatorId === "tmb" ? { ...f, stopIdPrefixes: undefined } : f)),
  };
  const stop = (stopId: string) => ({ stopId, stopCode: "108", name: stopId, lat: 41.39, lon: 2.15, locationType: 0, parentStation: null, feedId: "x" });
  const route = (routeId: string, agencyId: string) => ({ routeId, agencyId, agencyName: agencyId, shortName: "V15", longName: null, routeType: 3, color: null, feedId: "x" });

  it("stop_code resolution keeps the stop served by the operator's agency", async () => {
    const base = buildFakeStore();
    const store: StaticStore = {
      ...base,
      findStopsByCode: (c: string) => (c === "108" ? [stop("S_BUS"), stop("S_OTHER")] : []),
      childStops: () => [],
      routesServingStops: (ids: string[]) => (ids.includes("S_BUS") ? [route("R_BUS", "AG_BUS")] : ids.includes("S_OTHER") ? [route("R_O", "AG_OTHER")] : []),
      getRoute: (id: string) => (id === "R_BUS" ? route("R_BUS", "AG_BUS") : id === "R_O" ? route("R_O", "AG_OTHER") : base.getRoute(id)),
    };
    // SYNTHETIC payload in the documented iBus shape.
    const s = new RealtimeService(agencyRegion, store, {
      fetch: (() => Promise.resolve(new Response(JSON.stringify({ data: { ibus: [{ line: "V15", destination: "X", "t-in-s": 60 }] } })))) as typeof fetch,
      env: { TMB_APP_ID: "a", TMB_APP_KEY: "b" },
      now: () => NOW,
    });
    const snap = await s.stopArrivals("tmb", "108");
    expect(snap.items[0]!.stopId).toBe("S_BUS");
  });
});

function decodeRenfeCatalanTrips(): string[] {
  return decodeFeed(fixture(FX.renfeTu))
    .tripUpdates.map((t) => t.trip.tripId!)
    .filter((id) => id.startsWith("51") && !["5144V77992R4", "5144V25464R2"].includes(id));
}
