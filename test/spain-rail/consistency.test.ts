/**
 * Cross-tool consistency: for one train, stop or journey at one moment and one feed snapshot, train_status,
 * stop_board, plan_journey, check_journey_disruptions and service_alerts must agree on whether the data is live,
 * doubted, stale or absent, on the delay, on cancellations (whole trip and skipped stops) and on the service day.
 * Tools may differ in granularity (a board shows a stop's prediction, train_status the train's delay); they may
 * not contradict each other. Cases: the recorded Renfe snapshots (2026-12-16 17:40:13Z, CC BY 4.0) and SYNTHETIC
 * GTFS-RT payloads (official bindings, labelled) on the fixture's real trip ids.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { ingestRegion } from "../../src/store/ingest.js";
import type { StaticStore } from "../../src/store/types.js";
import { openCurrentStore } from "../../src/store/sqlite-store.js";
import { buildSpainRailStore, SPAIN_RAIL_DIR, SPAIN_RAIL_FETCHED_AT, SPAIN_RAIL_RT, spainRailSnapshot } from "../helpers/spain-rail-fixture.js";
import { call, type Structured } from "../remote/helpers.js";

const { transit_realtime: T } = GtfsRealtimeBindings;
/** SYNTHETIC GTFS-RT FeedMessage bytes. */
const encode = (entity: Record<string, unknown>[], timestamp: number): Uint8Array =>
  T.FeedMessage.encode(T.FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "2.0", timestamp }, entity })).finish();

const clients: Client[] = [];
afterAll(() => Promise.all(clients.map((c) => c.close())));

/** An MCP client over `dir`'s store, the clock at `nowMs`, fetch serving `bytes` per URL (mutable; anything else 404). */
async function connect(dir: string, nowMs: number | { ms: number }, bytes: Record<string, Uint8Array>): Promise<Client> {
  const clock = typeof nowMs === "number" ? { ms: nowMs } : nowMs;
  const fetchImpl = (async (u: string | URL | Request) => {
    const url = typeof u === "string" ? u : u instanceof URL ? u.toString() : u.url;
    return bytes[url] ? new Response(bytes[url]) : new Response("not found", { status: 404 });
  }) as typeof fetch;
  const ctx = new AppContext({ region: spainRail, dataDir: dir, now: () => clock.ms, realtime: { fetch: fetchImpl, env: {} } });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(x);
  const client = new Client({ name: "consistency-test", version: "0" });
  await client.connect(y);
  clients.push(client);
  return client;
}

const recorded = () => Object.fromEntries(Object.entries(SPAIN_RAIL_RT).map(([u, f]) => [u, spainRailSnapshot(f)]));

/** One tool's reading of the train at the boarding stop. */
interface Verdict {
  kind: "live" | "doubted" | "stale" | "canceled" | "skipped" | "unknown";
  delay?: number | null;
  reason?: string | null;
}

const fromTrain = (t: Structured, stopId: string): Verdict => {
  if (t.state === "cancelled") return { kind: "canceled" };
  if ((t.stops as Structured[] | undefined)?.find((s) => s.stopId === stopId)?.skipped) return { kind: "skipped" };
  if (t.delayConflict) return { kind: "doubted", reason: t.delayConflict.reason };
  if (t.delaySeconds !== null) return { kind: "live", delay: t.delaySeconds };
  return { kind: "unknown" };
};
const fromRow = (r: Structured): Verdict =>
  r.status === "canceled"
    ? { kind: "canceled" }
    : r.status === "canceled-at-this-stop"
      ? { kind: "skipped" }
      : /^(delay-(contradicted|outdated)|cancellation-conflict)$/.test(r.reasonCode ?? "")
        ? { kind: "doubted" }
        : r.reasonCode === "stale-feed"
          ? { kind: "stale", reason: "stale-feed" }
          : r.delaySeconds !== null
            ? { kind: "live", delay: r.delaySeconds }
            : { kind: "unknown", reason: r.reasonCode };
