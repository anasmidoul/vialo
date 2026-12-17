/**
 * holdLastCompleteSnapshot on Cercanías Madrid: Renfe's shared feed sometimes publishes a snapshot without the
 * Madrid network. Snapshots here are the recorded national snapshot (100 Madrid trips) with its Madrid entities
 * thinned and its header timestamp moved; every other núcleo is kept as recorded.
 */
import { beforeAll, describe, expect, it } from "vitest";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import type { RegionConfig } from "../../src/config/types.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { listRegions } from "../../src/regions/index.js";
import { buildMadridFixtureStore, type MadridFixture } from "../helpers/madrid-fixture.js";
import { FX, fixture, RENFE_TU_TS } from "./helpers.js";

const { FeedMessage } = GtfsRealtimeBindings.transit_realtime;
const OP = "renfe-cercanias-madrid";
const base = FeedMessage.decode(fixture(FX.renfeTu));
const isMadrid = (e: { tripUpdate?: { trip?: { tripId?: string | null } | null } | null }) => /^10/.test(e.tripUpdate?.trip?.tripId ?? "");

/** The recorded snapshot with `madridTrips` of its Madrid entities (all by default) and feed time RENFE_TU_TS + offset. */
function snapshot(offset: number, madridTrips = Infinity): Uint8Array {
  let kept = 0;
  const entity = base.entity.filter((e) => !isMadrid(e) || kept++ < madridTrips);
  const msg = FeedMessage.create({ header: { ...base.header, timestamp: RENFE_TU_TS + offset }, entity });
  return FeedMessage.encode(msg).finish();
}

let fx: MadridFixture;
beforeAll(async () => {
  fx = await buildMadridFixtureStore();
});

/** A Madrid service whose Renfe trip-updates body and clock the test sets (seconds after RENFE_TU_TS). */
function harness(region: RegionConfig = madrid) {
  const state = { body: snapshot(0), at: 10, fetches: 0 };
  const fetch = (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url !== "https://gtfsrt.renfe.com/trip_updates.pb") return Promise.resolve(new Response("not found", { status: 404 }));
    state.fetches++;
    return Promise.resolve(new Response(state.body, { status: 200, headers: { "content-type": "application/octet-stream" } }));
  };
  const service = new RealtimeService(region, fx.store, { fetch, env: {}, now: () => (RENFE_TU_TS + state.at) * 1000 });
  return { state, read: () => service.tripUpdates(OP) };
}

const iso = (offset: number) => new Date((RENFE_TU_TS + offset) * 1000).toISOString();

