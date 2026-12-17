/**
 * correctRenfeLd: the quirks of Renfe's AV/LD/MD GTFS-RT feeds, on the recorded 2026-12-16 snapshots
 * (test/fixtures/spain-rail/rt, Renfe, CC BY 4.0) and on small synthetic feeds for the negative cases.
 */
import { describe, expect, it } from "vitest";
import { correctRenfeLd, RENFE_HEADER_TOLERANCE_S } from "../../src/realtime/adapters/renfe-ld.js";
import { decodeFeed, type DecodedFeed } from "../../src/realtime/gtfs-rt-decode.js";
import { SPAIN_RAIL_FETCHED_AT, spainRailSnapshot } from "../helpers/spain-rail-fixture.js";

const tu = decodeFeed(spainRailSnapshot("trip_updates_LD_20261216T174013Z.pb"));
const vp = decodeFeed(spainRailSnapshot("vehicle_positions_LD_20261216T174013Z.pb"));
const fetchedS = SPAIN_RAIL_FETCHED_AT / 1000;

function synthetic(over: Partial<DecodedFeed> = {}): DecodedFeed {
  return { ...vp, tripUpdates: [], vehiclePositions: vp.vehiclePositions.slice(0, 2), alerts: [], ...over };
}

describe("Renfe LD quirks, recorded snapshots", () => {
  it("vehicle positions: header one hour behind, no per-vehicle timestamps → header moved forward 3600 s", () => {
    expect(vp.vehiclePositions.every((v) => v.timestamp === null)).toBe(true);
    expect(fetchedS - vp.timestamp!).toBeGreaterThan(3600 - RENFE_HEADER_TOLERANCE_S);
    const out = correctRenfeLd(vp, SPAIN_RAIL_FETCHED_AT);
    expect(out.feed.timestamp).toBe(vp.timestamp! + 3600);
    expect(Math.abs(fetchedS - out.feed.timestamp!)).toBeLessThanOrEqual(RENFE_HEADER_TOLERANCE_S);
    expect(out.corrections.some((c) => c.startsWith("header-clock:"))).toBe(true);
  });

  it("vehicle positions: repeated entity ids (coupled portions) are kept and counted, never merged", () => {
    const ids = vp.vehiclePositions.map((v) => v.entityId);
    expect(new Set(ids).size).toBeLessThan(ids.length);
    const out = correctRenfeLd(vp, SPAIN_RAIL_FETCHED_AT);
    expect(out.corrections.some((c) => c.startsWith("shared-ids:"))).toBe(true);
    // Only exact repeats (same id, trip and coordinates) may go.
    const key = (v: DecodedFeed["vehiclePositions"][number]) => `${v.entityId}|${v.trip?.tripId}|${v.lat}|${v.lon}`;
    expect(out.feed.vehiclePositions.length).toBe(new Set(vp.vehiclePositions.map(key)).size);
  });

  it("trip updates: fresh header left alone, unreliable stop times dropped, delays kept", () => {
    expect(Math.abs(fetchedS - tu.timestamp!)).toBeLessThan(RENFE_HEADER_TOLERANCE_S);
    const out = correctRenfeLd(tu, SPAIN_RAIL_FETCHED_AT);
    expect(out.feed.timestamp).toBe(tu.timestamp);
    expect(out.corrections.some((c) => c.startsWith("header-clock:"))).toBe(false);
    const stus = out.feed.tripUpdates.flatMap((t) => t.stopTimeUpdates);
    expect(stus.length).toBeGreaterThan(0);
    expect(stus.every((s) => s.arrival?.time == null && s.departure?.time == null)).toBe(true);
    // A published time was present and is reported as ignored.
    expect(tu.tripUpdates.some((t) => t.stopTimeUpdates.some((s) => s.arrival?.time != null || s.departure?.time != null))).toBe(true);
    expect(out.corrections.some((c) => c.startsWith("stop-times:"))).toBe(true);
    // Every delay survives: the stop's own, or failing that the trip's.
    const firstOf = new Map<string, DecodedFeed["tripUpdates"][number]>();
    for (const t of tu.tripUpdates) if (!firstOf.has(`${t.entityId}|${t.trip.tripId}`)) firstOf.set(`${t.entityId}|${t.trip.tripId}`, t);
    for (const t of out.feed.tripUpdates) {
      const orig = firstOf.get(`${t.entityId}|${t.trip.tripId}`)!;
      expect(t.delay).toBe(orig.delay);
      t.stopTimeUpdates.forEach((s, i) => {
        const o = orig.stopTimeUpdates[i]!;
        if (o.arrival) expect(s.arrival!.delay).toBe(o.arrival.delay ?? orig.delay);
        if (o.departure) expect(s.departure!.delay).toBe(o.departure.delay ?? orig.delay);
      });
    }
  });

  it("trip updates: identical repeats (same entity id and trip) dropped once each", () => {
    const keys = tu.tripUpdates.map((t) => `${t.entityId}|${t.trip.tripId}`);
    const repeats = keys.length - new Set(keys).size;
    expect(repeats).toBeGreaterThan(0);
    const out = correctRenfeLd(tu, SPAIN_RAIL_FETCHED_AT);
    expect(out.feed.tripUpdates.length).toBe(keys.length - repeats);
    expect(out.corrections).toContain(`duplicates: ${repeats} repeated trip update(s) dropped.`);
  });
});