const fromLeg = (l: Structured): Verdict =>
  l.realtime.status === "canceled"
    ? { kind: "canceled" }
    : l.realtime.reason === "live-delay-contradicted"
      ? { kind: "doubted" }
      : l.realtime.reason === "stale-feed"
        ? { kind: "stale", reason: "stale-feed" }
        : l.realtimeDepartureSeconds !== null
          ? { kind: "live", delay: l.realtimeDepartureSeconds - l.scheduledDepartureSeconds }
          : { kind: "unknown", reason: l.realtime.reason };
const fromAssessed = (a: Structured): Verdict =>
  a.status === "canceled"
    ? { kind: "canceled" }
    : a.status === "board-stop-skipped"
      ? { kind: "skipped" }
      : a.reason === "live-delay-contradicted"
        ? { kind: "doubted" }
        : a.reason === "stale-feed"
          ? { kind: "stale", reason: "stale-feed" }
          : a.departureDelaySeconds !== null
            ? { kind: "live", delay: a.departureDelaySeconds }
            : { kind: "unknown", reason: a.reason };

interface Reading {
  train: Verdict;
  board: Verdict | null;
  plan: Verdict | null;
  check: Verdict | null;
  serviceDate: string;
  rowServiceDate: string | null;
  planServiceDate: string | null;
  trainLabel: string;
  boardLabel: string | null;
}

/**
 * The five tools on one train: train_status by number; stop_board at `stop` (default: its first stop not yet
 * passed); plan_journey from there to its next stop, now; check_journey_disruptions on the planned itinerary
 * that rides it (or, when live data removed it from plans, on the timetable plan).
 */
async function readAll(client: Client, store: Pick<StaticStore, "trainTwins">, nowMs: number, train: string, opts: { stop?: string; date?: string } = {}): Promise<Reading> {
  const ts = await call(client, "train_status", { train_number: train, ...(opts.date ? { date: opts.date } : {}) });
  expect(ts.s.status, `${train}: ${ts.text}`).toBe("ok");
  const t = ts.s.trains[0] as Structured;
  const stops = t.stops as Structured[];
  // Its first stop not yet passed whose timetable departure is still ahead (a board lists past times only while live).
  const ahead = (s: Structured) => !s.passed && s.scheduledDeparture && Date.parse(s.scheduledDeparture) >= nowMs;
  const at = opts.stop ?? (stops.find(ahead) ?? stops.find((s) => !s.passed && s.scheduledDeparture))?.stopId;
  expect(at, `${train}: a stop not yet passed`).toBeDefined();
  const i = stops.findIndex((s) => s.stopId === at);
  const to = (stops.slice(i + 1).find((s) => !s.skipped) ?? stops[i + 1]!).stopId as string;
  const ids = new Set<string>((t.variants as Structured[]).map((v) => v.tripId));
  for (const id of [...ids]) for (const w of store.trainTwins?.(id) ?? []) ids.add(w.tripId);

  const b = await call(client, "stop_board", { stop_id: at, limit: 50, window_minutes: 240, language: "en" });
  expect(b.s, `${train}: stop_board ${at}: ${b.text}`).toBeDefined();
  const row = (b.s.departures as Structured[]).find((r) => r.serviceDate === t.serviceDate && (ids.has(r.tripId) || (r.alsoRunsAs ?? []).some((x: Structured) => ids.has(x.tripId))));

  const local = new Date(nowMs + 3600_000).toISOString(); // Madrid is UTC+1 in December
  const when = { date: local.slice(0, 10), time: local.slice(11, 16) };
  const rides = (alt: Structured) => (alt.itinerary.legs as Structured[]).find((l) => l.mode === "transit" && ids.has(l.tripId));
  const plan = await call(client, "plan_journey", { from_stop_id: at, to_stop_id: to, ...when, max_alternatives: 5 });
  let alt = (plan.s?.plan?.alternatives as Structured[] | undefined)?.find(rides);
  const leg = alt ? rides(alt)! : null;
  if (!alt) {
    // Not offered live (cancelled, or the stop is skipped): check the timetable plan that rides it.
    const sched = await call(client, "plan_journey", { from_stop_id: at, to_stop_id: to, ...when, max_alternatives: 5, apply_realtime: false });
    alt = (sched.s?.plan?.alternatives as Structured[] | undefined)?.find(rides);
  }
  let check: Verdict | null = null;
  if (alt) {
    const c = await call(client, "check_journey_disruptions", { itinerary: alt.itinerary });
    const legIndex = (alt.itinerary.legs as Structured[]).indexOf(rides(alt)!);
    check = fromAssessed((c.s.report.assessment.legs as Structured[]).find((x) => x.legIndex === legIndex)!);
  }
  return {
    train: fromTrain(t, at!),
    board: row ? fromRow(row) : null,
    plan: leg ? fromLeg(leg) : null,
    check,
    serviceDate: t.serviceDate,
    rowServiceDate: row?.serviceDate ?? null,
    planServiceDate: leg?.serviceDate ?? null,
    trainLabel: t.delayLabel,
    boardLabel: row?.dataStatus ?? null,
  };
}