describe("Renfe Madrid: incomplete snapshots", () => {
  it("a complete snapshot is used as fetched", async () => {
    const h = harness();
    const snap = await h.read();
    expect(snap.coverage).toBe("live");
    expect(snap.resolution!.tripsTotal).toBe(100);
    expect(snap.provenance!.heldOver).toBeUndefined();
    expect(snap.note.detail).not.toContain("Held snapshot");
  });

  it("an empty snapshot is not used: the last complete one is, with its own timestamp and age", async () => {
    const h = harness();
    await h.read();
    h.state.body = snapshot(20, 0);
    h.state.at = 30; // past the 15 s cache
    const snap = await h.read();
    expect(h.state.fetches).toBe(2);
    expect(snap.coverage).toBe("live");
    expect(snap.resolution!.tripsTotal).toBe(100);
    expect(snap.items.length).toBe(100);
    expect(snap.provenance).toMatchObject({ feedTimestamp: iso(0), ageSeconds: 30, fromCache: true });
    expect(snap.provenance!.heldOver).toEqual({ latestFetchedAt: iso(30), latestFeedTimestamp: iso(20), latestTrips: 0, heldTrips: 100 });
    expect(snap.note.detail).toContain(`Held snapshot: the latest one (${iso(20)}) carried 0 trip(s) in scope against 100`);
    expect(snap.note.detail).toContain("30s old");
  });

  it("a partial snapshot (under half the trips) is held; one with at least half is used", async () => {
    const h = harness();
    await h.read();
    h.state.body = snapshot(20, 30);
    h.state.at = 30;
    const held = await h.read();
    expect(held.provenance!.heldOver).toMatchObject({ latestTrips: 30, heldTrips: 100 });
    expect(held.resolution!.tripsTotal).toBe(100);

    h.state.body = snapshot(40, 60);
    h.state.at = 50;
    const used = await h.read();
    expect(used.provenance!.heldOver).toBeUndefined();
    expect(used.resolution!.tripsTotal).toBe(60);
    expect(used.provenance).toMatchObject({ feedTimestamp: iso(40), ageSeconds: 10, fromCache: false });
  });

  it("recovers as soon as a complete snapshot returns, which then becomes the one held", async () => {
    const h = harness();
    await h.read();
    h.state.body = snapshot(20, 0);
    h.state.at = 30;
    expect((await h.read()).provenance!.heldOver).toBeDefined();

    h.state.body = snapshot(40);
    h.state.at = 50;
    const back = await h.read();
    expect(back.provenance!.heldOver).toBeUndefined();
    expect(back.provenance).toMatchObject({ feedTimestamp: iso(40), ageSeconds: 10 });
    expect(back.note.detail).not.toContain("Held snapshot");

    h.state.body = snapshot(60, 0);
    h.state.at = 70;
    const again = await h.read();
    expect(again.provenance).toMatchObject({ feedTimestamp: iso(40), ageSeconds: 30 });
    expect(again.provenance!.heldOver).toMatchObject({ latestFeedTimestamp: iso(60), latestTrips: 0 });
  });

  it("is never served past staleAfterSeconds (180 s): then the latest snapshot is used as fetched", async () => {
    const h = harness();
    await h.read();
    const seen: Array<{ at: number; held: boolean; age: number | null; coverage: string; reason: string | null }> = [];
    for (let at = 12; at <= 210; at += 3) {
      h.state.at = at;
      h.state.body = snapshot(at - 5, 0); // Renfe keeps publishing; each new snapshot still lacks Madrid
      const s = await h.read();
      seen.push({ at, held: s.provenance!.heldOver !== undefined, age: s.provenance!.ageSeconds, coverage: s.coverage, reason: s.note.reason });
    }
    for (const s of seen.filter((x) => x.held)) {
      expect(s.age!).toBeLessThanOrEqual(180);
      expect(s.coverage).toBe("live");
    }
    expect(seen.find((x) => x.at === 177)).toMatchObject({ held: true, age: 177 });
    const after = seen.filter((x) => x.at > 180);
    expect(after.length).toBeGreaterThan(0);
    for (const s of after) {
      expect(s.held).toBe(false);
      expect(s).toMatchObject({ coverage: "scheduled-only", reason: "no-trip-updates" });
    }
  });

  it("a feed clock running ahead does not stretch the hold past 180 s since the fetch", async () => {
    const h = harness();
    h.state.body = snapshot(55); // 45 s ahead of this server at fetch time (within the 60 s skew tolerance)
    await h.read();
    h.state.at = 150;
    h.state.body = snapshot(145, 0);
    expect((await h.read()).provenance!.heldOver).toBeDefined(); // 140 s since the fetch
    h.state.at = 195;
    h.state.body = snapshot(190, 0);
    const snap = await h.read(); // feed age 140 s, but 185 s since the fetch
    expect(snap.provenance!.heldOver).toBeUndefined();
    expect(snap).toMatchObject({ coverage: "scheduled-only", note: { reason: "no-trip-updates" } });
  });

  it("is not applied when the last complete snapshot was small (e.g. the end of the service day)", async () => {
    const h = harness();
    h.state.body = snapshot(0, 8);
    await h.read();
    h.state.body = snapshot(20, 0);
    h.state.at = 30;
    const snap = await h.read();
    expect(snap.provenance!.heldOver).toBeUndefined();
    expect(snap).toMatchObject({ coverage: "scheduled-only", note: { reason: "no-trip-updates" } });
  });

  it("without the option, an empty snapshot is used as fetched (the behaviour before it)", async () => {
    const plain: RegionConfig = { ...madrid, realtimeFeeds: madrid.realtimeFeeds.map(({ holdLastCompleteSnapshot: _, ...f }) => f) };
    const h = harness(plain);
    await h.read();
    h.state.body = snapshot(20, 0);
    h.state.at = 30;
    const snap = await h.read();
    expect(snap.provenance!.heldOver).toBeUndefined();
    expect(snap).toMatchObject({ coverage: "scheduled-only", note: { reason: "no-trip-updates" } });
  });
});

describe("holdLastCompleteSnapshot is Madrid's Renfe trip updates only", () => {
  it("no other feed of any region sets it (Catalonia's Renfe feeds included)", () => {
    const set = listRegions().flatMap((r) => r.realtimeFeeds.filter((f) => f.holdLastCompleteSnapshot).map((f) => `${r.id}:${f.id}`));
    expect(set).toEqual(["madrid:renfe-madrid-trip-updates"]);
    expect(catalonia.realtimeFeeds.some((f) => f.holdLastCompleteSnapshot)).toBe(false);
  });
});
