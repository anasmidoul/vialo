/**
 * End-to-end through the MCP protocol (in-memory transport) on the real Renfe fixture slice with the
 * recorded real-time feeds. Covers the honesty paths at the tool boundary.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;

async function connect(dataDir: string): Promise<Client> {
  const ctx = new AppContext({ region: sliceRegion, dataDir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, s: r.structuredContent as Structured };
};

describe("MCP server (fixture store + recorded feeds)", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect((await buildRenfeFixtureStore()).dir);
  });

  it("reports package.json's version as the server version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string };
    expect(client.getServerVersion()?.version).toBe(pkg.version);
  });

  it("lists the V1 tools", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toEqual(
      ["check_journey_disruptions", "coverage_report", "fare_quote", "lines_at_stop", "nearby", "plan_journey", "recommend_fare_title", "resolve_stop", "service_alerts", "stop_board", "transport_card"].sort(),
    );
  });

  it("stop board: live rows carry provenance; nothing without a live time is called live", async () => {
    const { s } = await call(client, "stop_board", { stop_id: "ROD_71802", window_minutes: 60 });
    expect(s.realtimeProvenance.some((p: Structured) => p.feedTimestamp === "2026-12-11T20:45:03.000Z")).toBe(true);
    for (const r of s.departures as Structured[]) {
      expect(r.liveTime !== null).toBe(r.status === "live" || r.status === "live-propagated");
      if (r.status === "scheduled-only") expect(r.delaySeconds).toBeNull();
    }
  });

  it("location: refused without consent, for nearby and plan_journey", async () => {
    expect((await call(client, "nearby", { lat: 41.387, lon: 2.17, location_consent: false })).s.status).toBe("location-permission-required");
    const p = await call(client, "plan_journey", { from_lat: 41.387, from_lon: 2.17, to_stop_id: "ROD_71802" });
    expect(p.isError).toBe(true);
    expect(p.s.error.code).toBe("location-permission-required");
  });

  it("journey + disruption: canceled R2 is avoided live and detected on the scheduled plan", async () => {
    const live = await call(client, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" });
    const usedTrips = (live.s.plan.alternatives[live.s.plan.recommended].itinerary.legs as Structured[]).map((l) => l.tripId);
    expect(usedTrips).not.toContain("ROD_5144V25464R2");
    const sched = await call(client, "plan_journey", {
      from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46", apply_realtime: false,
    });
    const itinerary = JSON.parse(JSON.stringify(sched.s.plan.alternatives[sched.s.plan.recommended].itinerary));
    expect(itinerary.legs.map((l: Structured) => l.tripId)).toContain("ROD_5144V25464R2");
    const chk = await call(client, "check_journey_disruptions", { itinerary });
    expect(chk.s.report.status).toBe("disrupted");
    expect(chk.s.report.alternative).not.toBeNull();
    expect(chk.s.summary).toMatch(/cancel/i);
  });

  it("degrades honestly with no static data and no credentials", async () => {
    const empty = await connect(mkdtempSync(join(tmpdir(), "transit-mcp-empty-")));
    const r = await call(empty, "stop_board", { stop_id: "TMB_1.111" });
    expect(r.isError).toBe(true);
    expect(r.s.error.code).toBe("no-static-data");
    const cov = await call(empty, "coverage_report");
    expect(cov.isError).toBe(false);
    expect(cov.s.summary).toMatch(/NOT INGESTED/);
    // Operator names are not repeated ("- X: X: ..."), unconfigured operators and fare scope are stated.
    expect(cov.s.summary).not.toMatch(/^- ([^:\n]+): \1:/m);
    expect(cov.s.summary).toMatch(/intercity buses\): static timetables only/);
    expect(cov.s.summary).toMatch(/Fares out of scope: .*Tourist passes/);
  });
});
