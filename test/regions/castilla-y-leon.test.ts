/**
 * Castilla y León on SYNTHETIC feeds in the format of each source (test/fixtures/region-castilla-y-leon): the region is
 * valid and apart from the others, the places riders ask for are found, and a time is live only when a fresh prediction
 * says so. Live payloads are invented here. No network.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { castillaYLeon } from "../../src/regions/castilla-y-leon.js";
import { DEFAULT_REGION_ID, getRegion, listRegions, validateRegion } from "../../src/regions/index.js";
import { cityInQuery } from "../../src/stops/resolve.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";

const FEED = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/region-castilla-y-leon");
const FEEDS: Record<string, string> = {
  "salamanca-urbanos": "salamanca", "valladolid-urbanos": "valladolid", "avila-urbanos": "avila", "soria-urbanos": "soria",
  viagon: "viagon", "autos-alvarez": "autos-alvarez", ancebus: "ancebus", "renfe-cercanias-leon": "renfe",
};
/** Monday 2027-01-11, 08:10 in Salamanca. */
const NOW_MS = Date.parse("2027-01-11T07:10:00Z");

type Candidate = { stopId: string };
type Structured = Record<string, unknown> & {
  status?: string;
  candidates?: Candidate[];
  departures?: Array<Record<string, unknown>>;
  plan?: { alternatives: Array<{ itinerary: { legs: Array<Record<string, unknown>> } }> };
};
let ingest: IngestResult;
let client: Client;
let connect: () => Promise<void>;
const fetched: string[] = [];
let auvasaDown = false;

const { FeedMessage } = GtfsRealtimeBindings.transit_realtime;
const at = (hhmm: string) => Date.parse(`2027-01-11T${hhmm}:00+01:00`) / 1000;
const pb = (entity: object[]) =>
  FeedMessage.encode(FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "1.0", timestamp: NOW_MS / 1000 - 5 }, entity })).finish();
/** As the real feeds: AUVASA names a stop by its sequence only, with an arrival time; Renfe names it by id. */
const LIVE: Record<string, () => Uint8Array> = {
  "http://212.170.201.204:50080/GTFSRTapi/api/tripupdate": () =>
    pb([{ id: "u1", tripUpdate: { trip: { tripId: "L91_0", routeId: "91", startDate: "20270111" }, stopTimeUpdate: [{ stopSequence: 3, arrival: { time: at("08:15") } }] } }]),
  "http://212.170.201.204:50080/GTFSRTapi/api/alert": () =>
    pb([{ id: "a1", alert: { effect: "DETOUR", informedEntity: [{ routeId: "91", stopId: "903" }], headerText: { translation: [{ text: "Desvío inventado", language: "es" }] } } }]),
  "http://212.170.201.204:50080/GTFSRTapi/api/vehicleposition": () => pb([]),
  "https://gtfsrt.renfe.com/trip_updates.pb": () =>
    pb([
      { id: "r1", tripUpdate: { trip: { tripId: "4799X90001C1" }, stopTimeUpdate: [{ stopId: "99002", arrival: { time: at("08:44") } }] } },
      { id: "r2", tripUpdate: { trip: { tripId: "1099X90001C1" }, stopTimeUpdate: [{ stopId: "99009", arrival: { time: at("08:30") } }] } },
    ]),
  "https://gtfsrt.renfe.com/alerts.pb": () => pb([]),
  "https://gtfsrt.renfe.com/vehicle_positions.pb": () => pb([]),
};

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
  return { isError: !!r.isError, s: r.structuredContent as Structured, text };
};
const found = async (query: string) => {
  const { s } = await call("resolve_stop", { query });
  return { status: s.status, ids: (s.candidates ?? []).map((c) => c.stopId).sort() };
};

beforeAll(async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "transit-mcp-fixture-cyl-"));
  const feedOverrides = Object.fromEntries(Object.entries(FEEDS).map(([id, dir]) => [id, resolve(FEED, dir)]));
  ingest = await ingestRegion({ region: castillaYLeon, dataDir, offline: true, feedOverrides });
  const fetch = ((input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    fetched.push(url);
    const body = auvasaDown && url.includes("GTFSRTapi") ? undefined : LIVE[url]?.();
    return Promise.resolve(body ? new Response(Buffer.from(body), { status: 200 }) : new Response('{"Message":"An error has occurred."}', { status: 500 }));
  }) as typeof globalThis.fetch;
  // No cache between tests that switch AUVASA off: each client has its own context.
  connect = async () => {
    const ctx = new AppContext({ region: castillaYLeon, dataDir, now: () => NOW_MS, realtime: { env: {}, fetch } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    client = new Client({ name: "castilla-y-leon-test", version: "0" });
    await client.connect(b);
  };
  await connect();
});

