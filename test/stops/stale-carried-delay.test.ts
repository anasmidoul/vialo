/**
 * A carried-forward delay is only used while the stop it was reported at is recent.
 *
 * Found on 2026-12-16 (Madrid audit): Renfe's feed kept "delay 0 at stop 2" for Rodalies train
 * 5149X28514R2 for 6–17 minutes after that stop's time had passed (12 of 1,048 observations), and for
 * 5149X78544R2 21 minutes later the same evening (shown in production as a live estimate). The
 * board carried it forward to later stops as ESTIMACIÓN EN VIVO "on time per feed", although the
 * update says nothing about where the train is now.
 *
 * SYNTHETIC GTFS-RT in Renfe's real shape (one stop update with arrival delay and time, no
 * stop_sequence, plus a trip-level delay), against real trips of the Renfe slice. Now: 21:45:03.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { CARRIED_UPDATE_MAX_AGE_SECONDS, stopBoard } from "../../src/stops/board.js";
import type { StaticStore } from "../../src/store/types.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch } from "../realtime/helpers.js";
import { makeDeps, NOW } from "./helpers.js";

const T = GtfsRealtimeBindings.transit_realtime;
const DATE = "20261211";
const at = (hhmm: string) => serviceTimeToEpoch(DATE, +hhmm.slice(0, 2) * 3600 + +hhmm.slice(3) * 60, "Europe/Madrid");
const BOARD = "ROD_71802";

interface Update {
  trip: string;
  stopId: string;
  scheduled: string;
  delay: number;
  /** Publish the absolute arrival time too (Renfe does); false: the delay only. */
  withTime?: boolean;
  /** Stop sequence (Renfe sends none). */
  seq?: number;
  /** TripUpdate.timestamp (Renfe sends none). */
  timestamp?: number;
}

function renfeFeed(updates: Update[], header: number): Uint8Array {
  return T.FeedMessage.encode(
    T.FeedMessage.fromObject({
      header: { gtfsRealtimeVersion: "2.0", timestamp: header },
      entity: updates.map((u) => ({
        id: `TUUPDATE_${u.trip}`,
        tripUpdate: {
          trip: { tripId: u.trip, scheduleRelationship: 0 },
          ...(u.timestamp ? { timestamp: u.timestamp } : {}),
          stopTimeUpdate: [{ ...(u.seq !== undefined ? { stopSequence: u.seq } : {}), stopId: u.stopId, arrival: { delay: u.delay, ...(u.withTime === false ? {} : { time: at(u.scheduled) + u.delay }) } }],
          delay: u.delay,
        },
      })),
    }),
  ).finish();
}

function deps(updates: Update[], now = NOW) {
  const base = fakeFetch();
  const fetch = (async (input: string | URL | Request) =>
    String(input) === "https://gtfsrt.renfe.com/trip_updates.pb" ? new Response(renfeFeed(updates, now - 20), { status: 200 }) : base.fetch(input)) as typeof globalThis.fetch;
  return makeDeps(store, { now, fetch });
}

async function row(updates: Update[], tripId: string, now = NOW) {
  const b = await stopBoard(deps(updates, now), { stopId: BOARD, now, limit: 100 });
  const r = b.departures.find((d) => d.tripId === tripId);
  expect(r, `${tripId} on the board`).toBeDefined();
  return { r: r!, summary: b.summary };
}

let store: StaticStore;
beforeAll(async () => {
  store = (await buildRenfeFixtureStore()).store;
}, 120_000);

// ROD_5144V28552R2: stop 2 ROD_71709 at 21:31 (14 min before now), this board's stop (seq 6) at 21:55.
const STALE: Update = { trip: "5144V28552R2", stopId: "71709", scheduled: "21:31", delay: 0 };
// ROD_5144V25464R2: stop 2 ROD_71707 at 21:46 (ahead of now), this board's stop (seq 5) at 22:05.
const AHEAD: Update = { trip: "5144V25464R2", stopId: "71707", scheduled: "21:46", delay: 120 };
// ROD_5144V28558R2: stop 2 ROD_79009 at 21:41 (4 min before now), this board's stop (seq 3) at 21:47.
const RECENT: Update = { trip: "5144V28558R2", stopId: "79009", scheduled: "21:41", delay: 0 };

describe("a carried-forward update whose stop time is long past is not a live estimate", () => {
  it.each([
    ["with the absolute time", true],
    ["with the delay only", false],
  ])("stale 'delay 0 at stop 2' (%s): no ESTIMACIÓN, no trip-level fallback; says why", async (_label, withTime) => {
    const { r, summary } = await row([{ ...STALE, withTime }, AHEAD, RECENT], "ROD_5144V28552R2");
    expect(r).toMatchObject({ status: "scheduled-only", reasonCode: "carried-update-outdated", dataStatus: "SIN DATOS EN TIEMPO REAL", liveTime: null, delaySeconds: null, propagatedFrom: null });
    expect(r.statusReason).toMatch(/earlier stop \(sequence 2\) .*14 min ago/);
    expect(summary).toMatch(/^- R2 → Barcelona Sant Andreu · 9 min \(21:55\) · SIN DATOS EN TIEMPO REAL$/m);
    expect(summary).toContain("Not live: Renfe R2 (the feed's update for the trip names a stop it passed long ago)");
  });
});

describe("valid carried-forward updates are unchanged (regression)", () => {
  it("named stop still ahead: ESTIMACIÓN EN VIVO with the reported delay", async () => {
    const { r } = await row([STALE, AHEAD, RECENT], "ROD_5144V25464R2");
    expect(r).toMatchObject({ status: "live-propagated", reasonCode: "delay-propagated", dataStatus: "ESTIMACIÓN EN VIVO", delaySeconds: 120, propagatedFrom: { stopId: "ROD_71707", stopSequence: 2 } });
  });

  it("named stop passed 4 min ago (within the threshold): still an estimate", async () => {
    const { r } = await row([STALE, AHEAD, RECENT], "ROD_5144V28558R2");
    expect(r).toMatchObject({ status: "live-propagated", dataStatus: "ESTIMACIÓN EN VIVO", delaySeconds: 0, propagatedFrom: { stopId: "ROD_79009", stopSequence: 2 } });
  });

  it("the threshold is inclusive: exactly at it the update is used, one second later it is not", async () => {
    const atLimit = at(STALE.scheduled) + CARRIED_UPDATE_MAX_AGE_SECONDS;
    expect((await row([STALE], "ROD_5144V28552R2", atLimit)).r.status).toBe("live-propagated");
    expect((await row([STALE], "ROD_5144V28552R2", atLimit + 1)).r.reasonCode).toBe("carried-update-outdated");
  });

  it("a delay that makes the named stop recent counts: 12 min late at a stop scheduled 14 min ago is used", async () => {
    const { r } = await row([{ ...STALE, delay: 12 * 60 }], "ROD_5144V28552R2");
    expect(r).toMatchObject({ status: "live-propagated", delaySeconds: 720 });
  });

  it("a trip update with its own fresh timestamp keeps the carried delay (its age is checked by the per-trip rule)", async () => {
    const { r } = await row([{ ...STALE, timestamp: NOW - 30 }, AHEAD, RECENT], "ROD_5144V28552R2");
    expect(r).toMatchObject({ status: "live-propagated", delaySeconds: 0 });
  });

  it("no predicted time can be worked out (stop sequence not in the trip, delay only): carried as before", async () => {
    const { r } = await row([{ ...STALE, seq: 0, withTime: false }, AHEAD, RECENT], "ROD_5144V28552R2");
    expect(r).toMatchObject({ status: "live-propagated", delaySeconds: 0 });
  });
});
