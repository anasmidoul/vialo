/**
 * plan_journey and check_journey_disruptions apply stop_board's rule for outdated updates
 * (src/realtime/carry.ts): an update whose named stop is more than 5 min past is not carried forward
 * to later stops as a live time.
 *
 * Found on 2026-12-16 (production, 22:58): Rodalies 5149X78544R2 "delay 0 at Viladecans" was 21 min past,
 * and a journey boarding it later was planned on it as a live estimate.
 *
 * SYNTHETIC GTFS-RT in Renfe's shape (one stop update with delay and time, no stop_sequence, no trip
 * timestamp), Renfe slice. Now: 21:45:33.
 * - 5144V28552R2: stop 2 ROD_71709 at 21:31 (14 min past), departs ROD_71802 at 21:55, ROD_79009 at 22:00.
 * - the same train at stop 4 ROD_71708 at 21:41 (4.5 min past).
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const T = GtfsRealtimeBindings.transit_realtime;
const NOW = RENFE_TU_TS + 30;
const at = (hhmm: string) => serviceTimeToEpoch("20261211", +hhmm.slice(0, 2) * 3600 + +hhmm.slice(3) * 60, "Europe/Madrid");

interface Update {
  trip: string;
  stopId: string;
  scheduled: string;
  delay: number;
  timestamp?: number;
}
const STALE: Update = { trip: "5144V28552R2", stopId: "71709", scheduled: "21:31", delay: 0 };

function feed(updates: Update[]): Uint8Array {
  return T.FeedMessage.encode(
    T.FeedMessage.fromObject({
      header: { gtfsRealtimeVersion: "2.0", timestamp: NOW - 20 },
      entity: updates.map((u) => ({
        id: `TUUPDATE_${u.trip}`,
        tripUpdate: {
          trip: { tripId: u.trip, scheduleRelationship: 0 },
          ...(u.timestamp ? { timestamp: u.timestamp } : {}),
          stopTimeUpdate: [{ stopId: u.stopId, arrival: { delay: u.delay, time: at(u.scheduled) + u.delay } }],
          delay: u.delay,
        },
      })),
    }),
  ).finish();
}

let dir: string;
beforeAll(async () => {
  dir = (await buildRenfeFixtureStore()).dir;
}, 120_000);

async function call(updates: Update[], name: string, args: Record<string, unknown>) {
  const base = fakeFetch();
  const fetch = (async (input: string | URL | Request) =>
    String(input) === "https://gtfsrt.renfe.com/trip_updates.pb" ? new Response(feed(updates), { status: 200 }) : base.fetch(input)) as typeof globalThis.fetch;
  const ctx = new AppContext({ region: sliceRegion, dataDir: dir, now: () => NOW * 1000, realtime: { fetch, env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text?: string }>).find((x) => x.type === "text")?.text ?? "";
  await client.close();
  return { s: r.structuredContent as Structured, text };
}

const JOURNEY = { from_stop_id: "ROD_71802", to_stop_id: "ROD_79009", date: "2026-12-11", time: "21:50" };
const legOf = (s: Structured, trip: string) =>
  (s.plan.alternatives[s.plan.recommended].itinerary.legs as Structured[]).find((l) => l.mode === "transit" && String(l.tripId).endsWith(trip));

describe("plan_journey: an outdated update is not a live time", () => {
  it("the train's only update names a stop 14 min past: the leg is timetable-only, reason carried-update-outdated", async () => {
    const { s, text } = await call([STALE], "plan_journey", JOURNEY);
    const leg = legOf(s, STALE.trip);
    expect(leg, "the plan boards 5144V28552R2").toBeDefined();
    expect(leg!.realtime).toMatchObject({ status: "scheduled-only", reason: "carried-update-outdated", departureEstimate: null, arrivalEstimate: null });
    expect(leg!.realtime.detail).toContain("outdated");
    expect(leg!.realtimeDepartureSeconds ?? null).toBeNull();
    expect(text).toContain("0/1 legs with live data");
  });

  it("the named stop is 4 min past: still carried as a live estimate", async () => {
    // Stop 4 ROD_71708 at 21:41, 4.5 min before now: the delay is carried to ROD_71802 as before.
    const { s } = await call([{ ...STALE, stopId: "71708", scheduled: "21:41" }], "plan_journey", JOURNEY);
    const leg = legOf(s, STALE.trip)!;
    expect(leg.realtime.status).toBe("live");
    expect(leg.realtime.departureEstimate).toBe("carried-forward-from-earlier-stop");
  });

  it("a trip update with its own fresh timestamp is carried as before", async () => {
    const { s } = await call([{ ...STALE, timestamp: NOW - 30 }], "plan_journey", JOURNEY);
    const leg = legOf(s, STALE.trip)!;
    expect(leg.realtime.status).toBe("live");
    expect(leg.realtime.departureEstimate).toBe("carried-forward-from-earlier-stop");
  });
});

describe("check_journey_disruptions: an outdated update is neither live nor on time", () => {
  it("the leg is scheduled-only (carried-update-outdated) and the journey is not reported ok", async () => {
    const { s, text } = await call([STALE], "check_journey_disruptions", JOURNEY);
    const legs = s.report.assessment.legs as Structured[];
    expect(legs).toHaveLength(1);
    expect(legs[0]).toMatchObject({ status: "scheduled-only", reason: "carried-update-outdated", departureDelaySeconds: null, predictedDepartureSeconds: null });
    expect(s.report.assessment.overall).not.toBe("ok");
    expect(text).toContain("No leg has live trip data");
    expect(text).not.toContain("Live: on time");
  });
});
