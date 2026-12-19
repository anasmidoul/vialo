/**
 * Provenance property over every real-time MCP answer (Renfe fixture slice + recorded Renfe feeds), plus
 * the experimental label and the real 90 % resolution floor at the tool boundary.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { RegionConfig } from "../../src/config/types.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;

async function connect(dataDir: string, region: RegionConfig): Promise<Client> {
  const ctx = new AppContext({ region, dataDir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text?: string }>).find((x) => x.type === "text")?.text ?? "";
  return { isError: !!r.isError, s: r.structuredContent as Structured, text };
};

interface Prov {
  operatorId: string;
  feedId: string | null;
  coverage: string;
  fetchedAt: string | null;
  feedTimestamp: string | null;
  ageSeconds: number | null;
}
/** Normalise each tool's provenance block to one list of entries (coverage joined per feed for the stops tools). */
function provenanceOf(tool: string, s: Structured): Prov[] {
  if (tool === "plan_journey") return s.realtimeOperators;
  if (tool === "check_journey_disruptions") return s.report.provenance;
  return (s.realtimeProvenance as Structured[]).map((p) => {
    const feed = (s.perOperator as Structured[]).find((o) => o.operatorId === p.operatorId)?.feeds?.find((f: Structured) => f.feedId === p.feedId);
    return { ...p, coverage: feed?.coverage } as Prov;
  });
}
const KEYS = ["operatorId", "feedId", "coverage", "fetchedAt", "feedTimestamp", "ageSeconds"] as const;

const CASES: Array<[string, Record<string, unknown>]> = [
  ["plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" }],
  ["check_journey_disruptions", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" }],
  ["stop_board", { stop_id: "ROD_71802", window_minutes: 60 }],
  ["nearby", { lat: 41.387, lon: 2.17, location_consent: true }],
  ["service_alerts", { stop_id: "ROD_71802" }],
];

let dir: string;
let client: Client;
beforeAll(async () => {
  dir = (await buildRenfeFixtureStore()).dir;
  client = await connect(dir, sliceRegion);
}, 120_000);

describe("provenance on every real-time answer (property over 5 tools)", () => {
  it.each(CASES)("%s %j: operator, feed, fetchedAt, feedTimestamp, ageSeconds and coverage", async (tool, args) => {
    const { isError, s } = await call(client, tool, args);
    expect(isError).toBe(false);
    const prov = provenanceOf(tool, s);
    expect(prov.length).toBeGreaterThan(0);
    for (const p of prov) {
      for (const k of KEYS) expect(p, `${tool} ${p.operatorId} lacks ${k}`).toHaveProperty(k);
      expect(typeof p.operatorId).toBe("string");
      expect(["live", "scheduled-only", "no-data"]).toContain(p.coverage);
      if (p.fetchedAt !== null) {
        // Anything that was fetched names its feed, its own timestamp and its age.
        expect(typeof p.feedId).toBe("string");
        expect(p.feedTimestamp).toMatch(/^\d{4}-\d\d-\d\dT/);
        expect(typeof p.ageSeconds).toBe("number");
      }
    }
    // The recorded feeds are fresh: each answer rests on at least one live, fully attributed input.
    expect(prov.some((p) => p.fetchedAt !== null && p.ageSeconds !== null && p.ageSeconds < 300)).toBe(true);
  });
});

describe("plan_journey / check_journey_disruptions labelling", () => {
  it("plan_journey: full provenance in structured output and in the summary", async () => {
    const { s, text } = await call(client, "plan_journey", CASES[0]![1]);
    expect(s.realtimeOperators.find((o: Structured) => o.operatorId === "renfe-rodalies")).toMatchObject({
      coverage: "live",
      feedId: "renfe-trip-updates",
      source: "Renfe GTFS-RT TripUpdates (gtfsrt.renfe.com)",
      fetchedAt: "2026-12-11T20:45:33.000Z",
      feedTimestamp: "2026-12-11T20:45:03.000Z",
      ageSeconds: 30,
      fromCache: expect.any(Boolean),
    });
    expect(text).toMatch(
      /Live data used: .*renfe-rodalies live — Renfe GTFS-RT TripUpdates \(gtfsrt\.renfe\.com\) \[feed renfe-trip-updates, feed time 2026-12-11T20:45:03\.000Z, fetched 2026-12-11T20:45:33\.000Z, 30 s old/,
    );
  });
});

describe("real catalonia config (90 % resolution floor) on the slice", () => {
  it("plan_journey and check_journey_disruptions fall back to scheduled-only / cannot-assess with low-resolution-rate", async () => {
    const strict = await connect(dir, catalonia);
    const plan = await call(strict, "plan_journey", CASES[0]![1]);
    expect(plan.s.realtimeOperators.find((o: Structured) => o.operatorId === "renfe-rodalies")).toMatchObject({ coverage: "scheduled-only", reason: "low-resolution-rate" });
    expect(plan.text).toContain("renfe-rodalies scheduled-only (live feed matches too few timetable trips to trust)");
    const legs = plan.s.plan.alternatives[plan.s.plan.recommended].itinerary.legs as Structured[];
    expect(legs.filter((l) => l.mode === "transit").every((l) => l.realtime.status === "scheduled-only")).toBe(true);
    // The canceled trip is NOT avoided: without trusted live data the plan is timetable-only.
    expect(legs.map((l) => l.tripId)).toContain("ROD_5144V25464R2");

    const chk = await call(strict, "check_journey_disruptions", CASES[1]![1]);
    expect(chk.s.report.status).toBe("cannot-assess");
    expect(chk.s.report.assessment.legs.map((l: Structured) => l.reason)).toEqual(["low-resolution-rate"]);
    // The text words the reason; the code stays in structuredContent.
    const detail = chk.s.report.assessment.legs[0].detail as string;
    expect(detail).toContain("(live feed matches too few timetable trips to trust)");
    // No code in either answer's text (the JSON after it keeps them).
    for (const t of [chk.text, plan.text]) expect(t.split("\n{")[0]).not.toContain("low-resolution-rate");
  });
});