/** Every tool that answered agrees on the kind; the per-stop tools (board, plan, check) on the delay too. */
function expectAgreement(r: Reading, label: string) {
  const all = [["train_status", r.train], ["stop_board", r.board], ["plan_journey", r.plan], ["check_journey_disruptions", r.check]] as const;
  const kinds = all.filter(([, v]) => v !== null).map(([n, v]) => `${n}=${v!.kind}`);
  expect(new Set(all.filter(([, v]) => v).map(([, v]) => v!.kind)).size, `${label}: ${kinds.join(", ")}`).toBe(1);
  const delays = all.slice(1).filter(([, v]) => v?.kind === "live").map(([n, v]) => `${n}=${v!.delay}`);
  expect(new Set(delays.map((d) => d.split("=")[1])).size, `${label}: ${delays.join(", ")}`).toBeLessThanOrEqual(1);
}

describe("five tools on the recorded snapshots (17:40:13Z)", () => {
  let client: Client;
  let store: Awaited<ReturnType<typeof buildSpainRailStore>>["store"];
  beforeAll(async () => {
    const built = await buildSpainRailStore();
    store = built.store;
    client = await connect(built.dir, SPAIN_RAIL_FETCHED_AT, recorded());
  }, 180_000);

  const cases: Array<[string, string, Verdict["kind"], string?]> = [
    ["00192", "an AVE with a live delay", "live"],
    ["04176", "an Alvia with only a trip-level delay (+9 min)", "live"],
    ["15020", "a regional whose Rodalies twin observed it further along (+2 min, carried past the shared stops)", "live"],
    ["15876", "a Rodalies train whose LD twin has the newer delay (+21 min)", "live"],
    ["71852", "a delay contradicted by the train's fresh position (Poo)", "doubted"],
    ["09725", "an update predicting a stop the train should have passed long ago", "doubted"],
    ["13946", "a cancelled train", "canceled"],
    // The LD feed cancels 71874 (bare), the Cercanías feed has its C5 twin on time with a fresh position: unclear.
    ["71874", "feeds that disagree on a cancellation (LD cancelled, Cercanías C5 twin running)", "doubted"],
    ["71874", "the same, where only the LD trip departs (Karrantza onwards)", "doubted", "ROD_05497"],
    // A boardable stop the update skips (18035's skipped Atocha only sets down: never a departure, see realtime-mcp.test.ts).
    ["28452", "a stop the update skips", "skipped", "ROD_71708"],
  ];
  for (const [train, what, kind, stop] of cases) {
    it(`${train}: ${what}`, async () => {
      const r = await readAll(client, store, SPAIN_RAIL_FETCHED_AT, train, stop ? { stop } : {});
      expectAgreement(r, train);
      expect(r.train.kind).toBe(kind);
      expect(r.board, `${train}: a board row`).not.toBeNull();
      // A cancelled train, or one not stopping here, is never offered by the planner; otherwise every tool answers.
      if (kind === "canceled" || kind === "skipped") expect(r.plan).toBeNull();
      else expect(r.plan, `${train}: a plan leg`).not.toBeNull();
      if (kind !== "skipped") expect(r.check, `${train}: a checked leg`).not.toBeNull();
    });
  }

  it("a stale feed (the same bytes 10 min later): no tool shows a live time, and all say why (stale-feed)", async () => {
    const built = await buildSpainRailStore();
    const later = SPAIN_RAIL_FETCHED_AT + 10 * 60_000;
    const stale = await connect(built.dir, later, recorded());
    for (const train of ["00192", "15876"]) {
      const r = await readAll(stale, store, later, train);
      expect(r.train).toEqual({ kind: "unknown" });
      // The same label as the board's row: the feed is there but stale (NO LIVE DATA), not "no live source" (SCHEDULED).
      expect(r.trainLabel).toBe("NO LIVE DATA");
      expect(r.boardLabel).toBe("SIN DATOS EN TIEMPO REAL");
      for (const v of [r.board, r.plan, r.check]) expect(v).toEqual({ kind: "stale", reason: "stale-feed" });
    }
  });
});

