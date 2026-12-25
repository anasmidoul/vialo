/**
 * Live-data freshness: cache expiry aligned to the source's publication cadence (cacheSeconds), concurrent readers,
 * upstream failures and stale data. Payloads are SYNTHETIC GTFS-RT messages (no entities) with chosen header times,
 * over the recorded spain-rail fixture store.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { cacheSeconds, MIN_REFRESH_SECONDS, RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { spain } from "../../src/regions/spain.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { buildSpainRailStore, SPAIN_RAIL_FETCHED_AT } from "../helpers/spain-rail-fixture.js";

const { transit_realtime: T } = GtfsRealtimeBindings;
const encode = (timestamp: number): Uint8Array =>
  T.FeedMessage.encode(T.FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "2.0", timestamp }, entity: [] })).finish();

const LD_TU = "https://gtfsrt.renfe.com/trip_updates_LD.pb";
const CER_TU = "https://gtfsrt.renfe.com/trip_updates.pb";
const CER_ALERTS = "https://gtfsrt.renfe.com/alerts.pb";
const T0 = SPAIN_RAIL_FETCHED_AT;
const H0 = Math.floor(T0 / 1000);

/** A Renfe source publishing a new version every `every` s from H0, each served `lag` s after its header time. */
function source(every: number, lag = 3) {
  return (nowMs: number) => H0 + Math.floor((nowMs / 1000 - H0 - lag) / every) * every;
}

async function service(serve: (url: string, nowMs: number) => Uint8Array | Error | null, clock: { ms: number }) {
  const { store } = await buildSpainRailStore();
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const b = serve(url, clock.ms);
    if (b instanceof Error) throw b;
    return b ? new Response(b) : new Response("", { status: 404 });
  }) as unknown as typeof fetch;
  return { rt: new RealtimeService(spainRail, store, { fetch: fetchImpl, env: {}, now: () => clock.ms }), calls };
}

describe("cacheSeconds: when a cached payload expires", () => {
  const ld = { ttlSeconds: 15, updateIntervalSeconds: 15 };
  const at = (headerAgeS: number) => cacheSeconds(ld, H0 - headerAgeS, T0);
  it("without an update interval (or a header): ttlSeconds after the fetch, counted from the fetch", () => {
    expect(cacheSeconds({ ttlSeconds: 15 }, H0, T0)).toBe(15);
    expect(cacheSeconds({ ttlSeconds: 15 }, H0, T0, T0 + 10_000)).toBe(5);
    expect(cacheSeconds(ld, null, T0)).toBe(15);
  });
  it("with one: when the next version is due plus the publication margin, never sooner than the floor nor later than the TTL", () => {
    expect(at(3)).toBe(15); // next due in 12 s + 5 s margin → capped at the TTL
    expect(at(12)).toBe(8);
    expect(at(18)).toBe(MIN_REFRESH_SECONDS); // overdue by 3 s: retried soon, not hammered
  });
  it("a version two intervals old (late or stopped source) falls back to the plain TTL: never faster polling", () => {
    expect(at(30)).toBe(15);
    expect(at(600)).toBe(15);
  });
});

