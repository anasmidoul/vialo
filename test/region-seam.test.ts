/**
 * Executable proof of the region seam: a brand-new region is CONFIGURATION ONLY.
 *
 * "demo-region" (defined below, nowhere in src/) uses a synthetic feed that differs from Catalonia
 * on every axis the seam must absorb: un-prefixed ids (staticIdPrefixes [""]), two agencies in one
 * feed told apart only by OperatorConfig.agencyIds, the Europe/Lisbon timezone, GBP fares, no
 * rider_categories.txt, and a GTFS-RT trip-updates feed (served here by a stub fetch). It is ingested
 * and served through the unchanged generic code: store, fare engine, CSA planner + fare comparison,
 * real-time service, stop board, disruption check and the MCP server.
 *
 * The second describe block is the leak guard: it scans src/ (minus src/regions/**) for
 * Catalonia-specific literals; see REGION_LITERALS for exactly what it checks.
 */
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import type { RegionConfig } from "../src/config/types.js";
import { serviceTimeToEpoch } from "../src/core/time.js";
import { FareEngine } from "../src/fares/index.js";
import { planAndCompare } from "../src/journey/compare.js";
import { AppContext } from "../src/mcp/context.js";
import { createServer } from "../src/mcp/server.js";
import { RealtimeService } from "../src/realtime/service.js";
import { catalonia } from "../src/regions/catalonia.js";
import { registerRegion, validateRegion } from "../src/regions/index.js";
import { resolveStop } from "../src/stops/index.js";
import { ingestRegion } from "../src/store/ingest.js";
import { BUS_NO_RT, demoRegion, RT_URL } from "./helpers/demo-region.js";
import { openCurrentStore, type SqliteStore } from "../src/store/sqlite-store.js";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const FEED_DIR = join(ROOT, "test/fixtures/region-demo/feed");
const DATE = "20270315"; // Monday
/** Delay injected on metro trip M1-0815 (15 min): it then reaches PAR at 08:38, missing bus B2-0835. */
const DELAY_S = 900;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;

// 08:05 local on the service date, as epoch ms
const NOW_MS = serviceTimeToEpoch(DATE, 8 * 3600 + 5 * 60, demoRegion.timezone) * 1000;

/** SYNTHETIC GTFS-RT FeedMessage built with the official bindings: M1-0815 runs DELAY_S late, M1-0830 10 min. */
function tripUpdates(): Uint8Array {
  const T = GtfsRealtimeBindings.transit_realtime;
  return T.FeedMessage.encode(
    T.FeedMessage.fromObject({
      header: { gtfsRealtimeVersion: "2.0", timestamp: Math.floor(NOW_MS / 1000) - 10 },
      entity: [
        {
          id: "e1",
          tripUpdate: {
            trip: { tripId: "M1-0815", startDate: DATE },
            stopTimeUpdate: [{ stopSequence: 1, stopId: "CEN1", departure: { delay: DELAY_S } }],
          },
        },
        {
          id: "e2",
          tripUpdate: {
            trip: { tripId: "M1-0830", startDate: DATE },
            stopTimeUpdate: [{ stopSequence: 1, stopId: "CEN1", departure: { delay: 600 } }],
          },
        },
      ],
    }),
  ).finish();
}