/**
 * A copy of the fixture with three SYNTHETIC timetable rows: R2 26448 (a copy of 25448 five hours later, running
 * past midnight) on the 16th as 5149X26448R2 and on the 17th as 5150J26448R2 (Renfe Cercanías publishes one
 * service id per day, so one train has one trip id per day).
 */
async function midnightStore() {
  const dir = mkdtempSync(join(tmpdir(), "transit-mcp-consistency-"));
  const cer = join(dir, "renfe-cercanias");
  cpSync(join(SPAIN_RAIL_DIR, "renfe-cercanias"), cer, { recursive: true });
  const later = (t: string) => {
    const [h, m, x] = t.split(":").map(Number);
    const s = h! * 3600 + m! * 60 + x! + 5 * 3600 + 20 * 60;
    return [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60].map((n) => String(n).padStart(2, "0")).join(":");
  };
  const file = (f: string) => readFileSync(join(cer, f), "utf8").trimEnd().split("\n");
  const trip = file("trips.txt").find((l) => l.includes(",5149X25448R2,"))!;
  const times = file("stop_times.txt").filter((l) => l.startsWith("5149X25448R2,"));
  const add = (f: string, rows: string[]) => writeFileSync(join(cer, f), [...file(f), ...rows].join("\n") + "\n");
  add("calendar.txt", ["5150J,0,0,0,1,0,0,0,20261217,20261217"]);
  add("trips.txt", ["5149X", "5150J"].map((sv) => trip.replace(",5149X,5149X25448R2,", `,${sv},${sv}26448R2,`).replace(",5149X25448,", `,${sv}26448,`)));
  add(
    "stop_times.txt",
    ["5149X", "5150J"].flatMap((sv) => times.map((l) => {
      const [, a, d, ...rest] = l.split(",");
      return [`${sv}26448R2`, later(a!), later(d!), ...rest].join(",");
    })),
  );
  await ingestRegion({
    region: spainRail,
    dataDir: dir,
    offline: true,
    now: SPAIN_RAIL_FETCHED_AT,
    feedOverrides: { "renfe-ld": join(SPAIN_RAIL_DIR, "renfe-ld"), "renfe-cercanias": cer, "renfe-stations": join(SPAIN_RAIL_DIR, "estaciones.csv") },
  });
  return { dir, store: openCurrentStore(spainRail.id, dir) };
}

