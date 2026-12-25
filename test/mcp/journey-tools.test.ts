/**
 * plan_journey / check_journey_disruptions at the tool boundary (real Renfe fixture slice + recorded Renfe
 * feeds): expired timetables, regions without fare data, and DST-correct user times.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { RegionConfig } from "../../src/config/types.js";
import { serviceTimeToEpoch, toLocal } from "../../src/core/time.js";
import type { AppContext } from "../../src/mcp/context.js";
import { AppContext as Ctx } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { whenOf } from "../../src/mcp/tools/journey.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;

async function connect(dataDir: string, region: RegionConfig): Promise<Client> {
  const ctx = new Ctx({ region, dataDir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text?: string }>).find((x) => x.type === "text")?.text ?? "";
  return { isError: !!r.isError, s: r.structuredContent as Structured, text };
};

let dir: string;
let client: Client;
beforeAll(async () => {
  dir = (await buildRenfeFixtureStore()).dir;
  client = await connect(dir, sliceRegion);
}, 120_000);

describe("expired timetable (review cycle 2, #1): the fixture's Rodalies timetable ends 2026-12-11", () => {
  const args = { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708", date: "2026-12-12", time: "21:40" };

  it("plan_journey says the timetable has expired, not 'no connection'", async () => {
    const { isError, s, text } = await call(client, "plan_journey", args);
    expect(isError).toBe(false);
    expect(s.plan.alternatives).toEqual([]);
    expect(s.plan.notes.map((n: Structured) => n.code)).toEqual(["no-connection-timetable-expired", "timetable-expired"]);
    expect(text).toContain("does not cover 20261212: the timetable has expired. This is NOT evidence that there is no service.");
    expect(text).not.toContain("No connection found within the search window");
  });

  it("check_journey_disruptions fails with code timetable-expired and says why", async () => {
    const { isError, s } = await call(client, "check_journey_disruptions", args);
    expect(isError).toBe(true);
    expect(s.error.code).toBe("timetable-expired");
    expect(s.error.message).toContain("the timetable has expired");
  });

  it("a covered date carries no expiry sentence", async () => {
    const { text } = await call(client, "plan_journey", { ...args, date: "2026-12-11" });
    expect(text).not.toContain("does not cover");
  });
});

describe("region with fares: null (review cycle 2, #4)", () => {
  it("plan_journey and check_journey_disruptions work and report fares unknown with the reason", async () => {
    const noFares = await connect(dir, { ...sliceRegion, fares: null });
    const plan = await call(noFares, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" });
    expect(plan.isError).toBe(false);
    const best = plan.s.plan.alternatives[plan.s.plan.recommended];
    expect(best.fare).toMatchObject({ status: "unknown", reason: "region has no fare data", reference: null });
    expect(plan.text).toContain("Fares: unknown — region has no fare data.");
    // The timetable's journey (cancelled in the recorded feed), checked as an itinerary.
    const timetable = await call(noFares, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46", apply_realtime: false });
    const chk = await call(noFares, "check_journey_disruptions", { itinerary: timetable.s.plan.alternatives[timetable.s.plan.recommended].itinerary });
    expect(chk.isError).toBe(false);
    expect(chk.s.report.status).toBe("disrupted");
    expect(chk.s.report.explanation).toContain("Fare comparison unavailable: region has no fare data.");
  });
});

describe("whenOf: user wall-clock time → service date + SERVICE seconds across DST (review cycle 2, #9)", () => {
  const tz = sliceRegion.timezone;
  const ctx = { region: sliceRegion, now: () => NOW_MS } as unknown as AppContext;
  const wall = (date: string, time: string) => {
    const w = whenOf(ctx, date, time);
    const l = toLocal(serviceTimeToEpoch(w.date, w.seconds, tz), tz);
    return { ...w, wallDate: l.date, wallSeconds: l.seconds };
  };
  const h = (x: number) => x * 3600;

  it.each([
    // [date, time, service date, service hours]
    ["2027-03-28", "00:30", "20270328", 1.5], // before the spring-forward switch: service day began 23:00 the evening before
    ["2027-03-28", "01:30", "20270328", 2.5], // the hour before the switch
    ["2027-03-28", "03:30", "20270328", 3.5],
    ["2027-03-28", "12:00", "20270328", 12],
    ["2027-10-31", "00:30", "20271030", 24.5], // before that day's service start (01:00 CEST): previous service day
    ["2027-10-31", "01:30", "20271031", 0.5],
    ["2027-10-31", "03:30", "20271031", 3.5],
    ["2027-10-31", "12:00", "20271031", 12],
    ["2027-06-15", "08:15", "20270615", 8.25],
  ])("%s %s → %s %s h, and back to the same wall-clock time", (date, time, sDate, hours) => {
    const w = wall(date, time);
    expect({ date: w.date, seconds: w.seconds }).toEqual({ date: sDate, seconds: h(hours) });
    const [hh, mm] = time.split(":").map(Number);
    expect({ date: w.wallDate, seconds: w.wallSeconds }).toEqual({ date: date.replace(/-/g, ""), seconds: hh! * 3600 + mm! * 60 });
  });
});

describe("invalid dates and times are rejected, never normalized (release audit, blocker 1)", () => {
  const ctx = { region: sliceRegion, now: () => NOW_MS } as unknown as AppContext;
  const reject = (date: string | undefined, time: string | undefined) => {
    try {
      whenOf(ctx, date, time);
    } catch (e) {
      return (e as { code?: string }).code;
    }
    return "accepted";
  };

  it.each([
    ["2026-13-45", "21:50", "bad-date"], // reported: became 2027-02-13
    ["2026-02-30", "10:00", "bad-date"], // reported: became 2026-03-01 with negative service seconds
    ["2026-12-11", "21:99", "bad-time"], // reported: became 22:39
    ["2026-00-10", "10:00", "bad-date"],
    ["2026-12-00", "10:00", "bad-date"],
    ["2026-12-32", "10:00", "bad-date"],
    ["2026-04-31", "10:00", "bad-date"],
    ["2025-02-29", "10:00", "bad-date"], // not a leap year
    ["20261211", "10:00", "bad-date"], // not YYYY-MM-DD
    ["2026-12-1", "10:00", "bad-date"],
    ["2026/12/11", "10:00", "bad-date"],
    ["", "10:00", "bad-date"],
    ["2026-12-11", "21:60", "bad-time"],
    ["2026-12-11", "48:00", "bad-time"],
    ["2026-12-11", "9:5", "bad-time"],
    ["2026-12-11", "21:50:30", "bad-time"],
    ["2026-12-11", "2150", "bad-time"],
    ["2026-12-11", "-1:00", "bad-time"],
    ["2026-12-11", "", "bad-time"],
    ["2028-02-29", "10:00", "accepted"], // leap day
    ["2026-12-11", "9:05", "accepted"],
    ["2026-12-11", "24:30", "accepted"], // after midnight on the same service day, as in timetables
    ["2026-12-11", "47:59", "accepted"],
  ])("whenOf(%s, %s) → %s", (date, time, expected) => {
    expect(reject(date, time)).toBe(expected);
  });

  it("an accepted 24:30 stays on the given service date (not moved to another day)", () => {
    expect(whenOf(ctx, "2026-12-11", "24:30")).toEqual({ date: "20261211", seconds: 24.5 * 3600 });
  });

  const bad = [
    ["2026-13-45", "21:50", "bad-date", "date '2026-13-45' is not a real calendar date"],
    ["2026-02-30", "10:00", "bad-date", "date '2026-02-30' is not a real calendar date"],
    ["2026-12-11", "21:99", "bad-time", "time '21:99' is not a valid HH:MM time"],
  ] as const;
  it.each(["plan_journey", "check_journey_disruptions"])("%s rejects the reported examples through the MCP handler, with no plan or report", async (tool) => {
    for (const [date, time, code, message] of bad) {
      const r = await call(client, tool, { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date, time });
      expect(r.isError, `${date} ${time}`).toBe(true);
      expect(r.s.error).toMatchObject({ code });
      expect(r.s.error.message).toContain(message);
      expect(r.s.plan ?? r.s.report).toBeUndefined();
    }
  });

  it.each(["plan_journey", "check_journey_disruptions"])("%s validates the date before resolving places", async (tool) => {
    const r = await call(client, tool, { from_query: "nowhere at all", to_stop_id: "ROD_79004", date: "2026-02-30", time: "10:00" });
    expect(r.s.error.code).toBe("bad-date");
  });
});

describe("check_journey_disruptions: a supplied itinerary cannot bypass date/time validation (release audit)", () => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- the test edits an untyped itinerary as a client could
  type Json = any;
  let itinerary: Json;
  let walking: Json;
  beforeAll(async () => {
    const p = await call(client, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" });
    itinerary = p.s.plan.alternatives[p.s.plan.recommended].itinerary;
    const w = await call(client, "plan_journey", { from_lat: 41.3795, from_lon: 2.1404, location_consent: true, to_stop_id: "ROD_71802", date: "2026-12-11", time: "21:40" });
    walking = w.s.plan.alternatives.map((a: Json) => a.itinerary).find((it: Json) => it.legs.some((l: Json) => l.mode === "walk"));
  });
  const edit = (it: Json, f: (x: Json) => void) => {
    const x = structuredClone(it);
    f(x);
    return x;
  };
  const check = (it: Json, extra: Record<string, unknown> = {}) => call(client, "check_journey_disruptions", { itinerary: it, ...extra });
  const transit = (x: Json) => x.legs.find((l: Json) => l.mode === "transit");

  it("plan_journey's itineraries pass unchanged (with and without a walk leg)", async () => {
    expect(walking.legs.some((l: Json) => l.mode === "walk")).toBe(true);
    for (const it of [itinerary, walking]) {
      const r = await check(it);
      expect(r.isError).toBe(false);
      expect(r.s.report.status).toBeTypeOf("string");
    }
  });

  it.each([
    ["an impossible serviceDate", (x: Json) => (transit(x).serviceDate = "20261345"), "serviceDate '20261345' is not a real calendar date"],
    ["30 February", (x: Json) => (transit(x).serviceDate = "20260230"), "serviceDate '20260230' is not a real calendar date"],
    ["a real date that its times do not match", (x: Json) => (transit(x).serviceDate = "20261212"), "do not match its serviceDate 20261212"],
    ["service times moved by 99 minutes", (x: Json) => ((transit(x).scheduledDepartureSeconds += 99 * 60), (transit(x).scheduledArrivalSeconds += 99 * 60)), "scheduled times are not the timetable's"],
    ["a trip that is not in the timetable", (x: Json) => (transit(x).tripId = "ROD_NO_SUCH_TRIP"), "trip 'ROD_NO_SUCH_TRIP' is not in the timetable"],
    ["a boarding stop the trip does not call at", (x: Json) => (transit(x).fromStopId = "ROD_71801"), "does not call at ROD_71801"],
    ["a departure epoch moved by a day", (x: Json) => ((transit(x).departureEpoch += 86400), (x.departureEpoch += 86400)), "do not match its serviceDate"],
    ["a negative service time", (x: Json) => (transit(x).scheduledDepartureSeconds = -60), "a service time is outside"],
    ["arrival before departure", (x: Json) => (transit(x).scheduledArrivalSeconds = transit(x).scheduledDepartureSeconds - 60), "scheduled arrival is before scheduled departure"],
    ["itinerary times that disagree with its legs", (x: Json) => (x.arrivalEpoch += 3600), "do not match its first and last legs"],
  ])("rejects %s with code bad-itinerary", async (_label, f, message) => {
    const r = await check(edit(itinerary, f));
    expect(r.isError).toBe(true);
    expect(r.s.error.code).toBe("bad-itinerary");
    expect(r.s.error.message).toContain(message);
    expect(r.s.report).toBeUndefined();
  });

  it("rejects a walk leg whose times do not match its duration", async () => {
    const r = await check(edit(walking, (x) => (x.legs.find((l: Json) => l.mode === "walk").arrivalEpoch += 600)));
    expect(r.s.error).toMatchObject({ code: "bad-itinerary" });
    expect(r.s.error.message).toContain("(walk): its departure and arrival times do not match its duration");
  });

  it("rejects date or time sent beside an itinerary (they were silently ignored), valid or not", async () => {
    for (const extra of [{ date: "2026-13-45" }, { time: "21:99" }, { date: "2026-12-11" }, { date: "2026-12-11", time: "21:46" }]) {
      const r = await check(itinerary, extra);
      expect(r.s.error, JSON.stringify(extra)).toMatchObject({ code: "bad-input" });
    }
  });

  it("rejects wrongly typed leg fields and out-of-range coordinates at the schema", async () => {
    for (const it of [
      edit(itinerary, (x) => delete transit(x).serviceDate),
      edit(itinerary, (x) => (transit(x).departureEpoch = "tomorrow")),
      edit(itinerary, (x) => (transit(x).scheduledDepartureSeconds = 1.5)),
      edit(walking, (x) => (x.legs.find((l: Json) => l.mode === "walk").from = { kind: "coord", lat: 141.38, lon: 2.14 })),
    ]) {
      const r = await check(it);
      expect(r.isError).toBe(true);
      expect(r.text).toContain("Input validation error");
      expect(r.s).toBeUndefined();
    }
  });
});

describe("argument size limits (security review of the public candidate, M1)", () => {
  // An unbounded place name stalled the single-threaded server for ~28 s (120 KB query) and was echoed back in full.
  it("plan_journey and check_journey_disruptions reject place names over 120 characters at the schema", async () => {
    for (const tool of ["plan_journey", "check_journey_disruptions"]) {
      for (const side of ["from", "to"]) {
        const args = { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708", [`${side}_query`]: "sants ".repeat(21) };
        delete (args as Record<string, unknown>)[`${side}_stop_id`];
        const r = await call(client, tool, args);
        expect(r.isError, `${tool} ${side}`).toBe(true);
        expect(r.text).toContain("Input validation error");
      }
    }
  });

  it("a 120-character place name still reaches the tool", async () => {
    const r = await call(client, "plan_journey", { from_query: "x".repeat(120), to_stop_id: "ROD_71708" });
    expect(r.text).not.toContain("Input validation error");
  });

  it("impossible coordinates and empty REQUIRED stop ids are rejected at the boundary (release review)", async () => {
    for (const [tool, args] of [
      ["plan_journey", { from_lat: 999, from_lon: 999, to_stop_id: "ROD_71708", location_consent: true }],
      ["plan_journey", { from_lat: 41.38, from_lon: -181, to_stop_id: "ROD_71708", location_consent: true }],
      ["lines_at_stop", { stop_id: "" }],
      ["stop_board", { stop_id: "" }],
      ["fare_quote", { from_stop_id: "", to_stop_id: "ROD_71708" }],
    ] as const) {
      const r = await call(client, tool, args);
      expect(r.isError, `${tool} ${JSON.stringify(args)}`).toBe(true);
      expect(r.text).toContain("Input validation error");
    }
  });

  it("an empty OPTIONAL field counts as not given, as before the bounds were added (contract review M1)", async () => {
    // Clients often send "" for fields they do not use; that must not conflict with the field they did fill in.
    const plan = await call(client, "plan_journey", { from_stop_id: "ROD_71801", from_query: "", to_stop_id: "ROD_71708", to_query: "" });
    expect(plan.text).not.toContain("Input validation error");
    expect(plan.isError, plan.text.slice(0, 200)).toBe(false);
    const fare = await call(client, "recommend_fare_title", { trips_per_month: 40, zones: 2, from_stop_id: "", to_stop_id: "" });
    expect(fare.text).not.toContain("Input validation error");
    expect(fare.text).not.toMatch(/not both/);
    const alerts = await call(client, "service_alerts", { stop_id: "", lat: 41.379, lon: 2.14, location_consent: true });
    expect(alerts.text).not.toContain("Input validation error");
    expect(alerts.text).not.toMatch(/conflict|not both/i);
  });

  it("stop ids and rider categories are bounded too", async () => {
    for (const [tool, args] of [
      ["plan_journey", { from_stop_id: "X".repeat(201), to_stop_id: "ROD_71708" }],
      ["plan_journey", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708", rider_categories: Array(51).fill("x") }],
      ["fare_quote", { from_stop_id: "X".repeat(201), to_stop_id: "ROD_71708" }],
      ["stop_board", { stop_id: "X".repeat(201) }],
    ] as const) {
      const r = await call(client, tool, args);
      expect(r.isError, `${tool} ${JSON.stringify(args).slice(0, 60)}`).toBe(true);
      expect(r.text).toContain("Input validation error");
    }
  });
});

describe("past dates (MCP review of the public candidate, M1)", () => {
  // The fixture clock is 2026-12-11 ~21:45 local; the fixture timetable starts in 2026.
  it("a departure earlier than now is labelled as in the past, not silently planned", async () => {
    const r = await call(client, "plan_journey", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708", date: "2026-12-11", time: "08:00" });
    expect(r.s.plan.notes.map((n: Structured) => n.code)).toContain("departure-in-past");
    expect(r.text).toContain("is in the past");
  });

  it("a date before the loaded timetable says so instead of a bare 'no connection'", async () => {
    const r = await call(client, "plan_journey", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708", date: "2025-06-01", time: "09:00" });
    const codes = r.s.plan.notes.map((n: Structured) => n.code);
    expect(codes).toContain("before-timetable");
    expect(codes).toContain("no-connection-before-timetable");
    expect(codes).not.toContain("no-connection");
    expect(r.text).toContain("NOT evidence that there was no service");
    const c = await call(client, "check_journey_disruptions", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708", date: "2025-06-01", time: "09:00" });
    expect(c.s.error.code).toBe("before-timetable");
  });

  it("a current departure carries neither note", async () => {
    const r = await call(client, "plan_journey", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708" });
    const codes = r.s.plan.notes.map((n: Structured) => n.code);
    expect(codes).not.toContain("departure-in-past");
    expect(codes).not.toContain("before-timetable");
  });
});

describe("conflicting arguments are rejected, never resolved silently (MCP review of the public candidate, M4)", () => {
  it.each([
    ["plan_journey", { from_stop_id: "ROD_71802", from_query: "Girona", to_stop_id: "ROD_71708" }],
    ["plan_journey", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708", to_lat: 41.38, to_lon: 2.14, location_consent: true }],
    ["check_journey_disruptions", { from_query: "Sants", from_lat: 41.38, from_lon: 2.14, location_consent: true, to_stop_id: "ROD_71708" }],
    ["recommend_fare_title", { trips_per_month: 40, zones: 2, from_stop_id: "ROD_71802", to_stop_id: "ROD_71708" }],
    ["service_alerts", { stop_id: "ROD_71802", lat: 41.38, lon: 2.14, location_consent: true }],
  ])("%s %j → bad-input", async (tool, args) => {
    const r = await call(client, tool, args);
    expect(r.isError).toBe(true);
    expect(r.s.error.code).toBe("bad-input");
  });
});