describe("region seam: a new region is configuration only", () => {
  let dataDir: string;
  let store: SqliteStore;
  let client: Client;
  const fetched: string[] = [];

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), "transit-mcp-demo-"));
    process.env.TRANSIT_MCP_DEMO_GTFS_PATH = FEED_DIR;
    try {
      await ingestRegion({ region: demoRegion, dataDir, offline: true });
    } finally {
      delete process.env.TRANSIT_MCP_DEMO_GTFS_PATH;
    }
    store = openCurrentStore(demoRegion.id, dataDir);
    const stubFetch = (async (url: string | URL | Request) => {
      const u = String(url instanceof Request ? url.url : url);
      fetched.push(u);
      return u === RT_URL ? new Response(tripUpdates(), { status: 200 }) : new Response("not found", { status: 404 });
    }) as typeof fetch;
    const ctx = new AppContext({ region: demoRegion, dataDir, now: () => NOW_MS, realtime: { env: {}, fetch: stubFetch } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    client = new Client({ name: "seam-test", version: "0" });
    await client.connect(b);
  });

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
    return { isError: !!r.isError, s: r.structuredContent as Structured, text };
  };
  /** Money must be shown in the feed's currency, never as euros. */
  const expectGbpOnly = (out: { s: Structured; text: string }) => {
    const all = out.text + JSON.stringify(out.s);
    expect(all).toContain("GBP");
    expect(all).not.toMatch(/€|\bEUR\b/);
  };

  it("ingests and answers StaticStore queries (no rider_categories.txt, GBP, two agencies)", () => {
    expect(store.regionId).toBe("demo-region");
    expect(store.getStop("PAR")).toMatchObject({ name: "Park Gate", stopCode: "103", feedId: "demo" });
    const near = store.nearbyStops(38.72, -9.15, 800, 10).map((s) => s.stopId);
    expect(near[0]).toBe("PAR");
    expect(near).toEqual(expect.arrayContaining(["RIV", "MON"]));
    expect(store.isServiceActive("WD", DATE)).toBe(true);
    expect(store.isServiceActive("WD", "20270316")).toBe(false); // calendar_dates removal
    // No stopNameVocabulary: the index and the search use no folding and no generic tokens.
    expect(store.meta.stopNameVocabulary).toBeNull();
    expect(store.searchStopsByName("Park Gate", 5).map((s) => s.stopId)).toEqual(["PAR"]);
    // Under Catalonia's vocabulary "plaza" would fold to the optional generic token "placa" and this
    // would still find Park Gate; here "plaza" is an ordinary, required token.
    expect(store.searchStopsByName("Plaza Park Gate", 5)).toEqual([]);
    expect(store.searchStopsByName("C Park Gate", 5)).toEqual([]);
    expect(store.getRoute("M1")?.agencyId).toBe("DT");
    expect(store.getRoute("B2")?.agencyId).toBe("BB");
    const t = store.fareTables();
    expect(t.riderCategories).toEqual([]);
    expect(new Set(t.fareProducts.map((p) => p.currency))).toEqual(new Set(["GBP"]));
  });

  it("prices a journey with the generic fare engine (exact pence, GBP)", () => {
    const engine = new FareEngine(store.fareTables(), demoRegion.fares!);
    const within = engine.fareBetweenStops("CEN1", "PAR", "M1");
    expect(within.status).toBe("complete");
    const priced = within.titles.find((t) => t.status === "priced");
    expect(priced?.cost?.cents).toBe(165);
    expect(priced?.cost?.currency).toBe("GBP");
    const across = engine.fareBetweenStops("CEN1", "BCH");
    expect(across.titles.find((t) => t.status === "priced")?.cost?.cents).toBe(210);
  });

  it("plans with the CSA planner and prices the plan, including the transfer rule", async () => {
    const plan = await planAndCompare(
      { from: { kind: "stop", stopId: "CEN1" }, to: { kind: "stop", stopId: "BCH" }, date: DATE, departSeconds: 8 * 3600 },
      { store, region: demoRegion, fareEngine: new FareEngine(store.fareTables(), demoRegion.fares!), riderCategoryIds: null },
    );
    expect(plan.recommended).not.toBeNull();
    const best = plan.alternatives[plan.recommended!]!;
    const rides = best.itinerary.legs.filter((l) => l.mode === "transit");
    expect(rides.map((l) => l.routeId)).toEqual(["M1", "B2"]);
    // Agency-based operator identity: both operators own every id; agency_id decides.
    expect(rides.map((l) => l.operatorId)).toEqual(["demo-metro", "demo-bus"]);
    expect(best.fare.status).toBe("complete");
    // M1 (Z1→Z1, 1.65) + transfer ONE→TWO charging UPGRADE 0.45 = 2.10 GBP
    expect(best.fare.reference?.cents).toBe(210);
  });

  it("fare tools format money in the feed currency (GBP), never as €", async () => {
    const quote = await call("fare_quote", { from_stop_id: "CEN1", to_stop_id: "PAR" });
    expect(quote.isError).toBe(false);
    expect(JSON.stringify(quote.s)).toMatch(/"cents":165\b/);
    expectGbpOnly(quote);
    const rec = await call("recommend_fare_title", { trips_per_month: 40, from_stop_id: "CEN1", to_stop_id: "PAR" });
    expect(rec.isError).toBe(false);
    expectGbpOnly(rec);
  });

  it("plan_journey: timetable plan without real-time, GBP fare, legs attributed by agency", async () => {
    const resolved = await call("resolve_stop", { query: "Park Gate" });
    expect(resolved.isError).toBe(false);
    expect(JSON.stringify(resolved.s)).toContain('"PAR"');

    const plan = await call("plan_journey", { from_stop_id: "CEN1", to_stop_id: "BCH", date: "2027-03-15", time: "08:10", apply_realtime: false });
    expect(plan.isError).toBe(false);
    const alt = plan.s.plan.alternatives[plan.s.plan.recommended];
    expect(alt.fare.reference.cents).toBe(210);
    expectGbpOnly(plan);
    const rides = (alt.itinerary.legs as Structured[]).filter((l) => l.mode === "transit");
    expect(rides.map((l) => [l.tripId, l.operatorId])).toEqual([["M1-0815", "demo-metro"], ["B2-0835", "demo-bus"]]);
    for (const l of rides) expect(l.realtime).toMatchObject({ status: "scheduled-only", reason: "realtime-not-applied" });
  });

  it("plan_journey: live leg status from the stub GTFS-RT feed; the bus leg stays scheduled-only", async () => {
    const metro = await call("plan_journey", { from_stop_id: "CEN1", to_stop_id: "PAR", date: "2027-03-15", time: "08:10" });
    expect(metro.isError).toBe(false);
    const leg = (metro.s.plan.alternatives[metro.s.plan.recommended].itinerary.legs as Structured[]).find((l) => l.mode === "transit")!;
    expect(leg.tripId).toBe("M1-0815");
    expect(leg.realtime).toMatchObject({ status: "live", feedId: "demo-metro-tu" });
    expect(leg.realtimeDepartureSeconds).toBe(8 * 3600 + 15 * 60 + DELAY_S);
    expect(fetched).toContain(RT_URL);

    const bus = await call("plan_journey", { from_stop_id: "PAR", to_stop_id: "BCH", date: "2027-03-15", time: "08:10" });
    const busLeg = (bus.s.plan.alternatives[bus.s.plan.recommended].itinerary.legs as Structured[]).find((l) => l.mode === "transit")!;
    expect(busLeg).toMatchObject({ routeId: "B2", operatorId: "demo-bus" });
    expect(busLeg.realtime).toMatchObject({ status: "scheduled-only", reason: "operator-has-no-trip-feed" });
  });

  it("check_journey_disruptions: the stub delay breaks the metro→bus transfer of the timetable's journey", async () => {
    const timetable = await call("plan_journey", { from_stop_id: "CEN1", to_stop_id: "BCH", date: "2027-03-15", time: "08:10", apply_realtime: false });
    const chk = await call("check_journey_disruptions", { itinerary: timetable.s.plan.alternatives[timetable.s.plan.recommended].itinerary });
    expect(chk.isError).toBe(false);
    expect(chk.s.report.status).toBe("disrupted");
    expect(chk.text).toContain("Demo Metro GTFS-RT (synthetic)");
  });

  it("stop_board: live status on the metro departure (agency-attributed operator)", async () => {
    const board = await call("stop_board", { stop_id: "CEN1", window_minutes: 60 });
    expect(board.isError).toBe(false);
    const m815 = (board.s.departures as Structured[]).find((d) => d.tripId === "M1-0815");
    expect(m815).toMatchObject({ operatorId: "demo-metro", status: "live", delaySeconds: DELAY_S, liveLocal: "08:30", delaySource: "feed" });
    const op = (board.s.perOperator as Structured[]).find((o) => o.operatorId === "demo-metro");
    // Two trips are in the stub feed, two are not: honestly "partial-live", with the feed itself live.
    expect(op).toMatchObject({ reason: "partial-live", counts: { live: 2, "scheduled-only": 2 } });
    expect(op?.feeds.find((f: Structured) => f.feedId === "demo-metro-tu")).toMatchObject({ coverage: "live" });
  });

  // Agency-based operator identity in src/stops: with two "" prefixes, routes are told apart by agency.
  it("stop_board: bus departures at PAR belong to Beach Buses and are scheduled-only", async () => {
    const board = await call("stop_board", { stop_id: "PAR", window_minutes: 60 });
    const bus = (board.s.departures as Structured[]).filter((d) => d.routeId === "B2");
    expect(bus.length).toBeGreaterThan(0);
    for (const d of bus) expect(d).toMatchObject({ operatorId: "demo-bus", status: "scheduled-only" });
    const op = (board.s.perOperator as Structured[]).find((o) => o.operatorId === "demo-bus");
    expect(op?.coverage).toBe("scheduled-only");
    expect(JSON.stringify(board.s)).toContain(BUS_NO_RT);
  });

  it("resolve_stop: operator_id filters by the operators running lines at the stop (agency-based, not prefix)", async () => {
    // RIV is served only by M1 (Demo Metro); with prefix-only attribution the "" prefix matched both operators.
    expect((await call("resolve_stop", { query: "RIV", operator_id: "demo-bus" })).s.status).toBe("not-found");
    expect((await call("resolve_stop", { query: "RIV", operator_id: "demo-metro" })).s).toMatchObject({ status: "resolved" });
    const par = await call("resolve_stop", { query: "PAR", operator_id: "demo-bus" });
    expect(par.s.status).toBe("resolved");
    // Operators with NO prefixes at all (agencyIds only) are still found.
    const noPrefix: RegionConfig = { ...demoRegion, operators: demoRegion.operators.map((o) => ({ ...o, staticIdPrefixes: [] })) };
    const realtime = new RealtimeService(noPrefix, store, { env: {}, offline: true });
    expect(resolveStop({ store, realtime, region: noPrefix }, { query: "PAR", operatorId: "demo-bus" }).status).toBe("resolved");
    expect(resolveStop({ store, realtime, region: noPrefix }, { query: "BCH", operatorId: "demo-metro" }).status).toBe("not-found");
  });

  it("region validation: shared prefixes need disjoint agencyIds; Catalonia and the demo pass", () => {
    expect(() => validateRegion(demoRegion)).not.toThrow();
    expect(() => validateRegion(catalonia)).not.toThrow();
    const noAgencies: RegionConfig = { ...demoRegion, operators: demoRegion.operators.map((o) => ({ ...o, agencyIds: undefined })) };
    expect(() => validateRegion(noAgencies)).toThrow(/'demo-metro' and 'demo-bus' share id prefix\(es\) "" but 'demo-metro' has no agencyIds/);
    expect(() => registerRegion({ ...noAgencies, id: "ambiguous-demo" })).toThrow(/Invalid region 'ambiguous-demo'/);
    const sameAgency: RegionConfig = { ...demoRegion, operators: demoRegion.operators.map((o) => ({ ...o, agencyIds: ["DT"] })) };
    expect(() => validateRegion(sameAgency)).toThrow(/agency 'DT' is listed in agencyIds of both 'demo-metro' and 'demo-bus'/);
    const orphan: RegionConfig = { ...demoRegion, operators: [{ ...demoRegion.operators[0]!, staticIdPrefixes: [], agencyIds: [] }] };
    expect(() => validateRegion(orphan)).toThrow(/no staticIdPrefixes and no agencyIds/);
  });

  it("coverage_report: names both operators and states there is no measured baseline in this region", async () => {
    const cov = await call("coverage_report");
    expect(cov.isError).toBe(false);
    const all = cov.text + JSON.stringify(cov.s);
    expect(all).toContain("demo-region");
    expect(all).toContain("Demo Metro");
    expect(all).toContain("Beach Buses");
    expect(all).toMatch(/[Nn]o measured coverage baseline[^"]*in this region/);
  });
});