describe("five tools across midnight (SYNTHETIC, the 2026-12-17 00:04 pattern)", () => {
  // 00:05 in Madrid on the 17th: R2 26448 of the 16th is on its way, 5 min late.
  const nowMs = Date.UTC(2026, 11, 16, 23, 5, 0);
  const URL = "https://gtfsrt.renfe.com/trip_updates.pb";
  const update = (tripId: string, delay: number) =>
    encode([{ id: `TUUPDATE_${tripId}`, tripUpdate: { trip: { tripId }, delay, stopTimeUpdate: [{ stopId: "79102", arrival: { delay } }] } }], nowMs / 1000 - 5);
  let built: Awaited<ReturnType<typeof midnightStore>>;
  beforeAll(async () => {
    built = await midnightStore();
  }, 180_000);

  it("a train of the previous service day after midnight: every tool reads its run on the 16th, +5 min", async () => {
    const client = await connect(built.dir, nowMs, { [URL]: update("5149X26448R2", 300) });
    const r = await readAll(client, built.store, nowMs, "26448");
    expectAgreement(r, "26448");
    expect(r.train).toEqual({ kind: "live", delay: 300 });
    expect([r.serviceDate, r.rowServiceDate, r.planServiceDate]).toEqual(["20261216", "20261216", "20261216"]);
    expect([r.board, r.plan, r.check]).toEqual([{ kind: "live", delay: 300 }, { kind: "live", delay: 300 }, { kind: "live", delay: 300 }]);
  });

  it("the feed names the 17th's trip with -86,100 s: the same run on the 16th, +5 min, in every tool (not only train_status)", async () => {
    const client = await connect(built.dir, nowMs, { [URL]: update("5150J26448R2", -86_100) });
    const r = await readAll(client, built.store, nowMs, "26448");
    expectAgreement(r, "26448 (-1 day)");
    expect([r.serviceDate, r.rowServiceDate, r.planServiceDate]).toEqual(["20261216", "20261216", "20261216"]);
    expect([r.train, r.board, r.plan, r.check]).toEqual(Array(4).fill({ kind: "live", delay: 300 }));
  });
});

describe("a núcleo missing from one Cercanías snapshot (SYNTHETIC, the 22:37Z pattern): the bridge is read alike", () => {
  const URL = "https://gtfsrt.renfe.com/trip_updates.pb";
  const t0 = SPAIN_RAIL_FETCHED_AT / 1000 - 5;
  const madrid = { id: "TUUPDATE_1049X19708C5", tripUpdate: { trip: { tripId: "1049X19708C5" }, delay: 120 } };
  const rodalies = { id: "TUUPDATE_5149X25448R2", tripUpdate: { trip: { tripId: "5149X25448R2" }, delay: 180 } };

  it("within 180 s every tool keeps the bridged +3 min; past it every tool says the feed has no trips for this network", async () => {
    const { store, dir } = await buildSpainRailStore();
    const clock = { ms: SPAIN_RAIL_FETCHED_AT };
    const bytes: Record<string, Uint8Array> = { [URL]: encode([madrid, rodalies], t0) };
    const client = await connect(dir, clock, bytes);
    expect((await readAll(client, store, clock.ms, "25448")).train).toEqual({ kind: "live", delay: 180 });
    // 60 s later Rodalies is missing from the file; Madrid is still there.
    clock.ms += 60_000;
    bytes[URL] = encode([madrid], t0 + 60);
    const gap = await readAll(client, store, clock.ms, "25448");
    expectAgreement(gap, "25448 bridged");
    expect([gap.train, gap.board, gap.plan, gap.check]).toEqual(Array(4).fill({ kind: "live", delay: 180 }));
    clock.ms += 140_000;
    bytes[URL] = encode([madrid], t0 + 200);
    const past = await readAll(client, store, clock.ms, "25448");
    expect(past.train).toEqual({ kind: "unknown" });
    for (const v of [past.board, past.plan, past.check]) expect(v).toEqual({ kind: "unknown", reason: "no-trip-updates" });
  });
});

describe("a train 43 min late at a stop it was due at 39 min ago (SYNTHETIC delay on R2 25448)", () => {
  const URL = "https://gtfsrt.renfe.com/trip_updates.pb";
  const late = { id: "TUUPDATE_5149X25448R2", tripUpdate: { trip: { tripId: "5149X25448R2" }, delay: 2580 } };

  it("the board lists it as the planner and train_status do (the planner's 60 min live look-back), +43 min", async () => {
    const { store, dir } = await buildSpainRailStore();
    const client = await connect(dir, SPAIN_RAIL_FETCHED_AT, { [URL]: encode([late], SPAIN_RAIL_FETCHED_AT / 1000 - 5) });
    // Barcelona-Sants: timetable 18:01, now 18:40 local.
    const r = await readAll(client, store, SPAIN_RAIL_FETCHED_AT, "25448", { stop: "ROD_71801" });
    expectAgreement(r, "25448 +43");
    expect([r.train, r.board, r.plan, r.check]).toEqual(Array(4).fill({ kind: "live", delay: 2580 }));
  });
});

