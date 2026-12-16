/**
 * Madrid audit fixes (2026-12-16), on the SYNTHETIC Madrid fixture (test/fixtures/region-madrid: invented rows in the
 * CRTM / EMT formats; no CRTM or EMT row is copied):
 * - resolve_stop operator_id metro-madrid finds Metro interchanges (est_90_…), which no operator prefix covers;
 * - stop_board at a bus interchange that is also a Metro station says Metro has no timetable, next to the bus departures;
 * - nearby names Metro stations within the radius (no departures, and why) instead of leaving them out;
 * - CRTM repeats a run under another trip_id: dropIdenticalTrips stores it once, counted and warned;
 * - a station record with entrances but no lines (CRTM Metro Ligero est_10_… whose platform par_10_… is not linked)
 *   points to the stops with lines a short walk away;
 * - fare tools: no fare data, nothing guessed.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { appendFileSync, cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";
import { buildMadridFixtureStore, MADRID_FEED_OVERRIDES, MADRID_FIXTURE_DIR } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

const NOW_MS = (RENFE_TU_TS + 10) * 1000; // 2026-12-11 21:45 local

type Call = (name: string, args: Record<string, unknown>) => Promise<{ s: Record<string, unknown>; text: string; isError: boolean }>;

async function serve(dataDir: string): Promise<Call> {
  const ctx = new AppContext({ region: madrid, dataDir, now: () => NOW_MS, realtime: { env: {}, fetch: fakeFetch().fetch } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "madrid-audit-test", version: "0" });
  await client.connect(b);
  return async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { s: r.structuredContent as Record<string, unknown>, text: (r.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n"), isError: r.isError === true };
  };
}

describe("Metro de Madrid limitation and operator filter (Madrid fixture)", () => {
  let call: Call;
  beforeAll(async () => {
    call = await serve((await buildMadridFixtureStore()).dir);
  });

  it("operator_id metro-madrid finds Metro interchange stations (est_90_…), Metro-only or shared with buses", async () => {
    const sol = (await call("resolve_stop", { query: "Sol", operator_id: "metro-madrid" })).s as { status: string; candidates: Array<{ stopId: string }> };
    expect(sol.candidates.map((c) => c.stopId)).toContain("est_90_9958");
    const bus = (await call("resolve_stop", { query: "Prueba Sur", operator_id: "metro-madrid" })).s as { candidates: Array<{ stopId: string }> };
    expect(bus.candidates.map((c) => c.stopId)).toContain("est_90_991");
    // Still found by the bus operator.
    const crtm = (await call("resolve_stop", { query: "Prueba Sur", operator_id: "crtm-interurbanos" })).s as { candidates: Array<{ stopId: string }> };
    expect(crtm.candidates.map((c) => c.stopId)).toContain("est_90_991");
  });

  it("stop_board at a bus interchange that is a Metro station: bus departures, plus why Metro has none (es / en / ca)", async () => {
    const en = await call("stop_board", { stop_id: "est_90_991", language: "en" });
    expect((en.s.departures as unknown[]).length).toBeGreaterThan(0);
    expect(en.text).toContain("Metro de Madrid: no valid timetable and no open live data, so its departures cannot be listed");
    expect(en.text).toMatch(/- 991 → GETAFE/);
    expect(en.s.walkTo).toBeUndefined();
    expect((await call("stop_board", { stop_id: "est_90_991", language: "es" })).text).toContain("Metro de Madrid: sin horario válido");
    expect((await call("stop_board", { stop_id: "est_90_991", language: "ca" })).text).toContain("Metro de Madrid: sense horari vàlid");
  });

  it("stop_board at a Metro-only station keeps the walk-to hint and no 'no departure' line", async () => {
    const en = await call("stop_board", { stop_id: "est_90_9958", language: "en" });
    expect(en.text).toContain("so its departures cannot be listed");
    expect(en.text).not.toContain("No departure");
    expect((en.s.walkTo as Array<{ stopId: string }>).map((w) => w.stopId)).toContain("REN_18101");
  });

  it("nearby names a Metro station within the radius and says why it has no departures", async () => {
    const r = await call("nearby", { lat: 40.4168, lon: -3.7033, location_consent: true, radius_m: 300 });
    const nt = r.s.noTimetable as Array<{ stopId: string; operatorIds: string[] }>;
    expect(nt.find((n) => n.stopId === "est_90_9958")?.operatorIds).toEqual(["metro-madrid"]);
    expect(r.text).toMatch(/Metro de Madrid: no valid timetable and no open live data, so no departures are listed for SOL \[est_90_9958\] \d+ m/);
    // A bus interchange that is a Metro station is listed among the stops AND named for Metro.
    const bus = await call("nearby", { lat: 40.3315, lon: -3.883, location_consent: true, radius_m: 200 });
    expect((bus.s.stops as Array<{ stopId: string }>).map((s) => s.stopId)).toContain("est_90_991");
    expect((bus.s.noTimetable as Array<{ stopId: string }>).map((n) => n.stopId)).toContain("est_90_991");
  });

  it("fare tools: no fare data, nothing guessed (error code no-fare-data)", async () => {
    for (const [tool, args] of [["fare_quote", { from_stop_id: "REN_18000", to_stop_id: "REN_17000" }], ["recommend_fare_title", { trips_per_month: 40 }]] as const) {
      const r = await call(tool, args);
      expect(r.isError).toBe(true);
      expect(r.s.error).toMatchObject({ code: "no-fare-data" });
      expect(r.text).toContain("Region 'madrid' has no fare data: no price can be quoted or compared, and none is guessed.");
    }
  });
});

describe("CRTM data quirks (fixture copy with a repeated trip and an unlinked Metro Ligero station)", () => {
  let call: Call;
  let ingest: IngestResult;
  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "transit-mcp-madrid-audit-"));
    const copy = (name: string) => {
      const to = join(root, name);
      cpSync(join(MADRID_FIXTURE_DIR, name), to, { recursive: true });
      return to;
    };
    const inter = copy("interurbanos");
    // The 22:00 run again under another trip_id, identical in every other field (as CRTM publishes some runs).
    appendFileSync(join(inter, "trips.txt"), "8__991___,991_8__991___,991_8__991____220000_B,GETAFE,0,,\n");
    const rows = readFileSync(join(inter, "stop_times.txt"), "utf8").split("\n").filter((l) => l.startsWith("991_8__991____220000,"));
    expect(rows).toHaveLength(3);
    appendFileSync(join(inter, "stop_times.txt"), rows.map((l) => l.replace("991_8__991____220000,", "991_8__991____220000_B,")).join("\n") + "\n");
    // A near copy (one time differs, at the middle stop) is a different run and must be kept.
    appendFileSync(join(inter, "trips.txt"), "8__991___,991_8__991___,991_8__991____220000_C,GETAFE,0,,\n");
    const near = rows.map((l) => l.replace("991_8__991____220000,", "991_8__991____220000_C,"));
    near[1] = near[1]!.replace(/,(\d\d):(\d\d):00,(\d\d):(\d\d):00,/, (_m, h, m) => `,${h}:${String(Number(m) + 1).padStart(2, "0")}:00,${h}:${String(Number(m) + 1).padStart(2, "0")}:00,`);
    expect(near[1]).toMatch(/,22:11:00,22:11:00,par_8_99101,/);
    appendFileSync(join(inter, "stop_times.txt"), near.join("\n") + "\n");
    const ml = copy("metro-ligero");
    // A station record for Prueba Final with an entrance; its platform par_10_992 keeps no parent_station.
    appendFileSync(join(ml, "stops.txt"), "est_10_992,,Prueba Final,,40.45010,-3.65010,,,1,,,1\nacc_10_992_1,,Prueba Final - Escalera,,40.45015,-3.65015,,,2,est_10_992,,2\n");
    const dataDir = join(root, "data");
    ingest = await ingestRegion({
      region: madrid,
      dataDir,
      offline: true,
      feedOverrides: { ...MADRID_FEED_OVERRIDES, "crtm-interurbanos": inter, "crtm-metro-ligero": ml },
    });
    call = await serve(dataDir);
  });

  it("a repeated run is stored once, counted and warned; other feeds drop nothing", () => {
    const f = ingest.meta.feeds.find((x) => x.feedId === "crtm-interurbanos")!;
    expect(f.counts.identicalTripsDropped).toBe(1); // the exact copy; the near copy (one time differs) is kept
    // tripsKept counts stored trips: the fixture's own, plus the near copy (the exact copy is not stored).
    const fixtureTrips = readFileSync(join(MADRID_FIXTURE_DIR, "interurbanos", "trips.txt"), "utf8").trim().split("\n").length - 1;
    expect(f.counts.tripsKept).toBe(fixtureTrips + 1);
    expect(f.counts.tripsWithoutStopTimes).toBe(0);
    expect(f.warnings.some((w) => w.startsWith("trips: 1 trip(s) not stored because an earlier trip of this feed has the same route"))).toBe(true);
    for (const o of ingest.meta.feeds.filter((x) => x.feedId !== "crtm-interurbanos")) expect(o.counts.identicalTripsDropped, o.feedId).toBe(0);
  });

  it("the board lists that run once", async () => {
    const r = await call("stop_board", { stop_id: "par_8_99101", window_minutes: 60, limit: 10 });
    const at2210 = (r.s.departures as Array<{ routeShortName: string; scheduledLocal: string }>).filter((d) => d.routeShortName === "991" && d.scheduledLocal === "22:10");
    expect(at2210).toHaveLength(1);
    // The near copy (22:11 here) is its own run and is listed.
    expect((r.s.departures as Array<{ routeShortName: string; scheduledLocal: string }>).filter((d) => d.routeShortName === "991" && d.scheduledLocal === "22:11")).toHaveLength(1);
  });

  it("a station record with entrances but no line points to the stops with lines a short walk away", async () => {
    const r = await call("stop_board", { stop_id: "est_10_992", language: "en" });
    expect(r.s.departures).toEqual([]);
    expect((r.s.walkTo as Array<{ stopId: string; lines: string[] }>).find((w) => w.stopId === "par_10_992")?.lines).toEqual(["ML9"]);
    expect(r.text).toMatch(/Departures from stops a short walk away: Prueba Final \[par_10_992\] \(ML9; \d+ min\)/);
    expect(r.text).not.toContain("no valid timetable"); // not an access-only operator: no Metro sentence
  });

  it("Catalonia sets no dropIdenticalTrips: its stores are unchanged", () => {
    expect(catalonia.staticFeeds.some((f) => f.dropIdenticalTrips)).toBe(false);
  });
});
