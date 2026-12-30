/**
 * Several regions in one server (src/mcp/router.ts) on the Catalonia Renfe slice and the Madrid fixture store,
 * through the MCP protocol. The first block is the Catalonia guarantee: with Madrid added, every Catalonia call
 * answers exactly as a Catalonia-only server does.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { madrid } from "../../src/regions/madrid.js";
import { AppContext, type ToolContext } from "../../src/mcp/context.js";
import { disabledOperatorsByRegion, regionIdsFromEnv } from "../../src/mcp/runtime.js";
import { pointsIn, RegionRouter, stopIdsIn } from "../../src/mcp/router.js";
import { createServer } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { buildMadridFixtureStore } from "../helpers/madrid-fixture.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;

async function connect(ctx: ToolContext): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  // An unresolved place names the regions served (its own test in router-names.test.ts), which differ between these servers.
  const own = (t: string) => t.replace(/\nStops and timetables here cover only .*/, "");
  const s = r.structuredContent as Structured;
  return { isError: !!r.isError, s: typeof s?.summary === "string" ? { ...s, summary: own(s.summary) } : s, text: own((r.content as Array<{ text: string }>)[0]!.text) };
};

describe("several regions in one server", () => {
  let catOnly: Client;
  let madOnly: Client;
  let both: Client;
  beforeAll(async () => {
    const [cat, mad] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    const ctx = (region: typeof catalonia, dir: string) => new AppContext({ region, dataDir: dir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
    catOnly = await connect(ctx(sliceRegion, cat.dir));
    madOnly = await connect(ctx(madrid, mad.dir));
    both = await connect(new RegionRouter([ctx(sliceRegion, cat.dir), ctx(madrid, mad.dir)]));
  });

  it("Catalonia calls answer exactly as on a Catalonia-only server", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["resolve_stop", { query: "Sants" }],
      ["resolve_stop", { query: "Passeig de Gràcia", detail: "full" }],
      ["resolve_stop", { query: "71802" }],
      ["resolve_stop", { query: "Nowhere Xyz" }],
      ["lines_at_stop", { stop_id: "ROD_71801" }],
      ["stop_board", { stop_id: "ROD_71802", window_minutes: 60 }],
      ["stop_board", { stop_id: "ROD_71708", prefer: "live", language: "en" }],
      ["stop_board", { stop_id: "NOPE_1" }],
      ["nearby", { lat: 41.3799, lon: 2.141, location_consent: true }],
      ["plan_journey", { from_stop_id: "ROD_71801", to_stop_id: "ROD_71708", date: "2026-12-11", time: "21:30" }],
      ["check_journey_disruptions", { from_stop_id: "ROD_71801", to_stop_id: "ROD_71708", date: "2026-12-11", time: "21:30" }],
      ["service_alerts", { stop_id: "ROD_71801" }],
      ["fare_quote", { from_stop_id: "ROD_71801", to_stop_id: "ROD_71708" }],
      // Without region these two add a line naming Madrid (router-names.test.ts).
      ["recommend_fare_title", { trips_per_month: 40, zones: 1, region: "catalonia" }],
      ["coverage_report", { region: "catalonia" }],
    ];
    for (const [name, args] of calls) {
      const { region: _omit, ...catArgs } = args;
      const [a, b] = [await call(catOnly, name, catArgs), await call(both, name, args)];
      expect({ name, ...b }).toEqual({ name, ...a });
    }
  });

  it("a stop id or a point selects its region: Madrid calls answer exactly as on a Madrid-only server", async () => {
    const calls: Array<[string, Record<string, unknown>]> = [
      ["stop_board", { stop_id: "REN_10000", window_minutes: 60 }],
      ["lines_at_stop", { stop_id: "par_8_99101" }],
      ["nearby", { lat: 40.4215, lon: -3.719, location_consent: true }],
      ["resolve_stop", { query: "Santa Eugenia" }],
      ["coverage_report", { region: "madrid" }],
    ];
    for (const [name, args] of calls) {
      const { region: _omit, ...madArgs } = args;
      const [a, b] = [await call(madOnly, name, madArgs), await call(both, name, args)];
      expect({ name, ...b }).toEqual({ name, ...a });
    }
  });

  it("a name found in both regions is ambiguous across them, never picked", async () => {
    const r = await call(both, "resolve_stop", { query: "Santa" });
    expect(r.s.status).toBe("ambiguous");
    expect(r.s.regions.map((x: Structured) => x.region)).toEqual(["catalonia", "madrid"]);
    expect(new Set(r.s.candidates.map((c: Structured) => c.region))).toEqual(new Set(["catalonia", "madrid"]));
    expect(r.text).toMatch(/not picking one/);
    // Narrowed by region: that region's own answer.
    expect(await call(both, "resolve_stop", { query: "Santa", region: "catalonia" })).toEqual(await call(catOnly, "resolve_stop", { query: "Santa" }));
  });

  it("a call naming two regions, or an unknown one, gets an honest error", async () => {
    const cross = await call(both, "plan_journey", { from_stop_id: "ROD_71801", to_stop_id: "REN_10000" });
    expect(cross.isError).toBe(true);
    expect(cross.s.error.code).toBe("several-regions");
    expect(cross.text).toMatch(/Catalunya.*and Comunidad de Madrid|does not combine regions/);
    // region is an enum of the served regions: anything else is refused before any tool runs.
    const unknown = await call(both, "coverage_report", { region: "valencia" });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).toMatch(/catalonia.*madrid/s);
  });

  it("one-region servers keep their tool schemas and instructions unchanged", async () => {
    for (const t of (await catOnly.listTools()).tools) expect(t.inputSchema.properties).not.toHaveProperty("region");
    expect(catOnly.getInstructions()).not.toMatch(/Regions:/);
    expect(both.getInstructions()).toMatch(/Regions: this server covers .*\(catalonia\), .*\(madrid\)/);
  });
});