describe("national Renfe feeds: freshness at response time", () => {
  it("a new version is picked up when it is due, not a fixed TTL after the fetch", async () => {
    const clock = { ms: T0 };
    let header = H0 - 12;
    const { rt, calls } = await service((u) => (u === LD_TU ? encode(header) : null), clock);
    const a = await rt.tripUpdates("renfe-ld");
    expect(a.provenance).toMatchObject({ ageSeconds: 12, fromCache: false });
    header = H0 + 3; // Renfe's next version (15 s later)
    clock.ms += 6_000;
    expect((await rt.tripUpdates("renfe-ld")).provenance).toMatchObject({ ageSeconds: 18, fromCache: true });
    clock.ms += 3_000; // 9 s after the fetch: the cached version was due for replacement 8 s after it
    const c = await rt.tripUpdates("renfe-ld");
    expect(c.provenance).toMatchObject({ feedTimestamp: new Date((H0 + 3) * 1000).toISOString(), ageSeconds: 6, fromCache: false });
    expect(calls.filter((u) => u === LD_TU)).toHaveLength(2);
  });

  it("a request every second for 5 minutes: about one download per version, and no answer older than interval + margin", async () => {
    const clock = { ms: T0 };
    const published = source(15);
    const { rt, calls } = await service((u, ms) => (u === LD_TU ? encode(published(ms)) : null), clock);
    const ages: number[] = [];
    for (let i = 0; i < 300; i++, clock.ms += 1000) ages.push((await rt.tripUpdates("renfe-ld")).provenance!.ageSeconds!);
    const fetches = calls.filter((u) => u === LD_TU).length;
    expect(fetches).toBeGreaterThanOrEqual(20); // 300 s / 15 s
    expect(fetches).toBeLessThanOrEqual(25);
    expect(Math.max(...ages)).toBeLessThanOrEqual(15 + 5);
  });

  it("a stalled source is not polled faster than the TTL, and is reported stale once older than staleAfterSeconds", async () => {
    const clock = { ms: T0 };
    const { rt, calls } = await service((u) => (u === LD_TU ? encode(H0 - 2) : null), clock);
    let last;
    for (let i = 0; i < 240; i++, clock.ms += 1000) last = await rt.tripUpdates("renfe-ld");
    expect(calls.filter((u) => u === LD_TU).length).toBeLessThanOrEqual(Math.ceil(240 / 15) + 2);
    expect(last!.coverage).toBe("scheduled-only");
    expect(last!.note.reason).toBe("stale-feed");
    expect(last!.provenance!.ageSeconds).toBeGreaterThan(180);
  });

  it("a cached snapshot that goes stale while cached is reported stale at read time, not as fetched", async () => {
    const clock = { ms: T0 };
    const { rt } = await service((u) => (u === LD_TU ? encode(H0 - 175) : null), clock);
    expect((await rt.tripUpdates("renfe-ld")).note.reason).not.toBe("stale-feed");
    clock.ms += 10_000;
    const b = await rt.tripUpdates("renfe-ld");
    expect(b.provenance).toMatchObject({ fromCache: true, ageSeconds: 185 });
    expect(b.note.reason).toBe("stale-feed");
    expect(b.coverage).toBe("scheduled-only");
  });

  it("concurrent requests from the three Cercanías readers share one download of Renfe's national file", async () => {
    const clock = { ms: T0 };
    const { rt, calls } = await service((u) => (u === CER_TU ? encode(H0 - 4) : null), clock);
    const ops = ["renfe-rodalies", "renfe-cercanias-madrid", "renfe-cercanias"];
    const snaps = await Promise.all(Array.from({ length: 30 }, (_, i) => rt.tripUpdates(ops[i % 3]!)));
    expect(calls.filter((u) => u === CER_TU)).toHaveLength(1);
    expect(new Set(snaps.map((s) => s.provenance!.fetchedAt)).size).toBe(1);
  });

  it("a payload reused from the shared download expires on its own schedule: a second reader does not restart the clock", async () => {
    const clock = { ms: T0 };
    let header = H0 - 10;
    const { rt, calls } = await service((u) => (u === CER_TU ? encode(header) : null), clock);
    await rt.tripUpdates("renfe-rodalies"); // keeps it until 15 s after the fetch (next version due 20 - 10 + 5 s)
    clock.ms += 12_000;
    expect((await rt.tripUpdates("renfe-cercanias")).provenance).toMatchObject({ ageSeconds: 22 }); // shared download
    header = H0 + 10;
    clock.ms += 4_000; // 16 s after the download
    const c = await rt.tripUpdates("renfe-cercanias");
    expect(c.provenance).toMatchObject({ fromCache: false, ageSeconds: 6 });
    expect(calls.filter((u) => u === CER_TU)).toHaveLength(2);
  });

  it("Cercanías alerts are refreshed with the file they are written with (about every 20 s), not once a minute", async () => {
    const clock = { ms: T0 };
    const published = source(20);
    const { rt, calls } = await service((u, ms) => (u === CER_ALERTS ? encode(published(ms)) : null), clock);
    const ages: number[] = [];
    for (let i = 0; i < 120; i++, clock.ms += 1000) ages.push((await rt.alerts("renfe-rodalies")).provenance!.ageSeconds!);
    expect(calls.filter((u) => u === CER_ALERTS).length).toBeGreaterThanOrEqual(6);
    expect(Math.max(...ages)).toBeLessThanOrEqual(20 + 5);
  });

  it("an upstream failure after good data answers no-data with the reason: the earlier snapshot is not presented as current", async () => {
    const clock = { ms: T0 };
    let down = false;
    const { rt } = await service((u) => (u !== LD_TU ? null : down ? new TypeError("fetch failed") : encode(H0 - 5)), clock);
    expect((await rt.tripUpdates("renfe-ld")).provenance).not.toBeNull();
    down = true;
    clock.ms += 16_000;
    const b = await rt.tripUpdates("renfe-ld");
    expect(b).toMatchObject({ coverage: "no-data", provenance: null, items: [] });
    expect(b.note.reason).toBe("fetch-failed");
  });

  it("an HTTP error is no-data too, and the next due fetch recovers", async () => {
    const clock = { ms: T0 };
    let status = 503;
    const { store } = await buildSpainRailStore();
    const fetchImpl = (async () => (status === 200 ? new Response(encode(Math.floor(clock.ms / 1000) - 2)) : new Response("", { status }))) as unknown as typeof fetch;
    const rt = new RealtimeService(spainRail, store, { fetch: fetchImpl, env: {}, now: () => clock.ms });
    expect((await rt.tripUpdates("renfe-ld")).note.reason).toBe("fetch-failed");
    status = 200;
    clock.ms += 16_000; // past the failure cache
    expect((await rt.tripUpdates("renfe-ld")).provenance).toMatchObject({ ageSeconds: 2, fromCache: false });
  });
});

