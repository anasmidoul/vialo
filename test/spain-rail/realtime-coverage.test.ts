/**
 * Renfe real-time coverage rules (docs/spain-rail.md, "Real-time coverage"): alert freshness on the recorded
 * 2026-12-16 17:40:13Z snapshot (Renfe, CC BY 4.0), and SYNTHETIC GTFS-RT payloads (built with the official
 * bindings, labelled as such) on the fixture's real trip ids for the night-time service-day gate, the núcleo gap
 * and the stalled LD header. Each synthetic case reproduces a pattern measured on Renfe's live feeds that day.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { describe, expect, it } from "vitest";
import { correctRenfeLd } from "../../src/realtime/adapters/renfe-ld.js";
import { decodeFeed } from "../../src/realtime/gtfs-rt-decode.js";
import { buildOverlayFromSnapshots } from "../../src/realtime/overlay.js";
import { RealtimeService } from "../../src/realtime/service.js";
import type { RtSnapshot, RtTripUpdate } from "../../src/realtime/types.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { buildSpainRailStore, SPAIN_RAIL_FETCHED_AT, spainRailSnapshot, spainRailTrains } from "../helpers/spain-rail-fixture.js";

const { transit_realtime: T } = GtfsRealtimeBindings;
const CER_OPS = ["renfe-rodalies", "renfe-cercanias-madrid", "renfe-cercanias"];

/** SYNTHETIC GTFS-RT FeedMessage bytes. */
function encode(entity: Record<string, unknown>[], timestamp: number): Uint8Array {
  return T.FeedMessage.encode(T.FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "2.0", timestamp }, entity })).finish();
}

/** A RealtimeService whose fetch serves the current bytes per URL (mutable), clock at `clock.ms`. */
async function service(bytes: Record<string, Uint8Array>, clock: { ms: number }) {
  const { store } = await buildSpainRailStore();
  const fetchImpl = (async (u: string) => (bytes[u] ? new Response(bytes[u]) : new Response("", { status: 404 }))) as unknown as typeof fetch;
  return new RealtimeService(spainRail, store, { fetch: fetchImpl, env: {}, now: () => clock.ms });
}

describe("alert freshness (recorded alerts.pb, header 19 s old at fetch)", () => {
  it("a current Renfe alert feed is live for each Cercanías network; its selectors resolve", async () => {
    const { realtime } = await spainRailTrains();
    for (const op of CER_OPS) {
      const s = await realtime.alerts(op);
      expect([op, s.coverage, s.note.reason]).toEqual([op, "live", null]);
      expect(s.provenance!.ageSeconds).toBe(19);
      expect(s.resolution!.informedEntityResolutionRate).toBe(1);
      expect(s.items.length).toBeGreaterThan(0);
    }
  });

  it("the same bytes read after 600 s (header 619 s old) are stale: not live", async () => {
    const { realtime } = await spainRailTrains(600_000);
    for (const op of CER_OPS) {
      const s = await realtime.alerts(op);
      expect([s.coverage, s.note.reason]).toEqual(["scheduled-only", "stale-feed"]);
    }
  });
});

describe("AV/LD service-day gate at night (SYNTHETIC, the 2026-12-16 22:28Z pattern)", () => {
  // 23:30 in Madrid: three evening trains running with a delay, four bare cancellations of morning trains whose
  // calendar also runs tomorrow (the service day cannot be told: start-date-ambiguous).
  const nowMs = Date.UTC(2026, 11, 16, 22, 30, 0);
  const running = ["0118112026-12-15", "1394612026-12-15", "1809612026-12-15"];
  const morning = ["0948012026-12-15", "1412312026-12-15", "3439212026-12-15", "3709212026-12-15"];
  const tu = (cancelled: string[]) =>
    encode(
      [
        ...running.map((id) => ({ id: `TUUPDATE_${id}`, tripUpdate: { trip: { tripId: id, scheduleRelationship: "SCHEDULED" }, delay: 600 } })),
        ...cancelled.map((id) => ({ id: `TUCANCEL_${id}`, tripUpdate: { trip: { tripId: id, scheduleRelationship: "CANCELED" } } })),
      ],
      nowMs / 1000 - 10,
    );
  const URL = "https://gtfsrt.renfe.com/trip_updates_LD.pb";

  it("entries whose trip is known but whose day is ambiguous are left out, not counted against the gate", async () => {
    const s = await (await service({ [URL]: tu(morning) }, { ms: nowMs })).tripUpdates("renfe-ld");
    expect(s.resolution).toMatchObject({ tripsTotal: 7, tripsResolved: 3, unresolvedReasons: { "start-date-ambiguous": 4 } });
    expect(s.coverage).toBe("live");
    expect(s.note.detail).toContain("4 entries left out");
    expect(s.items.filter((i) => i.tripId !== null).map((i) => i.startDate)).toEqual(["20261216", "20261216", "20261216"]);
  });

  it("unknown trip ids still fail the gate (it keeps guarding against id-scheme changes)", async () => {
    const s = await (await service({ [URL]: tu(morning.map((id) => `99${id.slice(2)}`)) }, { ms: nowMs })).tripUpdates("renfe-ld");
    expect([s.coverage, s.note.reason]).toEqual(["scheduled-only", "low-resolution-rate"]);
  });
});

