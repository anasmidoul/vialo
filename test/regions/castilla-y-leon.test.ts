/**
 * Castilla y León on a SYNTHETIC feed in the Salamanca de Transportes format (test/fixtures/region-castilla-y-leon): the
 * region is valid and apart from the others, the places riders ask for are found, and every time is a scheduled one. No network.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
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

const FEED = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/region-castilla-y-leon/salamanca");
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
let fetches = 0;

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
  ingest = await ingestRegion({ region: castillaYLeon, dataDir, offline: true, feedOverrides: { "salamanca-urbanos": FEED } });
  const fetch = (async () => {
    fetches++;
    throw new Error("no network in tests");
  }) as unknown as typeof globalThis.fetch;
  const ctx = new AppContext({ region: castillaYLeon, dataDir, now: () => NOW_MS, realtime: { env: {}, fetch } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  client = new Client({ name: "castilla-y-leon-test", version: "0" });
  await client.connect(b);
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

  it("a query naming the city means Salamanca; Madrid's Barrio de Salamanca does not", () => {
    expect(cityInQuery(castillaYLeon, "Plaza Mayor, Salamanca")).toMatchObject({ city: "salamanca" });
    expect(cityInQuery(castillaYLeon, "Barrio de Salamanca")).toBeNull();
    expect(cityInQuery(castillaYLeon, "Avenida de Salamanca")).toBeNull();
  });
});

describe("Castilla y León ingest (fixture)", () => {
  it("keeps every stop, route and trip, prefixed, without warnings", () => {
    const feed = ingest.meta.feeds[0]!;
    expect(feed.counts).toMatchObject({ stopsKept: 15, routesKept: 4, tripsKept: 36, stopTimesDropped: 0, danglingStops: 0 });
    expect(feed.counts.idCollisions).toEqual({ routes: 0, services: 0, trips: 0 });
    expect(feed.warnings).toEqual([]);
  });
});

describe("places without a stop of their name", () => {
  it.each([
    ["Plaza Mayor", ["SAL_903", "SAL_904"]],
    ["plaza mayor, Salamanca", ["SAL_903", "SAL_904"]],
    ["estación de tren", ["SAL_901", "SAL_902"]],
    ["Estación de Renfe", ["SAL_901", "SAL_902"]],
    ["estacion de autobuses", ["SAL_905", "SAL_906"]],
    ["hospital", ["SAL_907", "SAL_908"]],
    ["Hospital Universitario", ["SAL_907", "SAL_908"]],
    ["Universidad", ["SAL_909", "SAL_910"]],
  ])("%s: asks which of the stops beside it", async (query, ids) => {
    expect(await found(query)).toEqual({ status: "ambiguous", ids });
  });

  it.each([
    ["Hospital Santísima Trinidad", "SAL_913"],
    ["Campus Miguel de Unamuno", "SAL_911"],
    ["Camino de las Aguas", "SAL_914"],
    ["calle Mayor de Chamberí", "SAL_912"],
    ["903", "SAL_903"],
  ])("%s: the one stop", async (query, id) => {
    expect(await found(query)).toEqual({ status: "resolved", ids: [id] });
  });

  it("another hospital or university is not taken for the known one", async () => {
    expect((await found("Universidad Inventada")).status).toBe("not-found");
    expect((await found("Hospital Inventado")).status).toBe("not-found");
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

  it("no fares: says so instead of a price", async () => {
    const r = await call("fare_quote", { from_stop_id: "SAL_901", to_stop_id: "SAL_907" });
    expect(r.text).toMatch(/no fare data/i);
    expect(r.text).not.toMatch(/€|EUR/);
  });

  it("coverage: no live source, and the line published without trips is reported as a gap", async () => {
    const r = await call("coverage_report");
    expect(r.text).toContain("only the urban buses of the city of Salamanca");
    expect(r.text).toContain("no verified live data source");
    expect(r.text).toMatch(/published without any trips? \(903/);
  });

  it("none of these answers used the network", () => {
    expect(fetches).toBe(0);
  });
});
