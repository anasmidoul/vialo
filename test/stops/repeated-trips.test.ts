/**
 * A trip the timetable repeats under another trip id is one departure on the board.
 *
 * Found on 2026-12-16: the ATM feed repeats 626 trips with identical stop times under a second trip id
 * (474 on Figueres L2). Boards listed both, and when a live feed named one copy, the same bus showed
 * once as live and once as NO LIVE DATA (production: Aerobús A1 at Pl. Universitat).
 *
 * SYNTHETIC: the Renfe slice with trip 5144V25464R2 copied as 5144V25464R2B (same stop times), and
 * 5144V25464R2C, which stops at the same time but ends earlier (another destination), and
 * 5144V25464R2D, a variant with the same stops and departure here but a later time at its last stop,
 * 5144V25464R2E, the same run without one stop after ROD_71802 (a diversion), and 5144V25464R2F, which passes
 * ROD_71802 at the same time but starts one stop later. Synthetic GTFS-RT in Renfe's shape. Board ROD_71802,
 * where the trip departs at 22:05. Now: 21:45:03.
 *
 * A feed marked runsPublishedPerRoute (ATM: Figueres L2 published on its normal route and on a provisional
 * diversion, 2026-12-18 feed) merges trips of one run: same first stop and departure, same last stop.
 */
import { appendFileSync, cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { catalonia } from "../../src/regions/catalonia.js";
import type { RegionConfig } from "../../src/config/types.js";
import { stopBoard } from "../../src/stops/board.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore } from "../../src/store/sqlite-store.js";
import type { StaticStore } from "../../src/store/types.js";
import { SLICE_DIR } from "../helpers/store-fixture.js";
import { fakeFetch } from "../realtime/helpers.js";
import { makeDeps, NOW, sliceRegion } from "./helpers.js";

const T = GtfsRealtimeBindings.transit_realtime;
const at = (hhmm: string) => serviceTimeToEpoch("20261211", +hhmm.slice(0, 2) * 3600 + +hhmm.slice(3) * 60, "Europe/Madrid");
const ORIGINAL = "5144V25464R2";
const COPY = "5144V25464R2B";
const SHORT = "5144V25464R2C";
const VARIANT = "5144V25464R2D";
const DIVERTED = "5144V25464R2E";
const OTHER_START = "5144V25464R2F";

/** One exact stop update at ROD_71802 (scheduled 22:05) for each named trip. */
function feed(trips: Array<{ trip: string; delay: number }>, header: number): Uint8Array {
  return T.FeedMessage.encode(
    T.FeedMessage.fromObject({
      header: { gtfsRealtimeVersion: "2.0", timestamp: header },
      entity: trips.map((u) => ({
        id: `TUUPDATE_${u.trip}`,
        tripUpdate: {
          trip: { tripId: u.trip, scheduleRelationship: 0 },
          stopTimeUpdate: [{ stopId: "71802", arrival: { delay: u.delay, time: at("22:05") + u.delay } }],
          delay: u.delay,
        },
      })),
    }),
  ).finish();
}

let store: StaticStore;
beforeAll(async () => {
  const src = join(mkdtempSync(join(tmpdir(), "repeated-trips-gtfs-")), "renfe-cercanias");
  cpSync(join(SLICE_DIR, "renfe-cercanias"), src, { recursive: true });
  const times = readFileSync(join(src, "stop_times.txt"), "utf8").split("\n").filter((l) => l.startsWith(`${ORIGINAL},`));
  expect(times.length).toBeGreaterThan(6);
  const at71802 = times.findIndex((l) => l.split(",")[3] === "71802");
  expect(at71802).toBeGreaterThan(0);
  expect(at71802).toBeLessThan(times.length - 2);
  appendFileSync(join(src, "trips.txt"), [COPY, SHORT, VARIANT, DIVERTED, OTHER_START].map((t) => `51T0095R2,5144V,${t},,1,5144V25464,51_R2\n`).join(""));
  appendFileSync(join(src, "stop_times.txt"), times.filter((_l, i) => i !== at71802 + 1).map((l) => l.replace(ORIGINAL, DIVERTED)).join("\n") + "\n" +
    times.slice(1).map((l) => l.replace(ORIGINAL, OTHER_START)).join("\n") + "\n");
  appendFileSync(join(src, "stop_times.txt"), times.map((l) => l.replace(ORIGINAL, COPY)).join("\n") + "\n" + times.slice(0, 6).map((l) => l.replace(ORIGINAL, SHORT)).join("\n") + "\n" +
    times.map((l, i) => (i === times.length - 1 ? l.replace(/,(\d\d):(\d\d):00,(\d\d):(\d\d):00,/, (_m, h, m) => `,${h}:${String(+m + 1).padStart(2, "0")}:00,${h}:${String(+m + 1).padStart(2, "0")}:00,`) : l).replace(ORIGINAL, VARIANT)).join("\n") + "\n");
  const dir = mkdtempSync(join(tmpdir(), "repeated-trips-store-"));
  await ingestRegion({
    region: { ...catalonia, staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "renfe-cercanias") },
    dataDir: dir,
    offline: true,
    feedOverrides: { "renfe-cercanias": src },
  });
  store = openCurrentStore(catalonia.id, dir);
}, 120_000);