describe("Castilla y León region config", () => {
  it("is registered and valid; Catalonia stays the default", () => {
    expect(() => validateRegion(castillaYLeon)).not.toThrow();
    expect(getRegion("castilla-y-leon")).toBe(castillaYLeon);
    expect(DEFAULT_REGION_ID).toBe("catalonia");
  });

  it("its box overlaps no other region's", () => {
    const [x0, y0, x1, y1] = castillaYLeon.bbox;
    for (const r of listRegions().filter((o) => o.id !== castillaYLeon.id)) {
      const [a0, b0, a1, b1] = r.bbox;
      expect(x1 < a0 || a1 < x0 || y1 < b0 || b1 < y0, r.id).toBe(true);
    }
  });

  it("a query naming the city means Salamanca; an avenue of that name does not", () => {
    expect(cityInQuery(castillaYLeon, "Plaza Mayor, Salamanca")).toMatchObject({ city: "salamanca" });
    expect(cityInQuery(castillaYLeon, "Avenida de Salamanca")).toBeNull();
  });
});

describe("Castilla y León ingest (fixture)", () => {
  it("keeps every stop, route and trip, prefixed, without warnings", () => {
    const feed = ingest.meta.feeds.find((f) => f.feedId === "salamanca-urbanos")!;
    expect(feed.counts).toMatchObject({ stopsKept: 15, routesKept: 4, tripsKept: 36, stopTimesDropped: 0, danglingStops: 0 });
    expect(feed.counts.idCollisions).toEqual({ routes: 0, services: 0, trips: 0 });
    for (const f of ingest.meta.feeds) expect(f.warnings, f.feedId).toEqual([]);
  });

  it("of Renfe's national file, only León's Cercanías and its stations", async () => {
    const feed = ingest.meta.feeds.find((f) => f.feedId === "renfe-cercanias-leon")!;
    expect(feed.counts).toMatchObject({ routesKept: 1, routesFiltered: 1, tripsKept: 1, stopsKept: 3, stopsFiltered: 1 });
    expect((await found("Valle Inventado")).ids).toEqual(["CLE_99001"]);
  });
});

describe("places without a stop of their name", () => {
  it.each([
    ["Plaza Mayor, Salamanca", ["SAL_903", "SAL_904"]],
    ["Salamanca, estacion de autobuses", ["SAL_905", "SAL_906"]],
    ["hospital, Salamanca", ["SAL_907", "SAL_908"]],
    ["Hospital Universitario de Salamanca", ["SAL_907", "SAL_908"]],
    ["Universidad de Salamanca", ["SAL_909", "SAL_910"]],
    // Without a city: the stations of several cities, never only one. The same for a number two cities use.
    ["903", ["SAL_903", "VLL_903"]],
    ["Estación de tren", ["AVI_901", "VLL_902"]],
  ])("%s: asks which of the stops beside it", async (query, ids) => {
    expect(await found(query)).toEqual({ status: "ambiguous", ids });
  });

  it.each([
    ["Plaza Mayor de Valladolid", "VLL_901"],
    ["Estación de tren, Valladolid", "VLL_902"],
    ["Universidad, Valladolid", "VLL_903"],
    ["Hospital de Ávila", "AVI_902"],
    ["estación de autobuses de Soria", "SOR_901"],
    ["9004", "VLL_904"],
    ["Hospital Santísima Trinidad", "SAL_913"],
    ["Campus Miguel de Unamuno", "SAL_911"],
    ["Camino de las Aguas", "SAL_914"],
    ["calle Mayor de Chamberí", "SAL_912"],
  ])("%s: the one stop", async (query, id) => {
    expect(await found(query)).toEqual({ status: "resolved", ids: [id] });
  });

  it("the named city's stops come first when a street elsewhere shares the words", async () => {
    const { s } = await call("resolve_stop", { query: "estación de tren de Salamanca" });
    expect(s.candidates!.slice(0, 2).map((c) => c.stopId).sort()).toEqual(["SAL_901", "SAL_902"]);
  });

  it("another hospital or university is not taken for the known one", async () => {
    expect((await found("Universidad Inventada")).status).toBe("not-found");
    expect((await found("Hospital Inventado")).status).toBe("not-found");
  });

  it("Madrid's Barrio de Salamanca is not a place in the city of Salamanca", async () => {
    expect(await found("Barrio de Salamanca")).toEqual({ status: "not-found", ids: [] });
  });
});

