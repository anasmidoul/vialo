/**
 * Edge cases of the region router (src/mcp/router.ts) beyond test/mcp/router.test.ts: argument scanning, the
 * selection rules one by one and in combination, async-scope isolation under concurrency, a region without a
 * store, the router-only schema and instructions, and /health with several regions. Catalonia Renfe slice +
 * Madrid fixture store (synthetic CRTM/EMT rows), offline.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { RegionConfig } from "../../src/config/types.js";
import { AppContext, type ToolContext } from "../../src/mcp/context.js";
import { pointsIn, RegionRouter, stopIdsIn } from "../../src/mcp/router.js";
import { createServer, SERVER_INSTRUCTIONS } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { health } from "../../src/remote/health.js";
import { buildMadridFixtureStore } from "../helpers/madrid-fixture.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;
const CAT_STOP = "ROD_71801"; // Barcelona-Sants (Renfe slice)
const MAD_STOP = "REN_10000"; // Madrid-Príncipe Pío (Renfe Madrid slice)
const CAT_POINT = { lat: 41.3799, lon: 2.141 };
const MAD_POINT = { lat: 40.4215, lon: -3.719 };

const emptyDir = () => mkdtempSync(join(tmpdir(), "transit-mcp-router-edge-"));
const ctxOf = (region: RegionConfig, dir: string, now = () => NOW_MS) => new AppContext({ region, dataDir: dir, now, realtime: { fetch: fakeFetch().fetch, env: {} } });

async function connect(ctx: ToolContext): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, s: r.structuredContent as Structured, text: (r.content as Array<{ text: string }>)[0]!.text };
};
/** A tool answer without the real-time cache flag, which depends on how many calls that region's service has had. */
const steady = <T>(r: T): T => JSON.parse(JSON.stringify(r).replace(/(fromCache\\*"):(true|false)/g, "$1:0").replaceAll(", cached]", "]")) as T;
const errorCode = (sel: ReturnType<RegionRouter["select"]>) => (sel && "error" in sel ? (sel.error.structuredContent as Structured).error.code : null);
const regionOf = (sel: ReturnType<RegionRouter["select"]>) => (sel && "ctx" in sel ? sel.ctx.region.id : null);

describe("stopIdsIn and pointsIn", () => {
  it("stop ids: snake and camel keys, any depth, inside arrays; never non-strings or look-alike keys", () => {
    expect(stopIdsIn({ stop_id: "A", from_stop_id: "B", to_stop_id: "C", stopId: "D", StopID: "E" })).toEqual(["A", "B", "C", "D", "E"]);
    expect(stopIdsIn([{ stop_id: "A" }, [{ deep: { deeper: [{ toStopId: "B" }] } }]])).toEqual(["A", "B"]);
    expect(stopIdsIn({ stop_id: 42, from_stop_id: null, to_stop_id: true, stopId: undefined })).toEqual([]);
    // Not stop ids: a trip or route id, a name query, a "towards" that may hold a name, a key that merely contains "stop".
    expect(stopIdsIn({ trip_id: "T", route_id: "R", from_query: "Sants", towards: "ROD_71802", stop_ids_note: "x", stops: "y" })).toEqual([]);
    expect(stopIdsIn("ROD_71801")).toEqual([]);
    expect(stopIdsIn(null)).toEqual([]);
  });

  it("an array under a stop id key is not read (no tool takes one today)", () => {
    // Pins current behaviour: a future tool taking stop_id: string[] would route by its default region.
    expect(stopIdsIn({ stop_id: ["A", "B"] })).toEqual([]);
  });

  it("points: {lat, lon} objects and <side>_lat/<side>_lon pairs; half pairs and non-numbers are skipped", () => {
    expect(pointsIn({ from_lat: 1, from_lon: 2, to_lat: 3, to_lon: 4 })).toEqual([
      { lat: 1, lon: 2 },
      { lat: 3, lon: 4 },
    ]);
    expect(pointsIn({ from: { lat: 1, lon: 2 }, legs: [{ to: { lat: 3, lon: 4 } }] })).toEqual([
      { lat: 1, lon: 2 },
      { lat: 3, lon: 4 },
    ]);
    expect(pointsIn({ lat: 1 })).toEqual([]);
    expect(pointsIn({ from_lat: 1, to_lon: 2 })).toEqual([]);
    expect(pointsIn({ lat: "41.3", lon: "2.1" })).toEqual([]);
    expect(pointsIn({ from_lat: 1, from_lon: "2" })).toEqual([]);
  });

  it("non-finite coordinates are collected but fall in no region's bbox", () => {
    const pts = pointsIn({ lat: Number.NaN, lon: 2, from_lat: 41.4, from_lon: Number.POSITIVE_INFINITY });
    expect(pts).toHaveLength(2);
    const router = new RegionRouter([ctxOf(catalonia, emptyDir()), ctxOf(madrid, emptyDir())]);
    expect(router.select({ lat: Number.NaN, lon: 2.1 })).toBeNull();
    expect(router.select({ from_lat: 41.4, from_lon: Number.POSITIVE_INFINITY })).toBeNull();
  });
});

describe("RegionRouter.select", () => {
  let router: RegionRouter;
  let cat: AppContext;
  let mad: AppContext;
  beforeAll(async () => {
    const [c, m] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    cat = ctxOf(sliceRegion, c.dir);
    mad = ctxOf(madrid, m.dir);
    router = new RegionRouter([cat, mad]);
  });

  it("each rule on its own", () => {
    expect(regionOf(router.select({ stop_id: MAD_STOP }))).toBe("madrid");
    expect(regionOf(router.select({ stop_id: CAT_STOP }))).toBe("catalonia");
    expect(regionOf(router.select(MAD_POINT))).toBe("madrid");
    expect(regionOf(router.select({ from_lat: CAT_POINT.lat, from_lon: CAT_POINT.lon }))).toBe("catalonia");
    expect(regionOf(router.select({ operator_id: "emt-madrid" }))).toBe("madrid");
    expect(regionOf(router.select({ region: "madrid" }))).toBe("madrid");
    expect(router.select({ query: "Sants" })).toBeNull();
    expect(router.select(undefined)).toBeNull();
  });

  it("a stop id and a point in the same region select it; in different regions they are refused", () => {
    expect(regionOf(router.select({ from_stop_id: MAD_STOP, to_lat: MAD_POINT.lat, to_lon: MAD_POINT.lon }))).toBe("madrid");
    expect(regionOf(router.select({ from_stop_id: CAT_STOP, to_lat: CAT_POINT.lat, to_lon: CAT_POINT.lon }))).toBe("catalonia");
    expect(errorCode(router.select({ from_stop_id: CAT_STOP, to_lat: MAD_POINT.lat, to_lon: MAD_POINT.lon }))).toBe("several-regions");
    expect(errorCode(router.select({ from_lat: CAT_POINT.lat, from_lon: CAT_POINT.lon, to_lat: MAD_POINT.lat, to_lon: MAD_POINT.lon }))).toBe("several-regions");
    // An itinerary (check_journey_disruptions) whose legs touch both regions.
    expect(errorCode(router.select({ itinerary: { legs: [{ fromStopId: CAT_STOP, toStopId: MAD_STOP }] } }))).toBe("several-regions");
  });

  it("an unknown stop id names no region: the default answers (as a one-region server would)", () => {
    expect(router.select({ stop_id: "NOPE_1" })).toBeNull();
    // An unknown id next to a known one does not block the known one.
    expect(regionOf(router.select({ from_stop_id: "NOPE_1", to_stop_id: MAD_STOP }))).toBe("madrid");
  });

  it("an explicit region contradicted by a stop id or point of another served region is an error, not a silent miss", () => {
    expect(errorCode(router.select({ region: "catalonia", stop_id: MAD_STOP }))).toBe("region-mismatch");
    expect(errorCode(router.select({ region: "catalonia", ...MAD_POINT }))).toBe("region-mismatch");
    expect(regionOf(router.select({ region: "madrid", stop_id: MAD_STOP }))).toBe("madrid");
    // An unknown region (refused by the zod enum before the router in practice) selects nothing by itself.
    expect(regionOf(router.select({ region: "valencia", stop_id: MAD_STOP }))).toBe("madrid");
    // A non-string region is ignored, not an error (the zod enum refuses it before the router in practice).
    expect(regionOf(router.select({ region: 1, stop_id: MAD_STOP }))).toBe("madrid");
  });

  it("an operator id selects only when exactly one region has it", () => {
    const twin: RegionConfig = { ...catalonia, id: "twin", name: "Twin" };
    const three = new RegionRouter([ctxOf(madrid, emptyDir()), ctxOf(catalonia, emptyDir()), ctxOf(twin, emptyDir())]);
    expect(three.select({ operator_id: "fgc" })).toBeNull(); // in catalonia and twin: names none, so the default (madrid) answers
    expect(regionOf(three.select({ operator_id: "emt-madrid" }))).toBe("madrid");
    expect(three.select({ operator_id: "nope" })).toBeNull();
    // Today's real configs share no operator id, so the rule never drops a real id.
    const shared = catalonia.operators.filter((o) => madrid.operators.some((m) => m.id === o.id));
    expect(shared).toEqual([]);
  });

  it("refuses a router over fewer than two regions or the same region twice", () => {
    expect(() => new RegionRouter([cat])).toThrow(/at least two/);
    expect(() => new RegionRouter([cat, ctxOf(sliceRegion, emptyDir())])).toThrow(/listed twice/);
  });
});

describe("router through the MCP protocol", () => {
  let catOnly: Client;
  let madOnly: Client;
  let both: Client;
  let router: RegionRouter;
  let catDir: string;
  let madDir: string;
  beforeAll(async () => {
    const [c, m] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    catDir = c.dir;
    madDir = m.dir;
    catOnly = await connect(ctxOf(sliceRegion, catDir));
    madOnly = await connect(ctxOf(madrid, madDir));
    router = new RegionRouter([ctxOf(sliceRegion, catDir), ctxOf(madrid, madDir)]);
    both = await connect(router);
  });

  it("overlapping calls to different regions each answer from their own region (Promise.all)", async () => {
    const calls: Array<[Client, string, Record<string, unknown>]> = [
      [madOnly, "stop_board", { stop_id: MAD_STOP, window_minutes: 60 }],
      [catOnly, "stop_board", { stop_id: "ROD_71802", window_minutes: 60 }],
      [madOnly, "lines_at_stop", { stop_id: "par_8_99101" }],
      [catOnly, "lines_at_stop", { stop_id: CAT_STOP }],
      [madOnly, "nearby", { ...MAD_POINT, location_consent: true }],
      [catOnly, "nearby", { ...CAT_POINT, location_consent: true }],
      [catOnly, "plan_journey", { from_stop_id: CAT_STOP, to_stop_id: "ROD_71708", date: "2026-12-11", time: "21:30" }],
      [madOnly, "coverage_report", {}],
    ];
    const expected: Array<Awaited<ReturnType<typeof call>>> = [];
    for (const [c, name, args] of calls) expected.push(await call(c, name, args));
    // Three rounds of everything at once, interleaved, with the Madrid coverage call going through `region`.
    const concurrent = await Promise.all(
      [0, 1, 2].flatMap(() => calls.map(([c, name, args]) => call(both, name, name === "coverage_report" && c === madOnly ? { region: "madrid" } : args))),
    );
    concurrent.forEach((r, i) => expect(steady(r)).toEqual(steady(expected[i % calls.length])));
  });

  it("a resolve_stop fan-out overlapping other regions' calls does not leak its scope", async () => {
    const [fan, mad, cat] = await Promise.all([
      call(both, "resolve_stop", { query: "Santa" }),
      call(both, "stop_board", { stop_id: MAD_STOP, window_minutes: 60 }),
      call(both, "stop_board", { stop_id: "ROD_71802", window_minutes: 60 }),
    ]);
    expect(fan.s.status).toBe("ambiguous");
    expect(steady(mad)).toEqual(steady(await call(madOnly, "stop_board", { stop_id: MAD_STOP, window_minutes: 60 })));
    expect(steady(cat)).toEqual(steady(await call(catOnly, "stop_board", { stop_id: "ROD_71802", window_minutes: 60 })));
  });

  it("dispatch keeps ctx.region, ctx.get() and runLeased on the call's region across awaits, and the default outside", async () => {
    const probe = (wait: number) => async (): Promise<CallToolResult> => {
      const seen: string[] = [];
      for (let i = 0; i < 3; i++) {
        seen.push(`${router.region.id}/${router.get().region.id}`);
        await delay(wait);
        seen.push(await router.runLeased(async () => router.get().region.id));
      }
      return { content: [], structuredContent: { seen } };
    };
    const [a, b, c] = await Promise.all([
      router.dispatch("stop_board", { stop_id: MAD_STOP }, probe(7)),
      router.dispatch("stop_board", { stop_id: CAT_STOP }, probe(3)),
      router.dispatch("coverage_report", { region: "madrid" }, probe(1)),
    ]);
    const seen = (r: CallToolResult) => [...new Set((r.structuredContent as { seen: string[] }).seen)];
    expect(seen(a)).toEqual(["madrid/madrid", "madrid"]);
    expect(seen(b)).toEqual(["catalonia/catalonia", "catalonia"]);
    expect(seen(c)).toEqual(["madrid/madrid", "madrid"]);
    expect(router.region.id).toBe("catalonia");
  });

  it("only router mode adds `region` (to every tool but transport_card, which answers for all of Spain) and the Regions instructions line", async () => {
    const tools = (await both.listTools()).tools;
    expect(tools).toHaveLength(11);
    expect(tools.find((t) => t.name === "transport_card")!.inputSchema.properties).not.toHaveProperty("region");
    for (const t of tools.filter((t) => t.name !== "transport_card")) {
      expect((t.inputSchema.properties as Record<string, { enum?: string[] }>).region?.enum).toEqual(["catalonia", "madrid"]);
      expect(t.inputSchema.required ?? []).not.toContain("region");
    }
    for (const t of (await madOnly.listTools()).tools) expect(t.inputSchema.properties ?? {}).not.toHaveProperty("region");
    expect(madOnly.getInstructions()).toBe(SERVER_INSTRUCTIONS);
    // What is covered comes first: a client may cut long instructions.
    expect(both.getInstructions()).toMatch(/^Transport cards \(transport_card\) cover all of Spain; stops, departures, journeys and fares cover only Catalonia and Comunidad de Madrid\. For those the rest of Spain is not covered yet/);
    expect(both.getInstructions()).toContain(SERVER_INSTRUCTIONS);
    expect(both.getInstructions()!.match(/- Regions:/g)).toHaveLength(1);
  });

  // FAILING (it.fails): the description is built once, at registration, from ctx.region, which in router mode is the
  // default region. Agents are told the operator ids are Catalonia's only, although emt-madrid etc. route to Madrid.
  it("router mode: resolve_stop's operator_id description lists every region's operators", async () => {
    const resolve = (await both.listTools()).tools.find((t) => t.name === "resolve_stop")!;
    const desc = (resolve.inputSchema.properties as Record<string, { description?: string }>).operator_id!.description!;
    expect(desc).toMatch(/'fgc'/);
    expect(desc).toMatch(/'emt-madrid'/);
  });

  // FAILING (it.fails): a journey given by names names no region, so it always goes to the default region. A
  // Madrid-only name pair gets Catalonia's "not found" instead of the Madrid answer, though resolve_stop fans out.
  it("router mode: plan_journey by Madrid-only names answers as on a Madrid-only server", async () => {
    const args = { from_query: "Aravaca", to_query: "Madrid-Príncipe Pío", date: "2026-12-11", time: "21:00" };
    const mad = await call(madOnly, "plan_journey", args);
    expect(mad.isError).toBe(false); // a C10 journey on Madrid alone
    // Today: "The origin is ambiguous or unknown: No stop with id or code 'Aravaca'…" from Catalonia.
    expect(steady(await call(both, "plan_journey", args))).toEqual(steady(mad));
  });

  it("a stop id given with a contradicting region gets region-mismatch, naming the stop's region", async () => {
    const r = await call(both, "stop_board", { stop_id: MAD_STOP, region: "catalonia" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/Stop REN_10000 is in Comunidad de Madrid .*\(region 'madrid'\), not in Catalonia/);
  });

  it("a region without a store: calls routed there say so honestly; the default region and name searches still work", async () => {
    const noMadrid = await connect(new RegionRouter([ctxOf(sliceRegion, catDir), ctxOf(madrid, emptyDir())]));
    const bad = await call(noMadrid, "stop_board", { stop_id: MAD_STOP, region: "madrid" });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/No static timetable data has been ingested for region 'madrid'/);
    // A Madrid point has nothing to read either.
    const near = await call(noMadrid, "nearby", { ...MAD_POINT, location_consent: true });
    expect(near.isError).toBe(true);
    expect(near.text).toMatch(/region 'madrid'/);
    // Madrid's stop ids are unknown without its store: the default region answers, as for any unknown id.
    expect(steady(await call(noMadrid, "stop_board", { stop_id: MAD_STOP }))).toEqual(steady(await call(catOnly, "stop_board", { stop_id: MAD_STOP })));
    // Catalonia calls and a bare name search answer as on Catalonia alone.
    expect(steady(await call(noMadrid, "stop_board", { stop_id: "ROD_71802", window_minutes: 60 }))).toEqual(
      steady(await call(catOnly, "stop_board", { stop_id: "ROD_71802", window_minutes: 60 })),
    );
    // A name search gives Catalonia's candidates and says that Madrid could not be searched (never a silent omission).
    for (const query of ["Santa", "Nowhere Xyz"]) {
      const r = await call(noMadrid, "resolve_stop", { query });
      expect(r.s.candidates).toEqual((await call(catOnly, "resolve_stop", { query })).s.candidates);
      expect(r.text).toMatch(/Comunidad de Madrid .* could not be searched: No static timetable data/);
    }
    // Madrid's coverage comes from its config, not its store.
    expect((await call(noMadrid, "coverage_report", { region: "madrid" })).text).toMatch(/Coverage for Comunidad de Madrid/);
  });

  it("the default region without a store: its calls fail honestly, a name found in another region still resolves there", async () => {
    const noCat = await connect(new RegionRouter([ctxOf(sliceRegion, emptyDir()), ctxOf(madrid, madDir)]));
    const r = await call(noCat, "stop_board", { stop_id: CAT_STOP });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/No static timetable data has been ingested for region/);
    const aravaca = await call(noCat, "resolve_stop", { query: "Aravaca" });
    expect(aravaca.s.candidates).toEqual((await call(madOnly, "resolve_stop", { query: "Aravaca" })).s.candidates);
    expect(aravaca.text).toMatch(/could not be searched/);
    expect(steady(await call(noCat, "stop_board", { stop_id: MAD_STOP, window_minutes: 60 }))).toEqual(
      steady(await call(madOnly, "stop_board", { stop_id: MAD_STOP, window_minutes: 60 })),
    );
  });
});