describe("router helpers", () => {
  it("finds stop ids and points anywhere in the arguments", () => {
    expect(stopIdsIn({ stop_id: "A", from_stop_id: "B", itinerary: { legs: [{ fromStopId: "C", toStopId: "D", tripId: "T" }] }, towards: "E" })).toEqual(["A", "B", "C", "D"]);
    expect(pointsIn({ lat: 1, lon: 2, from_lat: 3, from_lon: 4, itinerary: { legs: [{ from: { kind: "coord", lat: 5, lon: 6 } }] } })).toEqual([
      { lat: 1, lon: 2 },
      { lat: 3, lon: 4 },
      { lat: 5, lon: 6 },
    ]);
  });

  it("region list from the environment: TRANSIT_MCP_REGIONS, else TRANSIT_MCP_REGION, else Catalonia", () => {
    expect(regionIdsFromEnv({})).toEqual(["catalonia"]);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGION: "madrid" })).toEqual(["madrid"]);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia, madrid" })).toEqual(["catalonia", "madrid"]);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid", TRANSIT_MCP_REGION: "catalonia" })).toEqual(["catalonia", "madrid"]);
    expect(() => regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid", TRANSIT_MCP_REGION: "madrid" })).toThrow(/disagrees/);
  });

  it("disabled operators per region: a bare id applies where it exists, region:id to that region, an unknown id stops startup", () => {
    const m = disabledOperatorsByRegion([catalonia, madrid], "fgc, madrid:emt-madrid");
    expect(m.get("catalonia")).toEqual(["fgc"]);
    expect(m.get("madrid")).toEqual(["emt-madrid"]);
    expect(() => disabledOperatorsByRegion([catalonia, madrid], "fcg")).toThrow(/no served region has operator 'fcg'/);
    expect(() => disabledOperatorsByRegion([catalonia, madrid], "madrid:fgc")).toThrow(/madrid:fgc/);
  });
});