describe("AV/LD bare cancellations whose service day cannot be told (SYNTHETIC, the 22:28Z pattern)", () => {
  // 23:30 in Madrid: morning trains whose calendar also runs tomorrow, cancelled without a day.
  const nowMs = Date.UTC(2026, 11, 16, 22, 30, 0);
  const URL = "https://gtfsrt.renfe.com/trip_updates_LD.pb";
  const bytes = {
    [URL]: encode(
      [
        { id: "TUUPDATE_0118112026-12-15", tripUpdate: { trip: { tripId: "0118112026-12-15" }, delay: 600 } },
        ...["0948012026-12-15", "1412312026-12-15"].map((id) => ({ id: `TUCANCEL_${id}`, tripUpdate: { trip: { tripId: id, scheduleRelationship: "CANCELED" } } })),
      ],
      nowMs / 1000 - 10,
    ),
  };

  it("no tool reports them cancelled, running or on time: tomorrow's run is unknown everywhere", async () => {
    const { dir } = await buildSpainRailStore();
    const client = await connect(dir, nowMs, bytes);
    const ts = await call(client, "train_status", { train_number: "09480", date: "2026-12-17" });
    const t = ts.s.trains[0] as Structured;
    expect([t.state, t.delaySeconds, t.delayLabel]).toEqual(["not-started", null, "NO LIVE DATA"]);
    const stops = t.stops as Structured[];
    const when = { date: "2026-12-17", time: new Date(Date.parse(stops[0]!.scheduledDeparture) - 60_000 + 3600_000).toISOString().slice(11, 16) };
    const plan = await call(client, "plan_journey", { from_stop_id: stops[0]!.stopId, to_stop_id: stops[1]!.stopId, ...when, max_alternatives: 5 });
    const alt = (plan.s.plan.alternatives as Structured[]).find((a) => (a.itinerary.legs as Structured[]).some((l) => l.tripId === "LD_0948012026-12-15"));
    expect(alt, plan.text).toBeDefined();
    const leg = (alt!.itinerary.legs as Structured[]).find((l) => l.tripId === "LD_0948012026-12-15")!;
    expect(fromLeg(leg)).toEqual({ kind: "unknown", reason: "trip-absent-from-overlay" });
    const c = await call(client, "check_journey_disruptions", { itinerary: alt!.itinerary });
    expect(["partially-unknown", "cannot-assess"]).toContain(c.s.report.status);
    expect(fromAssessed((c.s.report.assessment.legs as Structured[]).find((x) => x.tripId === "LD_0948012026-12-15")!)).toEqual({ kind: "unknown", reason: "trip-absent-from-overlay" });
    const cancelled = await call(client, "train_status", { cancelled_only: true });
    expect((cancelled.s.trains as Structured[]).map((x) => x.trainNumber)).not.toContain("09480");
  });
});