describe("/health with several regions", () => {
  const inputs = (ctx: ToolContext) => ({ ctx, realtimeMode: "offline" as const, refresh: null, sessions: { active: 0, max: 10 }, storeMaxAgeHours: 1e9 });
  let catDir: string;
  let madDir: string;
  beforeAll(async () => {
    const [c, m] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    catDir = c.dir;
    madDir = m.dir;
  });

  it("the default region without a store makes the whole server unavailable", () => {
    const h = health(inputs(new RegionRouter([ctxOf(madrid, emptyDir()), ctxOf(sliceRegion, catDir)])));
    expect(h).toMatchObject({ status: "unavailable", region: "madrid", store: { available: false } });
    expect(h.regions!.map((r) => [r.region, r.status])).toEqual([
      ["madrid", "unavailable"],
      ["catalonia", expect.stringMatching(/^(ok|degraded)$/)],
    ]);
    expect(h.problems).toContain("madrid: no static store has been ingested yet");
  });

  it("another region without a store degrades it, and every problem is prefixed with its region", () => {
    const h = health(inputs(new RegionRouter([ctxOf(sliceRegion, catDir), ctxOf(madrid, emptyDir())])));
    expect(h.status).not.toBe("ok");
    expect(h.status).not.toBe("unavailable");
    expect(h.region).toBe("catalonia");
    expect(h.problems).toContain("madrid: no static store has been ingested yet");
    for (const p of h.problems) expect(p).toMatch(/^(catalonia|madrid): /);
    // Timetable warnings: per region, and prefixed at the top level like the problems.
    expect(h.regions!.map((r) => Array.isArray(r.warnings))).toEqual([true, true]);
    expect(h.warnings).toEqual(h.regions!.flatMap((r) => r.warnings.map((w) => `${r.region}: ${w}`)));
  });

  it("an old store in a non-default region degrades the server, named with its region", () => {
    const later = () => Date.now() + 10 * 86_400_000;
    const h = health({ ...inputs(new RegionRouter([ctxOf(sliceRegion, catDir, later), ctxOf(madrid, madDir, later)])), storeMaxAgeHours: 72 });
    expect(h.status).toBe("degraded");
    expect(h.problems.some((p) => /^madrid: static store is [\d.]+ h old/.test(p))).toBe(true);
    expect(h.problems.some((p) => /^catalonia: static store is [\d.]+ h old/.test(p))).toBe(true);
  });

  it("one region: no regions[] and no prefixes (unchanged shape)", () => {
    const h = health({ ...inputs(ctxOf(madrid, emptyDir())) });
    expect(h).toMatchObject({ status: "unavailable", region: "madrid", problems: ["no static store has been ingested yet"] });
    expect(h).not.toHaveProperty("regions");
  });
});