async function rowsAt2205(trips: Array<{ trip: string; delay: number }>, now = NOW, region?: RegionConfig) {
  const base = fakeFetch();
  const fetch = (async (input: string | URL | Request) =>
    String(input) === "https://gtfsrt.renfe.com/trip_updates.pb" ? new Response(feed(trips, now - 20), { status: 200 }) : base.fetch(input)) as typeof globalThis.fetch;
  const b = await stopBoard(makeDeps(store, { now, fetch, ...(region ? { region } : {}) }), { stopId: "ROD_71802", now, limit: 100 });
  return { rows: b.departures.filter((d) => d.scheduledLocal === "22:05"), board: b };
}

const copies = <R extends { tripId: string }>(rows: R[]) => rows.filter((r) => [ORIGINAL, COPY].some((t) => r.tripId.endsWith(t)));

describe("repeated timetable copies of one trip are one board row", () => {
  it("without live data for either copy: one row", async () => {
    const { rows } = await rowsAt2205([{ trip: "5144V28558R2", delay: 0 }]);
    expect(copies(rows)).toHaveLength(1);
  });

  it.each([
    ["the original", ORIGINAL],
    ["the copy", COPY],
  ])("the feed names %s: one row, and it is the live one", async (_label, named) => {
    const { rows } = await rowsAt2205([{ trip: named, delay: 120 }]);
    const c = copies(rows);
    expect(c).toHaveLength(1);
    expect(c[0]!.tripId.endsWith(named)).toBe(true);
    expect(c[0]!.dataStatus).toBe("EN TIEMPO REAL");
    expect(c[0]!.delaySeconds).toBe(120);
  });

  it("the summary lists the departure once, as live (the 22:05 lines left are the variants and the later start)", async () => {
    const { board } = await rowsAt2205([{ trip: COPY, delay: 120 }]);
    const santAndreu = (hhmm: string) => board.summary.split("\n").filter((l) => l.includes("Sant Andreu") && l.includes(`(${hhmm})`));
    expect(santAndreu("22:07")).toHaveLength(1);
    expect(santAndreu("22:07")[0]).toContain("EN TIEMPO REAL");
    expect(santAndreu("22:05")).toHaveLength(3);
  });

  it("when the live copy has already left, the other copy is not listed as a timetable departure", async () => {
    const now = at("22:04") + 30;
    const { rows } = await rowsAt2205([{ trip: COPY, delay: -120 }], now);
    expect(copies(rows)).toHaveLength(0);
  });

  it("a route variant with the same departure and destination but other times later stays a separate row", async () => {
    const { rows } = await rowsAt2205([{ trip: COPY, delay: 120 }]);
    const variant = rows.filter((r) => r.tripId.endsWith(VARIANT));
    expect(variant).toHaveLength(1);
    expect(variant[0]!.destination).toBe(copies(rows)[0]!.destination);
  });

  it("a trip at the same time with another destination stays a separate row", async () => {
    const { rows } = await rowsAt2205([{ trip: COPY, delay: 120 }]);
    const short = rows.filter((r) => r.tripId.endsWith(SHORT));
    expect(short).toHaveLength(1);
    expect(short[0]!.destination).not.toBe(copies(rows)[0]!.destination);
  });
});

describe("a feed that publishes one run per route (runsPublishedPerRoute)", () => {
  const perRoute: RegionConfig = {
    ...sliceRegion,
    staticFeeds: sliceRegion.staticFeeds.map((f) => (f.id === "renfe-cercanias" ? { ...f, runsPublishedPerRoute: true } : f)),
  };
  const run = <R extends { tripId: string }>(rows: R[]) => rows.filter((r) => [ORIGINAL, COPY, VARIANT, DIVERTED].some((t) => r.tripId.endsWith(t)));

  it("the copies, the later-arriving variant and the diversion of one run are one row", async () => {
    const { rows } = await rowsAt2205([{ trip: "5144V28558R2", delay: 0 }], NOW, perRoute);
    expect(run(rows)).toHaveLength(1);
  });

  it("the feed names the diversion: the one row is the live one", async () => {
    const { rows } = await rowsAt2205([{ trip: DIVERTED, delay: 120 }], NOW, perRoute);
    const r = run(rows);
    expect(r).toHaveLength(1);
    expect(r[0]!.tripId.endsWith(DIVERTED)).toBe(true);
    expect(r[0]!.dataStatus).toBe("EN TIEMPO REAL");
  });

  it("a trip that starts elsewhere, or ends elsewhere, stays a separate row", async () => {
    const { rows } = await rowsAt2205([{ trip: COPY, delay: 120 }], NOW, perRoute);
    expect(rows.filter((r) => r.tripId.endsWith(OTHER_START))).toHaveLength(1);
    expect(rows.filter((r) => r.tripId.endsWith(SHORT))).toHaveLength(1);
  });

  it("without the setting the diversion stays a separate row", async () => {
    const { rows } = await rowsAt2205([{ trip: "5144V28558R2", delay: 0 }]);
    expect(rows.filter((r) => r.tripId.endsWith(DIVERTED))).toHaveLength(1);
  });
});