describe("a núcleo missing from one Cercanías snapshot (SYNTHETIC, the 2026-12-16 22:37Z pattern)", () => {
  const URL = "https://gtfsrt.renfe.com/trip_updates.pb";
  const t0 = SPAIN_RAIL_FETCHED_AT / 1000 - 5;
  const madrid = { id: "TUUPDATE_1049X19708C5", tripUpdate: { trip: { tripId: "1049X19708C5" }, delay: 120 } };
  const rodalies = { id: "TUUPDATE_5149X25448R2", tripUpdate: { trip: { tripId: "5149X25448R2" }, delay: 180 } };

  it("keeps the previous snapshot, with its own age, while it is within staleAfterSeconds; never past it", async () => {
    const clock = { ms: SPAIN_RAIL_FETCHED_AT };
    const bytes: Record<string, Uint8Array> = { [URL]: encode([madrid, rodalies], t0) };
    const rt = await service(bytes, clock);
    const first = await rt.tripUpdates("renfe-cercanias-madrid");
    expect([first.coverage, first.items.length]).toEqual(["live", 1]);

    // 60 s later Madrid is missing from the file; Rodalies is still there.
    clock.ms += 60_000;
    bytes[URL] = encode([rodalies], t0 + 60);
    const gap = await rt.tripUpdates("renfe-cercanias-madrid");
    expect([gap.coverage, gap.items.length, gap.provenance!.feedTimestamp]).toEqual(["live", 1, new Date(t0 * 1000).toISOString()]);
    expect(gap.provenance!.ageSeconds).toBe(65);
    expect(gap.corrections?.some((c) => c.startsWith("gap:"))).toBe(true);
    expect((await rt.tripUpdates("renfe-rodalies")).corrections ?? []).toEqual([]);

    // Past 180 s the old snapshot is no longer used: the empty one answers.
    clock.ms += 140_000;
    bytes[URL] = encode([rodalies], t0 + 200);
    const later = await rt.tripUpdates("renfe-cercanias-madrid");
    expect([later.coverage, later.note.reason, later.items.length]).toEqual(["scheduled-only", "no-trip-updates", 0]);
  });
});

describe("LD vehicle-positions header: the known 1 h offset vs a feed stalled for an hour", () => {
  const vp = decodeFeed(spainRailSnapshot("vehicle_positions_LD_20261216T174013Z.pb"));
  const tu = decodeFeed(spainRailSnapshot("trip_updates_LD_20261216T174013Z.pb"));

  it("corrected when the trip-updates header of the same moment agrees", () => {
    const out = correctRenfeLd(vp, SPAIN_RAIL_FETCHED_AT, { companionHeader: tu.timestamp, unchangedForS: 0, staleAfterS: 180 });
    expect(out.feed.timestamp).toBe(vp.timestamp! + 3600);
  });

  it("not corrected when the raw header has not changed for longer than staleAfterSeconds", () => {
    const out = correctRenfeLd(vp, SPAIN_RAIL_FETCHED_AT, { unchangedForS: 181, staleAfterS: 180 });
    expect(out.feed.timestamp).toBe(vp.timestamp);
    expect(out.corrections.find((c) => c.startsWith("header-clock:"))).toMatch(/NOT moved forward.*181 s/);
  });

  it("not corrected when it disagrees with the trip-updates header (the positions stopped an hour ago)", () => {
    const out = correctRenfeLd(vp, SPAIN_RAIL_FETCHED_AT, { companionHeader: tu.timestamp! + 3600 });
    expect(out.feed.timestamp).toBe(vp.timestamp);
  });
});

describe("one trip as a bare cancellation and as an update (Renfe AV/LD, 71852 and 18035 in the recording)", () => {
  it("the update wins in the overlay whatever the order", async () => {
    const { realtime } = await spainRailTrains();
    const snap = (await realtime.tripUpdates("renfe-ld")) as RtSnapshot<RtTripUpdate>;
    const both = snap.items.filter((i) => i.tripId === "LD_1803512026-12-15");
    expect(new Set(both.map((i) => i.scheduleRelationship))).toEqual(new Set(["CANCELED", "SCHEDULED"]));
    for (const items of [snap.items, [...snap.items].reverse()]) {
      const state = buildOverlayFromSnapshots([{ ...snap, items }]).get("LD_1803512026-12-15", both[0]!.startDate!)!;
      expect(state.canceled).toBe(false);
      expect(state.delays.length + state.skippedStopSequences.length).toBeGreaterThan(0);
    }
  });
});