/**
 * Region-specific literals that must not appear in generic code. Each rule is matched per line
 * against CODE AND STRING LITERALS of every .ts file under src/ (comments are stripped, so
 * documentation examples such as "e.g. FGC" do not count) and against the full text of every other
 * file under src/ (e.g. .json). Exempt: src/regions/** (region configuration and data) and
 * src/realtime/adapters/** (operator-specific adapters, which the spec allows: "a region is
 * configuration plus optional adapters"). There is no per-file allowlist.
 */
const LEAK_RULES: Array<{ name: string; re: RegExp }> = [
  { name: "Catalonia place/operator/system name", re: /catalonia|catalunya|barcelona|rodalies|renfe|STI_Barcelona|Europe\/Madrid|menors_30|atm\.cat|tmb\.cat|fgc\.cat|t-mobilitat/i },
  { name: "Catalonia id prefix", re: /\b(TMB|FGC|ROD|ATM)_/i },
  { name: "Catalonia operator id", re: /\b(fgc|tmb|amb)\b/i },
  { name: "ATM fare-title name (T-Casual, T-Jove, T-Usual, T-Dia, ...)", re: /\bT-[A-Z][a-z]+/ },
  { name: "hard-coded language (\"ca\"/\"es\")", re: /["'`](ca|es)["'`]/ },
  { name: "hard-coded currency (€ / EUR)", re: /€|\bEUR\b/ },
  { name: "numeric zone cap", re: /zones?\b.*\.max\(\s*\d+\s*\)|\bmax_?zones?\b\s*[:=]\s*\d/i },
];
const EXEMPT_DIRS = ["src/regions/", "src/realtime/adapters/"];

/** Strip comments so documentation examples do not count; string literals and code do. */
function codeOnly(src: string): string[] {
  const noBlock = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
  return noBlock.split("\n").map((l) => l.replace(/(^|[^:"'`])\/\/.*$/, "$1"));
}

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

function leakHits(rel: string, text: string): string[] {
  const lines = rel.endsWith(".ts") ? codeOnly(text) : text.split("\n");
  const hits: string[] = [];
  lines.forEach((line, i) => {
    for (const r of LEAK_RULES) if (r.re.test(line)) hits.push(`${rel}:${i + 1} [${r.name}]: ${line.trim().slice(0, 160)}`);
  });
  return hits;
}

describe("region leak guard", () => {
  it("the rules catch what they claim and spare ordinary words", () => {
    for (const bad of ['const p = "TMB_1.518";', 'x === "fgc"', 'name: "T-Jove"', 'n = "T-Usual"', '"T-Dia"', 'lang = "ca"', "['es']", 'cur = "EUR"', "`€${x}`", "zones: z.number().max(6)", "maxZones = 6", "renfe"]) {
      expect(leakHits("src/x.ts", bad), bad).not.toEqual([]);
    }
    for (const ok of ['const s = "ambiguous";', "// e.g. FGC and TMB", "/* T-Casual */ const a = 1;", 'r.status === "case"', "limit: z.number().max(50)", 'const t = "T-in-s"']) {
      expect(leakHits("src/x.ts", ok), ok).toEqual([]);
    }
    expect(leakHits("src/x.json", '{ "operatorId": "fgc" }')).not.toEqual([]);
  });

  it("generic code (every file under src/ except src/regions/** and src/realtime/adapters/**) has no region-specific literals", () => {
    const hits: string[] = [];
    for (const file of walk(join(ROOT, "src"))) {
      const rel = relative(ROOT, file).split("\\").join("/");
      if (EXEMPT_DIRS.some((d) => rel.startsWith(d))) continue;
      hits.push(...leakHits(rel, readFileSync(file, "utf8")));
    }
    expect(hits, `Region-specific literals in generic code:\n${hits.join("\n")}`).toEqual([]);
  });
});