describe("Castilla y León answers (fixture)", () => {
  it("departures are SEGÚN HORARIO, never live, with the credit", async () => {
    const r = await call("stop_board", { stop_id: "SAL_904", language: "es", limit: 10 });
    expect(r.isError).toBe(false);
    expect(new Set(r.s.departures!.map((d) => d.routeId))).toEqual(new Set(["SAL_9010022", "SAL_9020011"]));
    for (const d of r.s.departures!) expect(d).toMatchObject({ dataStatus: "HORARIO", liveTime: null });
    expect(r.text).toContain("SEGÚN HORARIO");
    expect(r.text).not.toMatch(/EN TIEMPO REAL|ESTIMACIÓN EN VIVO/);
    expect(r.text).toContain("Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal), datos explotados (procesados)");
    expect(r.text).toContain("Powered by MITRAMS");
  });

  it("nearby stops, with the rider's consent", async () => {
    const r = await call("nearby", { lat: 40.9651, lon: -5.6601, location_consent: true, radius_m: 100 });
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Gran Vía 901");
  });

  it("plans a journey with a change, scheduled only", async () => {
    const r = await call("plan_journey", { from_stop_id: "SAL_901", to_stop_id: "SAL_907", date: "2027-01-11", time: "08:15" });
    expect(r.isError).toBe(false);
    const legs = r.s.plan!.alternatives[0]!.itinerary.legs.filter((l) => l.mode === "transit");
    expect(legs.map((l) => l.routeShortName)).toEqual(["901", "902"]);
    for (const l of legs) expect(l.realtime).toMatchObject({ status: "scheduled-only" });
  });

  it("finds a regional bus that arrives more than three hours after the time asked", async () => {
    const r = await call("plan_journey", { from_stop_id: "ALV_Aldea Inventada", to_stop_id: "ALV_Zamora", date: "2027-01-11", time: "06:00" });
    const legs = r.s.plan!.alternatives[0]!.itinerary.legs.filter((l) => l.mode === "transit");
    expect(legs.map((l) => l.routeShortName)).toEqual(["ALDEA-ZAMORA"]);
  });

  it("no fares: says so instead of a price", async () => {
    const r = await call("fare_quote", { from_stop_id: "SAL_901", to_stop_id: "SAL_907" });
    expect(r.text).toMatch(/no fare data/i);
    expect(r.text).not.toMatch(/€|EUR/);
  });

  it("coverage: what is live, what is missing, and the line published without trips is reported as a gap", async () => {
    const r = await call("coverage_report");
    expect(r.text).toContain("city buses of Salamanca, Valladolid, Ávila and Soria");
    expect(r.text).toContain("AUVASA (Valladolid): live data available");
    expect(r.text).toContain("AvilaBus (Ávila): no verified live data source");
    expect(r.text).toContain("Burgos (licence unresolved)");
    expect(r.text).toMatch(/published without any trips? \(903/);
  });

  it.each([
    ["Ávila", "AVI_901", "MITRAMS"],
    ["Soria", "SOR_901", "MITRAMS"],
    ["Autos Álvarez", "ALV_Aldea Inventada", "MITRAMS"],
    ["Ancebus", "ANC_CASERIO", "MITRAMS"],
  ])("%s: timetable only, with its credit", async (_, stop, credit) => {
    const r = await call("stop_board", { stop_id: stop, limit: 5 });
    expect(r.s.departures).toHaveLength(1);
    expect(r.s.departures![0]).toMatchObject({ dataStatus: "HORARIO", liveTime: null });
    expect(r.text).toContain(credit);
  });

  it("an expired regional timetable is said to have ended, not to have no service", async () => {
    const r = await call("stop_board", { stop_id: "VIA_PUEBLO INVENTADO" });
    expect(r.s.departures).toEqual([]);
    expect(r.text).toContain("ends 2026-12-31");
    expect(r.text).toContain("not evidence of no service");
  });

  it("asks only the published live feeds", () => {
    expect(fetched.length).toBeGreaterThan(0);
    for (const url of fetched) expect(Object.keys(LIVE)).toContain(url);
  });
});

describe("live data (invented payloads)", () => {
  it("Valladolid: a prediction that names the stop by sequence is live at that stop, with AUVASA's credit", async () => {
    const r = await call("stop_board", { stop_id: "VLL_903", limit: 2 });
    expect(r.s.departures![0]).toMatchObject({ tripId: "VLL_L91_0", dataStatus: "EN TIEMPO REAL", delaySeconds: 180 });
    expect(r.s.departures![1]).toMatchObject({ tripId: "VLL_L91_1", liveTime: null });
    expect(r.text).toContain("Fuente: AUVASA (CC BY 3.0 ES)");
    expect(r.text).toContain("Desvío inventado");
  });

  it("Cercanías León: live from Renfe's national feed, other núcleos ignored", async () => {
    const r = await call("stop_board", { stop_id: "CLE_99002", limit: 2 });
    expect(r.s.departures![0]).toMatchObject({ tripId: "CLE_4799X90001C1", dataStatus: "EN TIEMPO REAL", delaySeconds: 240 });
    expect(r.text).toContain("Renfe Operadora (CC BY 4.0)");
  });

  it("when AUVASA's feed fails, the timetable is shown and nothing is called live", async () => {
    auvasaDown = true;
    try {
      await connect();
      const r = await call("stop_board", { stop_id: "VLL_903", limit: 2 });
      expect(r.s.departures).toHaveLength(2);
      for (const d of r.s.departures!) expect(d).toMatchObject({ dataStatus: "SIN DATOS EN TIEMPO REAL", liveTime: null });
    } finally {
      auvasaDown = false;
    }
  });
});
