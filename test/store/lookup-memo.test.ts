import Database from "better-sqlite3";
import { beforeAll, describe, expect, it } from "vitest";
import { routeServiceEnds } from "../../src/store/ingest.js";
import type { SqliteStore } from "../../src/store/sqlite-store.js";
import { buildRenfeFixtureStore, SLICE_DATE } from "../helpers/store-fixture.js";

let store: SqliteStore;
beforeAll(async () => {
  store = (await buildRenfeFixtureStore()).sqlite;
}, 120_000);

describe("memoized timetable lookups (live data repeats them every feed refresh)", () => {
  const TRIP = "ROD_5144V28389R2";

  it("return the same frozen rows on every call, so no caller can change a shared one", () => {
    const trip = store.getTrip(TRIP)!;
    expect(trip.tripId).toBe(TRIP);
    expect(store.getTrip(TRIP)).toBe(trip);
    expect(Object.isFrozen(trip)).toBe(true);
    const st = store.tripStopTimes(TRIP);
    expect(st.length).toBeGreaterThan(1);
    expect(store.tripStopTimes(TRIP)).toBe(st);
    expect(Object.isFrozen(st) && st.every((r) => Object.isFrozen(r))).toBe(true);
    expect(() => (st as unknown as unknown[]).push(st[0])).toThrow(TypeError);
    // The slice publishes no train numbers: an unknown number is memoized as an empty, frozen list.
    const none = store.tripsByShortName("00000");
    expect(none).toEqual([]);
    expect(store.tripsByShortName("00000")).toBe(none);
    expect(Object.isFrozen(none)).toBe(true);
  });

  it("answer a missing trip and an inactive date like the store does (memoized too)", () => {
    expect(store.getTrip("NO_SUCH_TRIP")).toBeUndefined();
    expect(store.getTrip("NO_SUCH_TRIP")).toBeUndefined();
    expect(store.tripStopTimes("NO_SUCH_TRIP")).toEqual([]);
    const service = store.getTrip(TRIP)!.serviceId;
    expect(store.isServiceActive(service, SLICE_DATE)).toBe(true);
    expect(store.isServiceActive(service, "19990101")).toBe(false);
    expect(store.isServiceActive(service, SLICE_DATE)).toBe(true);
  });
});

describe("route service ends computed at ingest", () => {
  it("are stored in meta and equal the scan a store without them runs", () => {
    const db = new Database(store.path, { readonly: true });
    try {
      const row = db.prepare("SELECT value FROM meta WHERE key = 'route-service-ends'").get() as { value: string } | undefined;
      expect(row).toBeDefined();
      const scanned = routeServiceEnds(db);
      expect(scanned.length).toBeGreaterThan(0);
      expect(JSON.parse(row!.value)).toEqual(scanned);
      expect(store.routeServiceEndsForIdPrefix("ROD_")).toEqual(scanned.filter((r) => r.routeId.startsWith("ROD_")));
    } finally {
      db.close();
    }
  });
});