describe("Renfe LD quirks, synthetic negatives", () => {
  it("no header correction when any entity carries its own timestamp", () => {
    const feed = synthetic({ vehiclePositions: vp.vehiclePositions.slice(0, 2).map((v, i) => (i === 0 ? { ...v, timestamp: fetchedS - 5 } : v)) });
    expect(correctRenfeLd(feed, SPAIN_RAIL_FETCHED_AT).feed.timestamp).toBe(feed.timestamp);
  });

  it("no header correction when the lag is not a whole-hour offset (a really stale feed stays stale)", () => {
    for (const lag of [600, 1800, 3600 + RENFE_HEADER_TOLERANCE_S + 30, 5400]) {
      const feed = synthetic({ timestamp: fetchedS - lag });
      const out = correctRenfeLd(feed, SPAIN_RAIL_FETCHED_AT);
      expect(out.feed.timestamp).toBe(fetchedS - lag);
      expect(out.corrections.some((c) => c.startsWith("header-clock:"))).toBe(false);
    }
  });

  it("a two-hour offset (summer time) is also recognised", () => {
    const out = correctRenfeLd(synthetic({ timestamp: fetchedS - 7200 + 30 }), SPAIN_RAIL_FETCHED_AT);
    expect(out.feed.timestamp).toBe(fetchedS + 30);
  });
});

describe("LD positions header vs the file's HTTP Last-Modified (Renfe's server clock)", () => {
  // Observed 2026-12-16 23:04Z, 2026-12-17 07:31Z and 09:15Z: both LD files carry the same Last-Modified, equal to
  // the trip-updates header and to the positions header + 3600 s (± 2 s).
  it("a current file (Last-Modified = header + 3600 s) is corrected", () => {
    const out = correctRenfeLd(vp, SPAIN_RAIL_FETCHED_AT, { lastModifiedS: vp.timestamp! + 3601 });
    expect(out.feed.timestamp).toBe(vp.timestamp! + 3600);
  });

  it("a file stalled for an hour is not made current, even beside a current trip-updates header (the 2 h branch)", () => {
    // Written 1 h before the fetch: its header is 2 h behind, so +7200 s would make it look current.
    const writtenS = fetchedS - 3600;
    const feed = synthetic({ timestamp: writtenS - 3600 });
    expect(correctRenfeLd(feed, SPAIN_RAIL_FETCHED_AT, { companionHeader: fetchedS - 5 }).feed.timestamp).toBe(fetchedS);
    const out = correctRenfeLd(feed, SPAIN_RAIL_FETCHED_AT, { companionHeader: fetchedS - 5, lastModifiedS: writtenS });
    expect(out.feed.timestamp).toBe(writtenS - 3600);
    expect(out.corrections.find((c) => c.startsWith("header-clock:"))).toMatch(/NOT moved forward: the file was last modified 3600 s before the fetch/);
  });

  it("through the adapter on a cold process (no history, no trip-updates header): an old Last-Modified keeps the positions stale", async () => {
    const { RealtimeService } = await import("../../src/realtime/service.js");
    const { spainRail } = await import("../../src/regions/spain-rail.js");
    const { buildSpainRailStore } = await import("../helpers/spain-rail-fixture.js");
    const { store } = await buildSpainRailStore();
    const bytes = spainRailSnapshot("vehicle_positions_LD_20261216T174013Z.pb");
    const at = (lmS: number) => {
      const f = (async (u: string) =>
        u.endsWith("/vehicle_positions_LD.pb")
          ? new Response(bytes, { headers: { "last-modified": new Date(lmS * 1000).toUTCString() } })
          : new Response("", { status: 404 })) as unknown as typeof fetch;
      return new RealtimeService(spainRail, store, { fetch: f, env: {}, now: () => (vp.timestamp! + 7200) * 1000 }).vehiclePositions("renfe-ld");
    };
    // Fetched 2 h after the raw header: current if the file was just written, stale if it was written 1 h ago.
    expect((await at(vp.timestamp! + 7200)).coverage).toBe("live");
    const stalled = await at(vp.timestamp! + 3600);
    expect([stalled.coverage, stalled.note.reason]).toEqual(["scheduled-only", "stale-feed"]);
  });
});
