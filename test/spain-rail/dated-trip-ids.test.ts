/**
 * Renfe AV/LD trip ids embed the start date of a calendar period that Renfe's daily file renames (measured: 0 of
 * the 220 live ids of 2026-12-17 07:31Z are in the 2026-12-16 file, 220 of 220 in the 2026-12-17 one; by number +
 * variant on the service day the 16th's file has 220, 218 with the same timetable). Here the recorded 17:40Z
 * trip updates (Renfe, CC BY 4.0) get the date part of every id rewritten (SYNTHETIC: as the next day's file names
 * them), and the fixture store plays a store built from the previous file.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { describe, expect, it } from "vitest";
import { RealtimeService } from "../../src/realtime/service.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import type { SqliteStore } from "../../src/store/sqlite-store.js";
import { buildSpainRailStore, SPAIN_RAIL_FETCHED_AT, spainRailSnapshot } from "../helpers/spain-rail-fixture.js";

const { transit_realtime: T } = GtfsRealtimeBindings;
const URL = "https://gtfsrt.renfe.com/trip_updates_LD.pb";

/** The recorded LD trip updates with every trip id's date part replaced (SYNTHETIC ids, real entities). */
function renamed(date: string) {
  const msg = T.FeedMessage.toObject(T.FeedMessage.decode(spainRailSnapshot("trip_updates_LD_20261216T174013Z.pb"))) as {
    entity: Array<{ tripUpdate: { trip: { tripId: string } } }>;
  };
  for (const e of msg.entity) {
    e.tripUpdate.trip.tripId = e.tripUpdate.trip.tripId.slice(0, 6) + date;
  }
  return T.FeedMessage.encode(T.FeedMessage.fromObject(msg)).finish();
}

/** The fixture store, its renfe-ld file dated `fileAt` (Last-Modified). */
function storeFrom(store: SqliteStore, fileAt: string): SqliteStore {
  const p = store.provenance();
  return Object.create(store, {
    provenance: { value: () => ({ ...p, feeds: p.feeds.map((f) => (f.feedId === "renfe-ld" ? { ...f, sourceLastModified: fileAt } : f)) }) },
  }) as SqliteStore;
}

async function ld(bytes: Uint8Array, fileAt: string) {
  const { store } = await buildSpainRailStore();
  const fetchImpl = (async (u: string) => (u === URL ? new Response(bytes) : new Response("", { status: 404 }))) as unknown as typeof fetch;
  return new RealtimeService(spainRail, storeFrom(store, fileAt), { fetch: fetchImpl, env: {}, now: () => SPAIN_RAIL_FETCHED_AT }).tripUpdates("renfe-ld");
}

describe("Renfe AV/LD ids from a newer daily file", () => {
  it("are matched by train number + variant on the same trip and service day as the store's own ids", async () => {
    const own = await ld(spainRailSnapshot("trip_updates_LD_20261216T174013Z.pb"), "2026-12-16T00:09:00Z");
    const next = await ld(renamed("2026-12-18"), "2026-12-16T00:09:00Z");
    expect(next.coverage).toBe("live");
    expect(next.items.map((i) => [i.tripId, i.startDate, i.tripDelay])).toEqual(own.items.map((i) => [i.tripId, i.startDate, i.tripDelay]));
    expect(next.resolution!.tripsResolved).toBe(own.resolution!.tripsResolved);
    expect(next.resolution!.unresolvedReasons["trip-matched-by-train-number"]).toBe(own.resolution!.tripsResolved);
    expect(next.note.detail).toMatch(/matched by train number/);
    // Each variant keeps its own trip: 00192 runs as variants 1 and 2 (different pickup rules), both still told apart.
    expect(next.items.filter((i) => i.rtTripId?.startsWith("00192")).map((i) => i.tripId)).toEqual(["LD_0019212026-12-16", "LD_0019222026-12-16"]);
  });

  it("with a store file over 48 h old they are not matched: no live data, timetable out of date", async () => {
    const s = await ld(renamed("2026-12-18"), "2026-12-14T17:00:00Z");
    expect([s.coverage, s.note.reason]).toEqual(["no-data", "static-feed-expired"]);
    expect(s.items.every((i) => i.tripId === null)).toBe(true);
  });
});