describe("which feeds use the aligned expiry", () => {
  const renfeNational = (r: RegionConfig) => r.realtimeFeeds.filter((f) => f.transport.kind === "gtfs-rt-url" && f.transport.url.startsWith("https://gtfsrt.renfe.com/"));
  it("every national Renfe feed of the spain and spain-rail regions: measured interval, TTL cap ≤ interval, stale after ≥ 9 intervals", () => {
    for (const r of [spain, spainRail]) {
      const feeds = renfeNational(r);
      expect(feeds.length).toBeGreaterThanOrEqual(5);
      for (const f of feeds) {
        expect([f.id, f.updateIntervalSeconds]).toEqual([f.id, f.id.startsWith("renfe-ld-") ? 15 : 20]);
        expect(f.ttlSeconds).toBeLessThanOrEqual(f.updateIntervalSeconds!);
        expect(f.ttlSeconds).toBeGreaterThanOrEqual(MIN_REFRESH_SECONDS);
        expect(f.staleAfterSeconds).toBeGreaterThanOrEqual(9 * f.updateIntervalSeconds!);
      }
    }
  });
  it("the Catalonia and Madrid regions are unchanged: no feed has an interval, so each keeps its plain TTL", () => {
    for (const r of [catalonia, madrid]) {
      for (const f of r.realtimeFeeds) {
        expect([r.id, f.id, f.updateIntervalSeconds]).toEqual([r.id, f.id, undefined]);
        expect(cacheSeconds(f, H0 - 1, T0)).toBe(f.ttlSeconds);
      }
    }
  });
  it("in the spain region, only Renfe's national feeds have one (FGC, AMB, TMB, EMT keep their TTLs)", () => {
    const withInterval = spain.realtimeFeeds.filter((f) => f.updateIntervalSeconds !== undefined).map((f) => f.id);
    expect(withInterval.sort()).toEqual(renfeNational(spain).map((f) => f.id).sort());
  });
});