describe("train_status on the recording: skipped stops, contradicting data, cancelled trains", () => {
  it("stops the feed marks SKIPPED are flagged, get no estimate and are never the next stop (MD 18035)", async () => {
    const { svc } = await spainRailTrains();
    const t = (await svc.status({ trainNumber: "18035" })).trains[0]!;
    const skipped = t.stops!.filter((s) => s.skipped);
    expect(skipped.map((s) => s.stopId)).toEqual(["ROD_18000", "ROD_17000"]);
    expect(skipped.every((s) => s.estimatedArrival === null && s.estimatedDeparture === null)).toBe(true);
    expect(t.delaySeconds).not.toBeNull();
    expect(["ROD_18000", "ROD_17000"]).not.toContain(t.nextStop!.stopId);
    expect(t.noteCodes).toContainEqual({ code: "skipped-stops", n: 2 });
  });

  it("a fresh position a stop behind timetable + delay by > 15 min: the delay is not used, no estimate is invented (R11 15262)", async () => {
    const { svc } = await spainRailTrains();
    const r = await svc.status({ trainNumber: "15262", language: "en" });
    const t = r.trains[0]!;
    expect(t.delayConflict).toMatchObject({ reason: "position-behind", feedDelaySeconds: 0, stopName: "Figueres" });
    expect(t.delayConflict!.atLeastSeconds!).toBeGreaterThan(900);
    expect([t.delaySeconds, t.delayLabel]).toEqual([null, "NO LIVE DATA"]);
    expect(t.nextStop).toMatchObject({ stopId: t.delayConflict!.stopId, estimatedArrival: null, label: "NO LIVE DATA", source: "vehicle-report" });
    expect(t.position!.class).toBe("reported");
    expect(r.summary).toMatch(/delay unclear/);
    expect(r.summary).not.toMatch(/on time/);
  });

  it("a delay observed further along than the position keeps the delay and marks the position old (R11 15876, LD twin +21 min)", async () => {
    const { svc } = await spainRailTrains();
    const t = (await svc.snapshot()).trains.find((x) => x.key === "renfe-rodalies|15876|20261216")!;
    expect([t.delaySeconds, t.delayConflict, t.position!.class]).toEqual([1260, undefined, "stale"]);
    expect(t.noteCodes.map((c) => c.code)).toContain("position-behind");
  });

  it("a leftover entry after the final arrival shows no live delay (C3 80903)", async () => {
    const { svc } = await spainRailTrains();
    const t = (await svc.status({ trainNumber: "80903" })).trains[0]!;
    expect([t.state, t.delaySeconds, t.delayLabel]).toEqual(["finished", null, "NO LIVE DATA"]);
  });

  it("a position reported for a cancelled train gets its own note, not 'past its arrival' (R4 77650)", async () => {
    const { svc } = await spainRailTrains();
    const t = (await svc.status({ trainNumber: "77650" })).trains[0]!;
    expect(t.state).toBe("cancelled");
    expect(t.noteCodes.map((c) => c.code)).toEqual(["position-cancelled"]);
  });

  it("cancelled_only lists the cancelled trains once each, with departure time and feed age", async () => {
    const { svc } = await spainRailTrains();
    const r = await svc.status({ cancelledOnly: true, limit: 100, language: "en" });
    expect(r.trains.length).toBeGreaterThan(0);
    expect(r.trains.every((t) => t.state === "cancelled")).toBe(true);
    expect(r.totalMatching).toBe((await svc.snapshot()).counts.cancelled);
    expect(r.summary).not.toMatch(/CANCELLED · CANCELLED/);
    expect(r.summary).toMatch(/^\d+ train\(s\) reported cancelled in the live feeds \(live data \d+ s old\):/);
    expect(r.feedAgeSeconds).toBeGreaterThan(0);
    const rodalies = await svc.status({ cancelledOnly: true, product: "Rodalies", limit: 100 });
    expect(rodalies.trains.every((t) => t.product === "Rodalies")).toBe(true);
  });
});
describe("a published delay of about minus one day is a service-day mix-up (SYNTHETIC, the 2026-12-17 00:04 pattern)", () => {
  it("the delay that remains is kept; the day stays when the named trip's own run is the one under way (no double move); ordinary delays are untouched", async () => {
    const URL = "https://gtfsrt.renfe.com/trip_updates.pb";
    const ts = SPAIN_RAIL_FETCHED_AT / 1000 - 5;
    const bytes = {
      [URL]: encode(
        [
          { id: "A", tripUpdate: { trip: { tripId: "5149X25448R2" }, delay: -86100, stopTimeUpdate: [{ stopId: "71801", arrival: { delay: -86100 } }] } },
          { id: "B", tripUpdate: { trip: { tripId: "5149X25450R2" }, delay: 10200 } },
        ],
        ts,
      ),
    };
    const s = await (await service(bytes, { ms: SPAIN_RAIL_FETCHED_AT })).tripUpdates("renfe-rodalies");
    const [a, b] = s.items;
    // 5149X25448R2 runs only on the 16th and is under way at 17:40: that run is the one 5 min late. (A trip id of the
    // next day naming a train still on today's run moves to today's trip: test/spain-rail/consistency.test.ts.)
    expect([a!.startDate, a!.tripDelay, a!.stopTimeUpdates[0]!.arrivalDelay]).toEqual(["20261216", 300, 300]);
    expect([b!.startDate, b!.tripDelay]).toEqual(["20261216", 10200]);
    expect(s.resolution!.unresolvedReasons["delay-day-shifted"]).toBe(1);
  });
});
