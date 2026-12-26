/**
 * What an assistant receives: the text block (summary + compact JSON, no repeat), tool annotations,
 * server instructions, summaries that name only the operators of the answer, brief alert entries with
 * the full text kept in structured fields, rider text without server-setup instructions, and the
 * stop_board fields the production monitor reads (scripts/amb-live-check.ts).
 * Renfe fixture store + recorded Renfe feeds.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { briefView } from "../../src/mcp/brief.js";
import { textOf } from "../../src/mcp/respond.js";
import { tmbPreflight } from "../../src/realtime/adapters/tmb-common.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;
const PLAN = { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" };
const SETUP = /TMB_APP_ID|TMB_APP_KEY|developer\.tmb\.cat|server's environment|in the server environment/;

let client: Client;
beforeAll(async () => {
  const ctx = new AppContext({ region: sliceRegion, dataDir: (await buildRenfeFixtureStore()).dir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  client = new Client({ name: "test", version: "0" });
  await client.connect(b);
}, 120_000);

const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const blocks = r.content as Array<{ type: string; text?: string }>;
  return { isError: !!r.isError, s: r.structuredContent as Structured, text: blocks[0]?.text ?? "", blocks };
};

describe("text block", () => {
  it.each([
    ["plan_journey", PLAN],
    ["stop_board", { stop_id: "ROD_71802", detail: "full" }],
    ["coverage_report", {}],
    ["stop_board", { stop_id: "NOPE", detail: "full" }],
    ["resolve_stop", { query: "Passeig de Gràcia", detail: "full" }],
    ["plan_journey", { ...PLAN, date: "2026-02-30" }],
  ] as const)("%s %j: one block = the summary, then compact JSON of every other field (attribution included)", async (tool, args) => {
    const { s, text, blocks } = await call(tool, args);
    expect(blocks).toHaveLength(1);
    const { summary, ...rest } = s;
    expect(text).toBe(`${summary}\n\n${JSON.stringify(rest)}`);
    expect(text).toBe(textOf(s));
    // The JSON carries every structured field but the summary (a failure's error.message is its own field), credits included.
    const json = JSON.parse(text.slice((summary as string).length + 2)) as Structured;
    expect(json).toEqual(rest);
    expect(json).not.toHaveProperty("summary");
    expect(json.attribution).toEqual(s.attribution);
    expect(text).not.toMatch(/\n {2}"/); // not pretty-printed
  });
});

describe("tool annotations and server instructions", () => {
  it("every tool is read-only; only tools that may fetch live feeds are open-world; titles kept", async () => {
    const tools = (await client.listTools()).tools;
    expect(tools).toHaveLength(11);
    const openWorld = Object.fromEntries(tools.map((t) => [t.name, t.annotations?.openWorldHint]));
    expect(openWorld).toEqual({
      fare_quote: false,
      recommend_fare_title: false,
      resolve_stop: false,
      lines_at_stop: false,
      coverage_report: false,
      transport_card: false,
      stop_board: true,
      nearby: true,
      service_alerts: true,
      plan_journey: true,
      check_journey_disruptions: true,
    });
    for (const t of tools) {
      expect(t.annotations?.readOnlyHint, t.name).toBe(true);
      expect(t.title, t.name).toBeTruthy();
    }
  });

  it("instructions: answer first and brief, a label on every time, never guess a stop, surface warnings, keep credits, safety rules", () => {
    const i = client.getInstructions() ?? "";
    expect(i).toMatch(/^Vialo answers/);
    expect(i).toMatch(/the answer first, no general explanation of operators or sources, no ids, no JSON, no repeated metadata/);
    expect(i).toMatch(/one short opening line .* one line per departure .* line → destination · minutes · label .* clock time in place of the minutes.* at most one short sentence, only when useful/);
    expect(i).toMatch(/in the user's language/);
    // Asked again later: a new stop_board call, never an old answer; nothing claims answers refresh themselves.
    expect(i).toMatch(/When the user asks again, asks for an update, or time has passed since the last answer, call stop_board again/);
    expect(i).toMatch(/never reuse or recompute an earlier answer\. An earlier answer does not update by itself\./);
    expect(i).not.toMatch(/updates? automatically|live-updating|auto-refresh/i);
    expect(i).toMatch(/EN TIEMPO REAL \(.*ESTIMACIÓN EN VIVO \(.*SEGÚN HORARIO \(.*SIN DATOS EN TIEMPO REAL \(/);
    expect(i).toMatch(/Never call a SEGÚN HORARIO or SIN DATOS time live, on time or confirmed/);
    expect(i).toMatch(/English, Spanish and Catalan get the whole summary in that language; translate it yourself for any other language/);
    expect(i).toMatch(/A long alert is quoted shortened and marked so .* full text from structuredContent alerts/);
    expect(i).toMatch(/never pick, guess or substitute one/);
    expect(i).toMatch(/24 is not N24/);
    expect(i).toMatch(/Pass on the warnings the summary gives/);
    expect(i).toMatch(/Do not recite coverage metadata unless asked/);
    expect(i).toMatch(/terms require their credit lines.*'Sources:' line.*the publishers of the data that answer shows.*'attribution'/);
    expect(i).toMatch(/Never assume a rider category/);
    expect(i).toMatch(/only when the user has shared it; never ask the server to track/);
    expect(i).toMatch(/does not sell tickets, does not monitor journeys/);
    expect(i).not.toMatch(/Always mention the source and freshness|wherever the answer's data is shown/);
  });
});

describe("summaries name only the operators in the answer", () => {
  it("plan_journey: 'Live data used' lists the plan's operators; realtimeOperators keeps every operator", async () => {
    const { s, text } = await call("plan_journey", PLAN);
    const onPlan = new Set((s.plan.alternatives as Structured[]).flatMap((a) => (a.itinerary.legs as Structured[]).filter((l) => l.mode === "transit").map((l) => l.operatorId)));
    expect([...onPlan]).toEqual(["renfe-rodalies"]);
    const line = text.split("\n").find((l) => l.startsWith("Live data used:"))!;
    expect(line).toMatch(/renfe-rodalies live — Renfe GTFS-RT TripUpdates .*s old/);
    for (const op of ["fgc", "amb", "tmb", "tram", "sagales"]) expect(line).not.toContain(op);
    // Operator-wide coverage stays structured.
    expect((s.realtimeOperators as Structured[]).map((o) => o.operatorId)).toEqual(expect.arrayContaining(["renfe-rodalies", "tmb", "sagales"]));
  });

  it("coverage_report: one short line per operator; measurement detail stays in operators[].summary; setup only here", async () => {
    const { s } = await call("coverage_report");
    const summary = s.summary as string;
    for (const o of s.operators as Structured[]) {
      expect(summary).toContain(`- ${o.headline}`);
      expect(o.summary.length).toBeGreaterThan(o.headline.length);
    }
    expect(summary).toMatch(/- Transports Metropolitans de Barcelona \(TMB: metro \+ bus\): live sources exist but need credentials this server does not have; answers are scheduled-only\. Server setup: set TMB_APP_ID and TMB_APP_KEY in the server environment\./);
    expect(summary).not.toMatch(/ATM_OPEN_DATA_TOKEN/); // TRAM's source is unverified: a key would not make it live
    expect(summary).toMatch(/not known to be on time/);
    expect(summary).toMatch(/Fares out of scope:/);
    expect(summary).not.toMatch(/snapshot\(s\)|route_type/); // measurement detail
  });
});

describe("no server-setup instructions in rider-facing text", () => {
  it("TMB without a key: the note says what it means for the rider", () => {
    const feed = catalonia.realtimeFeeds.find((f) => f.id === "tmb-metro-arrivals")!;
    const pre = tmbPreflight(feed, { env: {} } as Parameters<typeof tmbPreflight>[1], "metro arrivals");
    expect(pre).toMatchObject({ ok: false, reason: "missing-credentials" });
    expect(!pre.ok && pre.detail).toBe("TMB metro arrivals: live data is not enabled on this server (no TMB developer key configured), so TMB times are scheduled.");
  });

  it.each([
    ["stop_board", { stop_id: "ROD_71802" }],
    ["stop_board", { stop_id: "NOPE" }],
    ["resolve_stop", { query: "Passeig de Gràcia" }],
  ] as const)("%s %j by default: the summary, then one 'Sources:' line, no JSON (brief.ts); structuredContent keeps every field", async (tool, args) => {
    const { s, text } = await call(tool, args);
    expect(text).toBe(textOf(s, briefView(tool, args)));
    const credits = (s.attribution as Array<{ text: string }>).map((c) => c.text);
    expect(text).toBe(credits.length ? `${s.summary}\n\nSources: ${credits.join(" ")}` : s.summary);
    expect(text.slice((s.summary as string).length)).not.toMatch(/[{}[\]]/);
    expect(s).toHaveProperty("departures" in s ? "departures" : "candidates"); // structuredContent unchanged
    if (tool === "stop_board" && s.status === "ok") expect(text.length).toBeLessThan(textOf(s).length / 3);
  });

  it("stop_board's description says its times are as of the call and to call it again for updated arrivals", async () => {
    const t = (await client.listTools()).tools.find((x) => x.name === "stop_board")!;
    expect(t.description).toMatch(/as of this call: call it again when the rider asks again or wants updated arrivals \(never reuse an earlier result\)/);
  });
  it.each([["plan_journey", PLAN], ["stop_board", { stop_id: "ROD_71802" }], ["nearby", { lat: 41.387, lon: 2.17, location_consent: true }], ["service_alerts", { stop_id: "ROD_71802" }]] as const)(
    "%s: no env var names or registration URL anywhere in the answer",
    async (tool, args) => {
      const { text } = await call(tool, args);
      expect(text).not.toMatch(SETUP);
    },
  );
});

describe("stop_board alerts and monitored fields", () => {
  it("summary: one brief entry per alert (up to 2, each at most 140 characters) pointing to the full text; alerts[] keeps every description", async () => {
    const { s } = await call("stop_board", { stop_id: "ROD_71802" });
    const alerts = s.alerts as Structured[];
    expect(alerts.length).toBeGreaterThan(0);
    // Header-less alerts are quoted by description; a long one is cut and marked, never silently.
    for (const a of alerts.slice(0, 2)) expect(s.summary).toContain((a.header ?? a.description).replace(/\s+/g, " ").trim().slice(0, 60));
    if (alerts.length > 2) expect(s.summary).toContain(`and ${alerts.length - 2} more`);
    for (const q of (s.summary as string).match(/"[^"]*"/g) ?? []) expect(q.length).toBeLessThanOrEqual(143);
    if (alerts.some((a) => ((a.header ?? a.description) as string).length > 140)) expect(s.summary).toContain("(shortened; full text available)");
    expect(alerts.every((a) => "description" in a && "url" in a && "effect" in a && "matchedBy" in a)).toBe(true);
  });

  it("keeps the fields the production monitor reads, with their meaning", async () => {
    const { s } = await call("stop_board", { stop_id: "ROD_71802", window_minutes: 60 });
    expect(s.status).toBe("ok");
    expect(typeof s.stop.name).toBe("string");
    expect(s.perOperator.length).toBeGreaterThan(0);
    for (const o of s.perOperator as Structured[]) {
      expect(typeof o.operatorId).toBe("string");
      for (const [k, v] of Object.entries(o.counts as Record<string, unknown>)) {
        expect(["live", "live-propagated", "canceled", "canceled-at-this-stop", "scheduled-only", "no-data"]).toContain(k);
        expect(typeof v).toBe("number");
      }
      for (const f of o.feeds as Structured[]) {
        expect(f).toHaveProperty("feedId");
        expect(["live", "scheduled-only", "no-data"]).toContain(f.coverage);
        expect(f).toHaveProperty("reason");
        expect(f).toHaveProperty("detail");
      }
    }
    expect(s.realtimeProvenance.length).toBeGreaterThan(0);
    for (const p of s.realtimeProvenance as Structured[]) for (const k of ["feedId", "ageSeconds", "feedTimestamp", "fetchedAt", "fromCache"]) expect(p).toHaveProperty(k);
  });
});
