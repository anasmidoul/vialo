/**
 * Madrid Cercanías comes from the same Renfe feed as Rodalies, so the outdated-update rule (src/realtime/carry.ts,
 * CARRIED_UPDATE_MAX_AGE_SECONDS; stop_board and the journey overlay) also runs here. Madrid must keep its estimates: Renfe names a train's next stop,
 * and on the recorded snapshot no Madrid update names a stop more than 5 min past.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { madrid } from "../../src/regions/madrid.js";
import { stopBoard, type StopsDeps } from "../../src/stops/index.js";
import type { SqliteStore } from "../../src/store/sqlite-store.js";
import { buildMadridFixtureStore, MADRID_DATE } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

const NOW = RENFE_TU_TS + 10; // 21:45:13 local, 10 s after the recorded snapshot
const T = GtfsRealtimeBindings.transit_realtime;
const at = (hhmm: string) => serviceTimeToEpoch(MADRID_DATE, +hhmm.slice(0, 2) * 3600 + +hhmm.slice(3) * 60, "Europe/Madrid");

let store: SqliteStore;
beforeAll(async () => {
  store = (await buildMadridFixtureStore()).store;
}, 120_000);

const deps = (fetch: typeof globalThis.fetch, now = NOW): StopsDeps => ({ store, region: madrid, realtime: new RealtimeService(madrid, store, { fetch, env: {}, now: () => now * 1000 }) });

/** SYNTHETIC Renfe-shaped feed: one arrival update per trip at its 2nd stop, plus the trip-level delay. */
function feed(updates: Array<{ trip: string; stopId: string; scheduled: string; delay: number }>, now = NOW): typeof globalThis.fetch {
  const body = T.FeedMessage.encode(
    T.FeedMessage.fromObject({
      header: { gtfsRealtimeVersion: "2.0", timestamp: now - 20 },
      entity: updates.map((u) => ({
        id: `TUUPDATE_${u.trip}`,
        tripUpdate: { trip: { tripId: u.trip, scheduleRelationship: 0 }, stopTimeUpdate: [{ stopId: u.stopId, arrival: { delay: u.delay, time: at(u.scheduled) + u.delay } }], delay: u.delay },
      })),
    }),
  ).finish();
  const base = fakeFetch();
  return (async (input: string | URL | Request) =>
    String(input) === "https://gtfsrt.renfe.com/trip_updates.pb" ? new Response(body, { status: 200 }) : base.fetch(input)) as typeof globalThis.fetch;
}

describe("Madrid Cercanías and the outdated carried-update guard", () => {
  it("recorded Renfe snapshot: estimates are still given, and no row is marked outdated", async () => {
    const stops = (store as unknown as { db: { prepare(s: string): { all(): Array<{ stop_id: string }> } } }).db
      .prepare("SELECT DISTINCT s.stop_id FROM stop_times st JOIN stops s ON s.stop_idx = st.stop_idx WHERE s.stop_id LIKE 'REN_%'")
      .all()
      .map((r) => r.stop_id);
    const d = deps(fakeFetch().fetch);
    const rows = (await Promise.all(stops.map((stopId) => stopBoard(d, { stopId, now: NOW, limit: 100 })))).flatMap((b) => b.departures);
    expect(rows.filter((r) => r.status === "live-propagated").length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.reasonCode === "carried-update-outdated")).toEqual([]);
  });

  it("recorded Renfe snapshot: the journey overlay (plan_journey, check_journey_disruptions) marks no update outdated", async () => {
    const rt = new RealtimeService(madrid, store, { fetch: fakeFetch().fetch, env: {}, now: () => NOW * 1000 });
    const overlay = await rt.buildOverlay();
    const snaps = await Promise.all(madrid.operators.filter((o) => o.id.startsWith("renfe")).map((o) => rt.tripUpdates(o.id)));
    const states = snaps.flatMap((s) => s.items).flatMap((tu) => (tu.tripId && tu.startDate ? [overlay.get(tu.tripId, tu.startDate)] : [])).filter((x) => x !== undefined);
    expect(states.length).toBeGreaterThan(0);
    expect(states.flatMap((st) => st.delays).filter((e) => e.outdated)).toEqual([]);
  });

  it("synthetic: 4 min past is still an estimate; 8 min past is outdated (SIN DATOS EN TIEMPO REAL)", async () => {
    // REN_1044V75262C10: stop 2 REN_18002 at 21:41, board stop REN_18003 (seq 5) at 21:49.
    // REN_1044V20523C4b: stop 2 REN_37011 at 21:37, board stop REN_37001 (seq 5) at 21:46.
    const d = deps(
      feed([
        { trip: "1044V75262C10", stopId: "18002", scheduled: "21:41", delay: 0 },
        { trip: "1044V20523C4b", stopId: "37011", scheduled: "21:37", delay: 0 },
      ]),
    );
    const recent = (await stopBoard(d, { stopId: "REN_18003", now: NOW, limit: 100 })).departures.find((r) => r.tripId === "REN_1044V75262C10");
    const stale = (await stopBoard(d, { stopId: "REN_37001", now: NOW, limit: 100 })).departures.find((r) => r.tripId === "REN_1044V20523C4b");
    expect(recent).toMatchObject({ status: "live-propagated", dataStatus: "ESTIMACIÓN EN VIVO", delaySeconds: 0 });
    expect(stale).toMatchObject({ status: "scheduled-only", reasonCode: "carried-update-outdated", dataStatus: "SIN DATOS EN TIEMPO REAL", liveTime: null });
  });

  it("synthetic: an outdated late Cercanías train stays listed until timetable + last delay, as SIN DATOS only", async () => {
    // REN_1044V20523C4b reported 6 min late at stop 2 (21:37 + 6 = 21:43); board stop REN_37001 (seq 5) at 21:46.
    const late = [{ trip: "1044V20523C4b", stopId: "37011", scheduled: "21:37", delay: 6 * 60 }];
    const at2150 = at("21:50");
    const b = await stopBoard(deps(feed(late, at2150), at2150), { stopId: "REN_37001", now: at2150, limit: 100 });
    expect(b.departures.find((r) => r.tripId === "REN_1044V20523C4b")).toMatchObject({ reasonCode: "carried-update-outdated", dataStatus: "SIN DATOS EN TIEMPO REAL", liveTime: null, delaySeconds: null });
    expect(b.summary).toMatch(/ · scheduled 21:46 \(passed\) · SIN DATOS EN TIEMPO REAL \(last live update is outdated; it may still be running late\)$/m);
    const after = at("21:52") + 1;
    const gone = await stopBoard(deps(feed(late, after), after), { stopId: "REN_37001", now: after, limit: 100 });
    expect(gone.departures.find((r) => r.tripId === "REN_1044V20523C4b")).toBeUndefined();
  });
});
