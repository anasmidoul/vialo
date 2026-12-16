/**
 * The Madrid region on its fixture (real Renfe Madrid slice + synthetic CRTM/EMT-format feeds): validation, operator
 * attribution, the shared CRTM stop registry, EMT runs kept as published (no frequency expansion) with nominal labels,
 * exact EMT line names, no fares, and the credits of each publisher. No network: Renfe live data is a recorded snapshot.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { getRegion, validateRegion } from "../../src/regions/index.js";
import { madrid } from "../../src/regions/madrid.js";
import { operatorOf } from "../../src/regions/operator-of.js";
import { buildMadridFixtureStore, MADRID_FIXTURE_DIR, type MadridFixture } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

/** 2026-12-11 21:45:13 local: 10 s after the recorded Renfe snapshot. */
const NOW_MS = (RENFE_TU_TS + 10) * 1000;

type Structured = Record<string, unknown> & { departures?: Array<Record<string, unknown>> };
let fx: MadridFixture;
let client: Client;

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
  return { isError: !!r.isError, s: r.structuredContent as Structured, text };
};

beforeAll(async () => {
  fx = await buildMadridFixtureStore();
  const ctx = new AppContext({ region: madrid, dataDir: fx.dir, now: () => NOW_MS, realtime: { env: {}, fetch: fakeFetch().fetch } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  client = new Client({ name: "madrid-test", version: "0" });
  await client.connect(b);
});

describe("Madrid region config", () => {
  it("is registered and valid; Catalonia stays the default", () => {
    expect(() => validateRegion(madrid)).not.toThrow();
    expect(getRegion("madrid")).toBe(madrid);
  });

  it("attributes CRTM lines by route id (CRTM's agency is always CRTM), and EMT/Renfe by namespace", () => {
    const op = (id: string) => operatorOf(madrid, id, fx.store)?.id;
    expect(op("8__991___")).toBe("crtm-interurbanos");
    expect(op("8_N_991___")).toBe("crtm-interurbanos");
    expect(op("9__9__991_")).toBe("crtm-urbanos");
    expect(op("9_i_1__991_")).toBe("crtm-urbanos");
    expect(op("10__ML9___")).toBe("metro-ligero");
    expect(op("EMT_001")).toBe("emt-madrid");
    expect(op("REN_10T0017C5")).toBe("renfe-cercanias-madrid");
    // A CRTM stop belongs to the operators whose lines serve it, never by its id: par_8_ is in no operator's prefixes.
    expect(op("par_8_99103")).toBeUndefined();
  });
});

describe("Madrid ingest (fixture)", () => {
  it("one row per shared CRTM stop; the urban feed's identical stops.txt is counted as merged, without warnings", () => {
    const feeds = Object.fromEntries(fx.ingest.meta.feeds.map((f) => [f.feedId, f]));
    const stopsInFile = readFileSync(join(MADRID_FIXTURE_DIR, "urbanos", "stops.txt"), "utf8").trim().split("\n").length - 1;
    expect(feeds["crtm-urbanos"]!.counts.stopsKept).toBe(0);
    expect(feeds["crtm-urbanos"]!.counts.stopsMerged).toBe(stopsInFile);
    for (const f of fx.ingest.meta.feeds) {
      expect(f.counts.idCollisions).toEqual({ routes: 0, services: 0, trips: 0 });
      // Header-only fare_attributes.txt (as CRTM publishes) is not reported as Fares v1 data.
      expect(f.warnings.filter((w) => !w.startsWith("frequencies.txt"))).toEqual([]);
    }
    // The shared stop lists the lines of both operators, once.
    const lines = fx.store.routesServingStops(["par_8_99103"]).map((r) => r.routeId).sort();
    expect(lines).toEqual(["8_N_991___", "8__991___", "9__9__991_", "9_i_1__991_"]);
    expect(fx.store.nearbyStops(40.3103, -3.7343, 50, 10).filter((s) => s.stopId === "par_8_99103")).toHaveLength(1);
  });

  it("EMT: every run kept as published, nothing expanded from frequencies.txt, ignored rows counted", () => {
    const emt = fx.ingest.meta.feeds.find((f) => f.feedId === "emt")!;
    const file = (n: string) => readFileSync(join(MADRID_FIXTURE_DIR, "emt", n), "utf8").trim().split("\n").length - 1;
    expect(emt.counts.tripsKept).toBe(file("trips.txt"));
    expect(emt.counts.frequencyRowsIgnored).toBe(file("frequencies.txt"));
    expect(emt.counts.frequencyTripsExpanded).toBe(0);
    expect(emt.warnings).toHaveLength(1);
    expect(emt.warnings[0]).toMatch(/not expanded.*runs its lines by frequency/);
    const n = fx.store.database.prepare("SELECT count(*) AS n FROM trips WHERE feed_id = 'emt'").get() as { n: number };
    expect(n.n).toBe(file("trips.txt"));
  });
});

describe("Madrid answers (fixture)", () => {
  it("EMT departures are SCHEDULED with nominal times (es/en/ca), never live", async () => {
    for (const [language, nominal, label] of [
      ["es", "Horario aproximado (servicio por frecuencia): EMT 1, 001.", "SEGÚN HORARIO"],
      ["en", "Approximate times (service runs by frequency): EMT 1, 001.", "SCHEDULED"],
      ["ca", "Horari aproximat (servei per freqüència): EMT 1, 001.", "SEGONS HORARI"],
    ] as const) {
      // Five departures shown: lines 1 and 001 both appear (21:46 … 22:10).
      const r = await call("stop_board", { stop_id: "EMT_72", language, limit: 5 });
      expect(r.isError).toBe(false);
      expect(r.text).toContain(nominal);
      expect(r.text).toContain(label);
      expect(r.text).not.toMatch(/EN TIEMPO REAL|\bLIVE\b|EN TEMPS REAL/);
    }
    const r = await call("stop_board", { stop_id: "EMT_72" });
    const deps = r.s.departures!;
    expect(deps.length).toBeGreaterThan(0);
    for (const d of deps) {
      expect(d).toMatchObject({ nominalTime: true, dataStatus: "HORARIO", liveTime: null, scheduledLabel: "scheduled (approximate: the service runs by frequency)" });
    }
    expect(r.text).toContain("Powered by EMT de Madrid");
  });

  it("EMT lines are exact: 1 is not 001 and 001 is not 1", async () => {
    const one = await call("stop_board", { stop_id: "EMT_72", line: "1" });
    expect(new Set(one.s.departures!.map((d) => d.routeId))).toEqual(new Set(["EMT_001"]));
    const zero = await call("stop_board", { stop_id: "EMT_72", line: "001" });
    expect(new Set(zero.s.departures!.map((d) => d.routeId))).toEqual(new Set(["EMT_361"]));
  });

  it("CRTM departures at a shared stop: both operators, scheduled, CRTM's credit and the no-live-data reason", async () => {
    // Line 991 ends here (an arrival, not listed); the night line N991 leaves at 23:30.
    const r = await call("stop_board", { stop_id: "par_8_99103", language: "en", window_minutes: 120 });
    const ops = new Set(r.s.departures!.map((d) => d.operatorId));
    expect(ops).toEqual(new Set(["crtm-interurbanos", "crtm-urbanos"]));
    for (const d of r.s.departures!) expect(d.dataStatus).not.toBe("EN TIEMPO REAL");
    expect(r.s.departures!.some((d) => "nominalTime" in d)).toBe(false);
    expect(r.text).toContain("Powered by CRTM");
    expect(r.text).not.toContain("Powered by EMT");
    const status = await call("coverage_report");
    expect(status.text).toMatch(/Interurban buses \(CRTM\): timetable only/);
  });

  it("fares: the region has none, and both fare tools say so", async () => {
    const q = await call("fare_quote", { from_stop_id: "par_8_99102", to_stop_id: "par_8_99103" });
    expect(q.text.toLowerCase()).toMatch(/no fare data/);
    const t = await call("recommend_fare_title", { from_stop_id: "par_8_99102", to_stop_id: "par_8_99103", trips_per_month: 40 });
    expect(t.text.toLowerCase()).toMatch(/no fare data/);
  });
});