describe("alerts: service_alerts, stop_board and check_journey_disruptions name the same line alerts, with the same freshness", () => {
  for (const [label, offsetMs, coverage] of [["current", 0, "live"], ["stale (10 min later)", 10 * 60_000, "scheduled-only"]] as const) {
    it(`R2 25448 at Granollers Centre (${label})`, async () => {
      const { dir } = await buildSpainRailStore();
      const nowMs = SPAIN_RAIL_FETCHED_AT + offsetMs;
      const client = await connect(dir, nowMs, recorded());
      const stop = "ROD_79103";
      const sa = await call(client, "service_alerts", { stop_id: stop });
      const b = await call(client, "stop_board", { stop_id: stop, limit: 50, window_minutes: 120 });
      const local = new Date(SPAIN_RAIL_FETCHED_AT + 3600_000).toISOString();
      const sched = await call(client, "plan_journey", { from_stop_id: stop, to_stop_id: "ROD_79104", date: local.slice(0, 10), time: local.slice(11, 16), apply_realtime: false, max_alternatives: 5 });
      const alt = (sched.s.plan.alternatives as Structured[]).find((a) => (a.itinerary.legs as Structured[]).some((l) => l.tripId === "ROD_5149X25448R2"))!;
      const c = await call(client, "check_journey_disruptions", { itinerary: alt.itinerary });
      const rodalies = (ops: Structured[]) => ops.filter((o) => o.operatorId === "renfe-rodalies");
      // Same feed, same freshness in all three.
      const saOps = rodalies(sa.s.operators);
      const bOps = rodalies(b.s.perOperator.flatMap((o: Structured) => (o.feeds as Structured[]).filter((f) => f.kind === "alerts").map((f) => ({ ...f, operatorId: o.operatorId }))));
      const cOps = rodalies((c.s.report.provenance as Structured[]).filter((p) => p.kind === "alerts"));
      expect([...saOps, ...bOps, ...cOps].map((o) => o.coverage)).toEqual(Array(saOps.length + bOps.length + cOps.length).fill(coverage));
      // The R2 line alerts: the same ones at the stop (service_alerts), on its board and on the journey, by text
      // (identical texts are merged; Renfe's have no header, their text is the description).
      const text = (a: Structured) => a.header || a.description;
      const onLine = (a: Structured) => a.operatorId === "renfe-rodalies" && a.matchedBy.includes("route:ROD_51T0028R2");
      const saTexts = new Set(saOps.flatMap((o) => o.alerts as Structured[]).filter(onLine).map(text));
      const bTexts = new Set((b.s.alerts as Structured[]).filter(onLine).map(text));
      const cTexts = new Set((c.s.report.alerts as Structured[]).filter((a) => a.operatorId === "renfe-rodalies" && a.matches.includes("route ROD_51T0028R2")).map((a) => a.text));
      expect(saTexts.size).toBe(3);
      expect(bTexts).toEqual(saTexts);
      // check_journey_disruptions counts live alerts only; a stale feed is a caveat there, listed for reference elsewhere.
      expect(cTexts).toEqual(coverage === "live" ? saTexts : new Set());
      if (coverage !== "live") {
        expect(c.s.report.explanation).toMatch(/alert/i);
        expect([...saOps.flatMap((o) => o.alerts as Structured[]), ...(b.s.alerts as Structured[])].filter(onLine).every((a) => a.snapshotCoverage === "scheduled-only")).toBe(true);
      }
    });
  }
});

describe("feeds that disagree on a cancellation, the other way round (SYNTHETIC on R11 / Regional 15816)", () => {
  // The kept view is the Rodalies trip running +2 min; the LD feed sends a bare cancellation of its twin.
  const t0 = SPAIN_RAIL_FETCHED_AT / 1000 - 5;
  const bytes = () => ({
    "https://gtfsrt.renfe.com/trip_updates.pb": encode([{ id: "TUUPDATE_5149X15816R11", tripUpdate: { trip: { tripId: "5149X15816R11" }, delay: 120 } }], t0),
    "https://gtfsrt.renfe.com/trip_updates_LD.pb": encode([{ id: "TUCANCEL_1581612026-12-15", tripUpdate: { trip: { tripId: "1581612026-12-15", scheduleRelationship: "CANCELED" } } }], t0),
  });

  it("no tool shows the cancellation or the delay as fact; all say the cancellation is unclear", async () => {
    const { store, dir } = await buildSpainRailStore();
    const client = await connect(dir, SPAIN_RAIL_FETCHED_AT, bytes());
    const r = await readAll(client, store, SPAIN_RAIL_FETCHED_AT, "15816");
    expectAgreement(r, "15816");
    expect(r.train).toEqual({ kind: "doubted", reason: "cancel-conflict" });
    expect([r.board, r.plan, r.check].map((v) => v?.kind)).toEqual(["doubted", "doubted", "doubted"]);
    const ts = await call(client, "train_status", { train_number: "15816", language: "en" });
    expect(ts.text).toMatch(/cancellation unclear: running in its feed, reported cancelled in the other.*Regional 15816 \(Barcelona-Sants → Portbou, CANCELLED\)/);
  });
});
