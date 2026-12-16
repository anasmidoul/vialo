/**
 * Renfe's Cercanías GTFS-RT is one national feed read by three network operators (Rodalies, Cercanías Madrid,
 * the other núcleos), each within its own scope: it is fetched and decoded once per TTL, and each operator
 * keeps only its núcleo's trips (recorded 2026-12-16 snapshots, CC BY 4.0).
 */
import { describe, expect, it } from "vitest";
import { RealtimeService } from "../../src/realtime/service.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { buildSpainRailStore, snapshotFetch, SPAIN_RAIL_FETCHED_AT } from "../helpers/spain-rail-fixture.js";

describe("one national feed, several network operators", () => {
  it("is fetched once per TTL, and each operator keeps only its own núcleo", async () => {
    const { store } = await buildSpainRailStore();
    const f = snapshotFetch();
    let now = SPAIN_RAIL_FETCHED_AT;
    const rt = new RealtimeService(spainRail, store, { fetch: f.fetch, env: {}, now: () => now });
    const [rod, mad, other] = await Promise.all(["renfe-rodalies", "renfe-cercanias-madrid", "renfe-cercanias"].map((id) => rt.tripUpdates(id)));
    const tu = "https://gtfsrt.renfe.com/trip_updates.pb";
    expect(f.calls.filter((u) => u === tu)).toHaveLength(1);
    const ids = (s: { items: Array<{ tripId: string | null }> } | undefined) => s!.items.map((i) => i.tripId ?? "");
    expect(ids(rod).length).toBeGreaterThan(0);
    expect(ids(rod).every((t) => t.startsWith("ROD_51"))).toBe(true);
    expect(ids(mad).every((t) => t.startsWith("ROD_10"))).toBe(true);
    expect(ids(other).some((t) => t.startsWith("ROD_51") || t.startsWith("ROD_10"))).toBe(false);
    // Within the TTL (15 s) nothing is fetched again; after it, once more for all three.
    now += 10_000;
    await Promise.all(["renfe-rodalies", "renfe-cercanias-madrid"].map((id) => rt.tripUpdates(id)));
    expect(f.calls.filter((u) => u === tu)).toHaveLength(1);
    now += 10_000;
    await Promise.all(["renfe-rodalies", "renfe-cercanias-madrid", "renfe-cercanias"].map((id) => rt.tripUpdates(id)));
    expect(f.calls.filter((u) => u === tu)).toHaveLength(2);
  });
});
