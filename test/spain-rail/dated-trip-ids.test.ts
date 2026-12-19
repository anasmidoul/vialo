/**
 * Renfe AV/LD trip ids embed the start date of a calendar period that Renfe's daily file renames (measured: 0 of
 * the 220 live ids of 2026-12-17 07:31Z are in the 2026-12-16 file, 220 of 220 in the 2026-12-17 one; by number +
 * variant on the service day the 16th's file has 220, 218 with the same timetable). Here the recorded 17:40Z
 * trip updates (Renfe, CC BY 4.0) get the date part of every id rewritten (SYNTHETIC: as the next day's file names
 * them), and the fixture store plays a store built from the previous file.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import type { SqliteStore } from "../../src/store/sqlite-store.js";
import { buildSpainRailStore, SPAIN_RAIL_FETCHED_AT, SPAIN_RAIL_RT, spainRailSnapshot } from "../helpers/spain-rail-fixture.js";
import { call, type Structured } from "../remote/helpers.js";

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

/**
 * Every tool that shows a train matched by number says its timetable times come from the previous daily file:
 * train_status, stop_board, plan_journey and check_journey_disruptions, in the JSON (timetableFromPreviousFile) and
 * in the summary (en/es/ca where the tool has languages). Alvia 00192 at its next stop (live delay in the
 * recording), with the LD ids renamed as above; the recorded ids (the store's own file) are not marked.
 */
describe("a train matched by number is marked in every tool", () => {
  const clients: Client[] = [];
  let dir: string;
  afterAll(() => Promise.all(clients.map((c) => c.close())));
  beforeAll(async () => {
    dir = (await buildSpainRailStore()).dir;
  }, 180_000);

  async function client(ld: Uint8Array): Promise<Client> {
    const bytes: Record<string, Uint8Array> = Object.fromEntries(Object.entries(SPAIN_RAIL_RT).map(([u, f]) => [u, spainRailSnapshot(f)]));
    bytes[URL] = ld;
    const fetchImpl = (async (u: string | URL | Request) => {
      const url = typeof u === "string" ? u : u instanceof globalThis.URL ? u.toString() : u.url;
      return bytes[url] ? new Response(bytes[url]) : new Response("not found", { status: 404 });
    }) as typeof fetch;
    const ctx = new AppContext({ region: spainRail, dataDir: dir, now: () => SPAIN_RAIL_FETCHED_AT, realtime: { fetch: fetchImpl, env: {} } });
    const [x, y] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(x);
    const c = new Client({ name: "dated-trip-ids-test", version: "0" });
    await c.connect(y);
    clients.push(c);
    return c;
  }

  /** The four tools on 00192, from its first stop not yet passed to the next one. */
  async function readAll(c: Client, language: string) {
    const ts = await call(c, "train_status", { train_number: "00192", language });
    const t = ts.s.trains[0] as Structured;
    const stops = t.stops as Structured[];
    const i = stops.findIndex((s) => !s.passed && s.scheduledDeparture && Date.parse(s.scheduledDeparture) >= SPAIN_RAIL_FETCHED_AT);
    const [at, to] = [stops[i]!.stopId as string, stops[i + 1]!.stopId as string];
    const ids = new Set((t.variants as Structured[]).map((v) => v.tripId as string));
    const list = await call(c, "train_status", { product: t.product, language, limit: 50 });
    const b = await call(c, "stop_board", { stop_id: at, limit: 50, window_minutes: 240, language });
    const row = (b.s.departures as Structured[]).find((r) => ids.has(r.tripId));
    const local = new Date(SPAIN_RAIL_FETCHED_AT + 3600_000).toISOString();
    const plan = await call(c, "plan_journey", { from_stop_id: at, to_stop_id: to, date: local.slice(0, 10), time: local.slice(11, 16), max_alternatives: 5 });
    const rides = (alt: Structured) => (alt.itinerary.legs as Structured[]).find((l) => l.mode === "transit" && ids.has(l.tripId));
    const alt = (plan.s.plan.alternatives as Structured[]).find(rides)!;
    const check = await call(c, "check_journey_disruptions", { itinerary: alt.itinerary });
    const legIndex = (alt.itinerary.legs as Structured[]).indexOf(rides(alt)!);
    return {
      t,
      tsText: ts.text,
      listed: (list.s.trains as Structured[]).find((x) => x.trainNumber === "00192"),
      listText: list.text,
      row,
      boardText: b.text,
      leg: rides(alt)!,
      altSummary: alt.summary as string,
      assessed: (check.s.report.assessment.legs as Structured[]).find((x) => x.legIndex === legIndex)!,
      checkText: check.text,
    };
  }

  const said = {
    en: { train: "Timetable times from the previous daily file", list: "timetable from the previous daily file", board: "Timetable times from the previous daily file, may have changed: " },
    es: { train: "Horario del archivo diario anterior", list: "horario del archivo diario anterior", board: "Horario del archivo diario anterior, puede haber cambiado: " },
    ca: { train: "Horari del fitxer diari anterior", list: "horari del fitxer diari anterior", board: "Horari del fitxer diari anterior, pot haver canviat: " },
  };
  for (const [language, words] of Object.entries(said)) {
    it(`ids from the next daily file (${language})`, async () => {
      const r = await readAll(await client(renamed("2026-12-18")), language);
      expect(r.t.delaySeconds).not.toBeNull(); // still live: matched, not dropped
      expect(r.t.timetableFromPreviousFile).toBe(true);
      expect(r.t.noteCodes).toContainEqual({ code: "older-timetable" });
      expect(r.tsText).toContain(words.train);
      expect(r.listed?.timetableFromPreviousFile).toBe(true);
      expect(r.listText).toContain(words.list);
      expect(r.row?.timetableFromPreviousFile).toBe(true);
      expect(r.row?.dataStatus).toBe("EN TIEMPO REAL");
      expect(r.boardText).toContain(words.board);
      expect(r.leg.timetableFromPreviousFile).toBe(true);
      expect(r.leg.realtime.status).toBe("live");
      expect(r.altSummary).toContain("timetable times from the previous daily file (may have changed)");
      expect(r.assessed.timetableFromPreviousFile).toBe(true);
      expect(r.checkText).toContain("Timetable times from the previous daily timetable file");
    });
  }

  it("the store's own ids: nothing is marked", async () => {
    const r = await readAll(await client(spainRailSnapshot("trip_updates_LD_20261216T174013Z.pb")), "en");
    expect(r.t.delaySeconds).not.toBeNull();
    for (const x of [r.t, r.listed, r.row, r.leg, r.assessed]) expect(x?.timetableFromPreviousFile).toBeUndefined();
    for (const text of [r.tsText, r.listText, r.boardText, r.altSummary, r.checkText]) expect(text).not.toMatch(/previous daily/);
  });
});
