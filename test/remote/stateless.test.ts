/**
 * Stateless Streamable HTTP (TRANSIT_MCP_HTTP_STATELESS=1) and the Vercel Functions entry (src/vercel.ts).
 * Serverless hosts may send consecutive requests of one client to different instances, so no request may
 * depend on an earlier one: these tests run every tool through a stateless server, across two
 * independent "instances", concurrently, and through the Vercel handler exactly as api/mcp.js builds it.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer as createHttp, type Server } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { createVercelHandler, vercelEnv, type Handler } from "../../src/vercel.js";
// @ts-expect-error -- plain JS module of the Vercel entry, no type declarations
import { deploymentDefaults, deploymentEnv } from "../../api/_defaults.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";
import { call, connect, INIT, MCP_HEADERS, raw, startServer, type Running } from "./helpers.js";

const NOW_MS = (RENFE_TU_TS + 30) * 1000;
const TOOLS = ["check_journey_disruptions", "coverage_report", "fare_quote", "lines_at_stop", "nearby", "plan_journey", "recommend_fare_title", "resolve_stop", "service_alerts", "stop_board", "transport_card"];
const PLAN = { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" };
const PROTO = { ...MCP_HEADERS, "Mcp-Protocol-Version": "2025-11-25" };

let dir: string;
const newCtx = () => new AppContext({ region: sliceRegion, dataDir: dir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
let ctx: AppContext;
let a: Running;
let b: Running;
let local: Client;

/** The JSON-RPC message of an SSE or JSON response body. */
function message(body: string): { result?: { structuredContent?: Record<string, unknown>; content?: Array<{ text: string }>; tools?: unknown[] }; error?: { message: string } } {
  const data = body.startsWith("{") ? body : body.split("\n").find((l) => l.startsWith("data: "))!.slice(6);
  return JSON.parse(data);
}
const toolCall = (id: number, name: string, args: Record<string, unknown>) => JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: args } });

beforeAll(async () => {
  dir = (await buildRenfeFixtureStore()).dir;
  ctx = newCtx();
  // Two servers on two independent contexts: two serverless instances that share nothing but the data file.
  a = await startServer(ctx, { stateless: true });
  b = await startServer(newCtx(), { stateless: true });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(x);
  local = new Client({ name: "local", version: "0" });
  await local.connect(y);
}, 120_000);

afterAll(async () => {
  await local?.close();
  await a?.app.close();
  await b?.app.close();
});

describe("stateless Streamable HTTP: protocol", () => {
  it("initialize answers without an Mcp-Session-Id, and the SDK client works without a session", async () => {
    const r = await raw(a.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) });
    expect(r.status).toBe(200);
    expect(r.headers["mcp-session-id"]).toBeUndefined();
    expect(r.body).toMatch(/"protocolVersion":"2025-11-25"/);
    const { client, transport } = await connect(a.url);
    expect(transport.sessionId).toBeUndefined();
    expect(client.getServerVersion()?.name).toBe("transit-mcp");
    await client.close();
    expect(a.app.sessionCount()).toBe(0);
  });

  it("one message per request: a batch of tool calls is refused before any tool runs", async () => {
    const batch = `[${toolCall(1, "plan_journey", PLAN)},${toolCall(2, "plan_journey", PLAN)}]`;
    const r = await raw(a.port, { method: "POST", headers: PROTO, body: batch });
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body).error.code).toBe(-32600);
    const one = await raw(a.port, { method: "POST", headers: PROTO, body: `[${toolCall(3, "coverage_report", {})}]` });
    expect(one.status).toBe(200);
  });

  it("lists the same tools, with the same schemas, as the in-memory transport", async () => {
    const { client } = await connect(a.url);
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
    expect(tools).toEqual((await local.listTools()).tools);
    await client.close();
  });

  it("a request goes to another instance than the initialize: it is answered all the same", async () => {
    expect((await raw(a.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) })).status).toBe(200);
    const list = await raw(b.port, { method: "POST", headers: PROTO, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) });
    expect(list.status).toBe(200);
    expect(message(list.body).result!.tools).toHaveLength(11);
    const plan = await raw(b.port, { method: "POST", headers: PROTO, body: toolCall(3, "plan_journey", { ...PLAN, apply_realtime: false }) });
    expect(plan.status).toBe(200);
    expect(message(plan.body).result!.structuredContent!.plan).toBeTruthy();
  });

  it("GET and DELETE answer 405 with Allow: POST (no stream, no session to end)", async () => {
    for (const method of ["GET", "DELETE"]) {
      const r = await raw(a.port, { method, headers: { Accept: "text/event-stream" } });
      expect(r.status).toBe(405);
      expect(r.headers.allow).toBe("POST");
    }
  });

  it("a session id sent by a client is ignored, never looked up (no 404)", async () => {
    const r = await raw(a.port, { method: "POST", headers: { ...PROTO, "Mcp-Session-Id": "00000000-0000-4000-8000-000000000000" }, body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list" }) });
    expect(r.status).toBe(200);
  });
});

describe("stateless Streamable HTTP: every tool answers exactly as over the in-memory transport", () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ["coverage_report", {}],
    ["lines_at_stop", { stop_id: "ROD_71802" }],
    ["resolve_stop", { query: "Barcelona" }],
    ["stop_board", { stop_id: "ROD_71802", window_minutes: 60 }],
    ["nearby", { lat: 41.387, lon: 2.17, location_consent: true }],
    ["service_alerts", { stop_id: "ROD_71802" }],
    ["plan_journey", PLAN],
    ["fare_quote", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708" }],
    ["recommend_fare_title", { trips_per_month: 40, from_stop_id: "ROD_71802", to_stop_id: "ROD_71708" }],
  ];
  it.each(cases)("%s", async (name, args) => {
    const { client } = await connect(a.url);
    await call(local, name, args); // warm the shared real-time cache, so answers differ in nothing
    const [h, l] = await Promise.all([call(client, name, args), call(local, name, args)]);
    expect(h).toEqual(l);
    expect(h.isError).toBe(false);
    expect(h.s.attribution.length).toBeGreaterThan(0);
    await client.close();
  });

  it("transport_card (no credits line: it reads no timetable)", async () => {
    const { client } = await connect(a.url);
    const [h, l] = await Promise.all([call(client, "transport_card", { card: "salamanca-de-transportes" }), call(local, "transport_card", { card: "salamanca-de-transportes" })]);
    expect(h).toEqual(l);
    expect(h.s.status).toBe("found");
    await client.close();
  });

  it("check_journey_disruptions on a planned itinerary (the canceled R2 is detected)", async () => {
    const { client } = await connect(a.url);
    const sched = await call(client, "plan_journey", { ...PLAN, apply_realtime: false });
    const itinerary = sched.s.plan.alternatives[sched.s.plan.recommended].itinerary;
    const [h, l] = await Promise.all([call(client, "check_journey_disruptions", { itinerary }), call(local, "check_journey_disruptions", { itinerary })]);
    expect(h).toEqual(l);
    expect(h.s.report.status).toBe("disrupted");
    await client.close();
  });

  it("an invalid argument is rejected by schema validation, as on stdio", async () => {
    const { client } = await connect(a.url);
    const r = await client.callTool({ name: "plan_journey", arguments: { from_lat: 95, from_lon: 2, to_stop_id: "ROD_71802" } });
    expect(r.isError).toBe(true);
    expect((r.content as Array<{ text: string }>)[0]!.text).toMatch(/Input validation error/);
    await client.close();
  });
});

describe("stateless Streamable HTTP: concurrency, snapshot, limits, errors", () => {
  it("40 concurrent calls from 8 clients on two instances all succeed, and every answer names the same data snapshot", async () => {
    const wide = await startServer(newCtx(), { stateless: true, maxConcurrentRequests: 64 });
    const clients = await Promise.all(Array.from({ length: 8 }, (_, i) => connect((i % 2 ? b : wide).url)));
    const results = await Promise.all(
      clients.flatMap(({ client }) => [
        call(client, "coverage_report"),
        call(client, "plan_journey", PLAN),
        call(client, "stop_board", { stop_id: "ROD_71802" }),
        call(client, "resolve_stop", { query: "Sants" }),
        call(client, "coverage_report"),
      ]),
    );
    expect(results).toHaveLength(40);
    expect(results.every((r) => !r.isError)).toBe(true);
    const versions = new Set(results.filter((_, i) => i % 5 === 0 || i % 5 === 4).map((r) => /store (\w+),/.exec(r.text)?.[1]));
    expect(versions.size).toBe(1);
    expect([...versions][0]).toMatch(/^[0-9a-f]{12}$/);
    const plans = results.filter((_, i) => i % 5 === 1).map((r) => JSON.stringify(r.s.plan));
    expect(new Set(plans).size).toBe(1);
    await Promise.all(clients.map((c) => c.client.close()));
    await wide.app.close();
  });

  it("the per-client rate limit still applies (per instance: it is not a global limit)", async () => {
    const s = await startServer(newCtx(), { stateless: true, rateLimitPerMinute: 3 });
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) statuses.push((await raw(s.port, { method: "POST", headers: PROTO, body: JSON.stringify({ jsonrpc: "2.0", id: i, method: "tools/list" }) })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    await s.app.close();
  });

  it("invalid requests: malformed JSON 400, oversized body 413, unknown path 404, no internals in errors", async () => {
    const bad = await raw(a.port, { method: "POST", headers: MCP_HEADERS, body: "{not json" });
    expect(bad.status).toBe(400);
    const big = await raw(a.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify({ pad: "x".repeat(300 * 1024) }) });
    expect(big.status).toBe(413);
    expect((await raw(a.port, { path: "/api/other" })).status).toBe(404);
    const unknown = await raw(a.port, { method: "POST", headers: PROTO, body: toolCall(9, "no_such_tool", {}) });
    for (const r of [bad, big, unknown]) expect(r.body).not.toMatch(/\/Users\/|\/tmp\/|node_modules|TRANSIT_MCP_|\bat \S+ \(/);
  });
});

describe("Vercel entry (src/vercel.ts, as api/mcp.js builds it)", () => {
  const servers: Server[] = [];
  async function serve(handler: Handler): Promise<number> {
    const s = createHttp(handler);
    servers.push(s);
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    return (s.address() as AddressInfo).port;
  }
  const baseEnv = () => ({
    TRANSIT_MCP_DATA_DIR: dir,
    TRANSIT_MCP_OFFLINE: "1",
    TRANSIT_MCP_NOW_EPOCH_MS: String(NOW_MS),
    TRANSIT_MCP_HTTP_ALLOWED_HOSTS: "127.0.0.1",
    VERCEL_URL: "vialo-abc123.vercel.app",
  });
  afterAll(() => Promise.all(servers.map((s) => new Promise((ok) => s.close(ok)))));

  it("vercelEnv: stateless always; one trusted hop and the Vercel host names by default; explicit settings win", () => {
    const e = vercelEnv({ VERCEL_URL: "x.vercel.app", VERCEL_PROJECT_PRODUCTION_URL: "mcp.example.org", TRANSIT_MCP_HTTP_STATELESS: "0" });
    expect(e).toMatchObject({
      TRANSIT_MCP_HTTP_STATELESS: "1",
      TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS: "1",
      TRANSIT_MCP_HTTP_ALLOWED_HOSTS: "x.vercel.app,mcp.example.org",
    });
    expect(vercelEnv({ TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS: "2" }).TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS).toBe("2");
  });

  it("api/mcp.js keeps FGC live data off by default (AMB on), below any explicit project setting", () => {
    const shim = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../api/mcp.js"), "utf8");
    expect(shim).toMatch(/createVercelHandler\(deploymentEnv\(process\.env\)\)/);
    // Catalonia (explicit or unset region): exactly the defaults it had before regions were selectable.
    expect(deploymentDefaults({})).toEqual({ TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" });
    expect(deploymentDefaults({ TRANSIT_MCP_REGION: "" })).toEqual({ TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" });
    expect(deploymentDefaults({ TRANSIT_MCP_REGION: "catalonia" })).toEqual({ TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" });
  });

  it("api/mcp.js adds a project's disabled operators to the defaults: setting the variable never turns FGC back on", () => {
    expect(deploymentEnv({}).TRANSIT_MCP_REALTIME_DISABLED_OPERATORS).toBe("fgc");
    expect(deploymentEnv({ TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "amb" }).TRANSIT_MCP_REALTIME_DISABLED_OPERATORS).toBe("fgc,amb");
    expect(deploymentEnv({ TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "madrid:emt-madrid" }).TRANSIT_MCP_REALTIME_DISABLED_OPERATORS).toBe("fgc,madrid:emt-madrid");
    expect(deploymentEnv({ TRANSIT_MCP_REGION: "madrid" }).TRANSIT_MCP_REALTIME_DISABLED_OPERATORS).toBeUndefined();
    expect(deploymentEnv({ TRANSIT_MCP_REGION: "madrid", TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "emt-madrid" }).TRANSIT_MCP_REALTIME_DISABLED_OPERATORS).toBe("emt-madrid");
    expect(deploymentEnv({ TMB_APP_ID: "x" }).TMB_APP_ID).toBe("x");
  });

  it("api/mcp.js applies no Catalonia default to another region (an unknown operator id would stop startup)", () => {
    expect(deploymentDefaults({ TRANSIT_MCP_REGION: "madrid" })).toEqual({});
    expect(deploymentDefaults({ TRANSIT_MCP_REGION: "demo-region" })).toEqual({});
    // Several regions in one deployment: Catalonia's default whenever Catalonia is one of them (the bare id applies to it only).
    expect(deploymentDefaults({ TRANSIT_MCP_REGIONS: "catalonia,madrid" })).toEqual({ TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" });
    expect(deploymentDefaults({ TRANSIT_MCP_REGIONS: "madrid, catalonia" })).toEqual({ TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" });
    expect(deploymentDefaults({ TRANSIT_MCP_REGIONS: "madrid" })).toEqual({});
  });

  it("vercel.json builds the region named by TRANSIT_MCP_REGION, Catalonia when unset (Madrid first generates its Metro stations)", () => {
    const root = join(dirname(fileURLToPath(import.meta.url)), "../..");
    const cfg = JSON.parse(readFileSync(join(root, "vercel.json"), "utf8")) as { buildCommand: string };
    expect(cfg.buildCommand).toBe("sh scripts/vercel-build.sh");
    // Run the real script with stub npm/node that only record their arguments (and the stations path they see).
    const bin = mkdtempSync(join(tmpdir(), "vialo-build-"));
    const log = join(bin, "log");
    for (const cmd of ["npm", "node"]) {
      writeFileSync(join(bin, cmd), `#!/bin/sh\necho "${cmd} $* [stations=\${TRANSIT_MCP_MADRID_METRO_STATIONS_PATH:-}]" >> "${log}"\n`, { mode: 0o755 });
    }
    const run = (env: Record<string, string>) => {
      writeFileSync(log, "");
      execFileSync("sh", [join(root, "scripts/vercel-build.sh")], { cwd: bin, env: { PATH: `${bin}:${process.env.PATH ?? ""}`, ...env } });
      return readFileSync(log, "utf8").trim().split("\n");
    };
    const catalonia = ["npm run build [stations=]", "node dist/src/ingest.js --region catalonia [stations=]"];
    expect(run({})).toEqual(catalonia);
    expect(run({ TRANSIT_MCP_REGION: "" })).toEqual(catalonia);
    expect(run({ TRANSIT_MCP_REGION: "catalonia" })).toEqual(catalonia);
    const stations = join(realpathSync(bin), "data/downloads/madrid-metro-stations");
    expect(run({ TRANSIT_MCP_REGION: "madrid" })).toEqual([
      "npm run build [stations=]",
      "node dist/src/regions/madrid-metro-stations.js data/downloads/madrid-metro-stations [stations=]",
      `node dist/src/ingest.js --region madrid [stations=${stations}]`,
    ]);
    // Several regions in one deployment: each is ingested, then their ids are checked for overlaps.
    expect(run({ TRANSIT_MCP_REGIONS: "catalonia,madrid" })).toEqual([
      "npm run build [stations=]",
      "node dist/src/ingest.js --region catalonia [stations=]",
      "node dist/src/regions/madrid-metro-stations.js data/downloads/madrid-metro-stations [stations=]",
      `node dist/src/ingest.js --region madrid [stations=${stations}]`,
      `node dist/src/store/region-ids.js data catalonia madrid [stations=${stations}]`,
    ]);
    // A configuration the runtime would refuse (regionIdsFromEnv) fails the build before anything is ingested.
    expect(() => run({ TRANSIT_MCP_REGIONS: "madrid,catalonia", TRANSIT_MCP_REGION: "catalonia" })).toThrow(/disagrees/);
    expect(() => run({ TRANSIT_MCP_REGIONS: "catalonia,madrid,catalonia" })).toThrow(/twice/);
    expect(readFileSync(log, "utf8")).toBe("");
    expect(run({ TRANSIT_MCP_REGIONS: "catalonia, madrid", TRANSIT_MCP_REGION: "catalonia" })[1]).toBe("node dist/src/ingest.js --region catalonia [stations=]");
  });

  it("serves /mcp (every tool, real store) and /health, also when handed over as /api/mcp by a rewrite", async () => {
    const port = await serve(createVercelHandler(baseEnv()));
    const { client } = await connect(new URL(`http://127.0.0.1:${port}/mcp`));
    expect((await client.listTools()).tools.map((t) => t.name).sort()).toEqual(TOOLS);
    const plan = await call(client, "plan_journey", PLAN);
    expect(plan.isError).toBe(false);
    expect(plan.s.plan.alternatives.length).toBeGreaterThan(0);
    // TRANSIT_MCP_OFFLINE=1 here: nothing is fetched, and the coverage report says so up front.
    expect((await call(client, "coverage_report")).text).toMatch(/Real-time mode: OFFLINE/);
    await client.close();
    for (const path of ["/health", "/api/mcp?route=health"]) {
      const h = await raw(port, { path, headers: { Host: "127.0.0.1" } });
      expect(h.status).toBe(200);
      expect(JSON.parse(h.body)).toMatchObject({ service: "vialo", status: expect.stringMatching(/ok|degraded/), store: { available: true } });
    }
    const viaRewrite = await raw(port, { method: "POST", path: "/api/mcp", headers: { ...MCP_HEADERS, Host: "127.0.0.1" }, body: JSON.stringify(INIT) });
    expect(viaRewrite.status).toBe(200);
  });

  it("a Madrid deployment never serves Catalonia's store: /health names the region, and with only Catalonia's data it is unavailable", async () => {
    const cat = await raw(await serve(createVercelHandler(baseEnv())), { path: "/health", headers: { Host: "127.0.0.1" } });
    expect(JSON.parse(cat.body)).toMatchObject({ region: "catalonia", store: { available: true } });
    // Same data directory (it holds only data/store/catalonia): the Madrid region opens data/store/madrid or nothing.
    const mad = await raw(await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_REGION: "madrid" })), { path: "/health", headers: { Host: "127.0.0.1" } });
    expect(mad.status).toBe(503);
    expect(JSON.parse(mad.body)).toMatchObject({ region: "madrid", status: "unavailable", store: { available: false } });
  });

  it("several regions in one deployment: /health keeps the default region on top and lists each; a region without data is a problem, not an outage", async () => {
    // Same data directory (only data/store/catalonia): Madrid has no store yet.
    const port = await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_REGIONS: "catalonia,madrid" }));
    const h = await raw(port, { path: "/health", headers: { Host: "127.0.0.1" } });
    expect(h.status).toBe(200);
    const body = JSON.parse(h.body);
    expect(body).toMatchObject({ region: "catalonia", status: "degraded", store: { available: true } });
    expect(body.regions.map((r: { region: string; status: string }) => [r.region, r.status])).toEqual([
      ["catalonia", expect.stringMatching(/ok|degraded/)],
      ["madrid", "unavailable"],
    ]);
    expect(body.problems).toContain("madrid: no static store has been ingested yet");
    // Catalonia still answers; every tool but transport_card (all of Spain) takes an optional region.
    const { client } = await connect(new URL(`http://127.0.0.1:${port}/mcp`));
    const tools = (await client.listTools()).tools;
    expect(tools.map((t) => t.name).sort()).toEqual(TOOLS);
    for (const t of tools.filter((t) => t.name !== "transport_card")) expect((t.inputSchema.properties as Record<string, { enum?: string[] }>).region?.enum).toEqual(["catalonia", "madrid"]);
    expect((await call(client, "plan_journey", PLAN)).isError).toBe(false);
    // region names the region; Madrid's coverage comes from its config, its stops need its store.
    expect((await call(client, "coverage_report", { region: "madrid" })).text).toMatch(/Coverage for Comunidad de Madrid/);
    const mad = await call(client, "resolve_stop", { query: "Sol", region: "madrid" });
    expect(mad.isError).toBe(true);
    expect(mad.text).toMatch(/No static timetable data has been ingested for region 'madrid'/);
    await client.close();
  });

  // The coverage report's operator status objects, by operator id.
  const operatorStatus = (structured: unknown): Map<string, { mode: string; summary: string }> => {
    const status = new Map<string, { mode: string; summary: string }>();
    const walk = (v: unknown): void => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        if (typeof o.operatorId === "string" && typeof o.summary === "string") status.set(o.operatorId, o as never);
        Object.values(o).forEach(walk);
      }
    };
    walk(structured);
    return status;
  };

  it("with FGC live data off (the api/mcp.js default), the coverage report says so; Renfe and AMB stay online", async () => {
    const port = await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_OFFLINE: "", TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" }));
    const { client } = await connect(new URL(`http://127.0.0.1:${port}/mcp`));
    const cov = await call(client, "coverage_report");
    const status = operatorStatus(cov.s);
    expect(status.get("fgc")).toMatchObject({ mode: "offline", summary: expect.stringMatching(/live data is DISABLED on this server/) });
    for (const id of ["renfe-rodalies", "amb"]) {
      expect(status.get(id)).toMatchObject({ mode: "online" });
      expect(status.get(id)!.summary).not.toMatch(/DISABLED/);
    }
    // Renfe is still fetched: the report must not claim that the whole server is offline.
    expect(cov.text).not.toMatch(/Real-time mode: OFFLINE/);
    await client.close();
  });

  it("a project setting can still switch AMB live data off (fgc,amb)", async () => {
    const port = await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_OFFLINE: "", TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc,amb" }));
    const { client } = await connect(new URL(`http://127.0.0.1:${port}/mcp`));
    const cov = await call(client, "coverage_report");
    const status = operatorStatus(cov.s);
    for (const id of ["fgc", "amb"]) expect(status.get(id)).toMatchObject({ mode: "offline", summary: expect.stringMatching(/live data is DISABLED on this server/) });
    expect(status.get("renfe-rodalies")).toMatchObject({ mode: "online" });
    expect(status.get("renfe-rodalies")!.summary).not.toMatch(/DISABLED/);
    // Renfe is still fetched: the report must not claim that the whole server is offline.
    expect(cov.text).not.toMatch(/Real-time mode: OFFLINE/);
    await client.close();
  });

  it("only the configured and Vercel-assigned host names are served", async () => {
    const port = await serve(createVercelHandler(baseEnv()));
    expect((await raw(port, { path: "/health", headers: { Host: "vialo-abc123.vercel.app" } })).status).toBe(200);
    expect((await raw(port, { path: "/health", headers: { Host: "evil.example" } })).status).toBe(403);
  });

  it("a store older than TRANSIT_MCP_STORE_MAX_AGE_HOURS is reported as degraded (stale data is never silent)", async () => {
    const port = await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_NOW_EPOCH_MS: String(Date.now() + 10 * 86_400_000), TRANSIT_MCP_STORE_MAX_AGE_HOURS: "72" }));
    const h = JSON.parse((await raw(port, { path: "/health", headers: { Host: "127.0.0.1" } })).body);
    expect(h.status).toBe("degraded");
    expect(h.problems.join(" ")).toMatch(/static store is [\d.]+ h old/);
  });

  it("without a store (a deployment whose ingest produced nothing): health 503, tools answer 'no static data'", async () => {
    const { mkdtempSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const port = await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_DATA_DIR: mkdtempSync(join(tmpdir(), "vialo-nostore-")) }));
    expect((await raw(port, { path: "/health", headers: { Host: "127.0.0.1" } })).status).toBe(503);
    const { client } = await connect(new URL(`http://127.0.0.1:${port}/mcp`));
    const r = await call(client, "plan_journey", PLAN);
    expect(r.text).toMatch(/No static timetable data/);
    await client.close();
  });

  it("a startup failure (bad setting) answers 503 'Server unavailable' and reveals nothing", async () => {
    const port = await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fcg" }));
    const r = await raw(port, { method: "POST", headers: { ...MCP_HEADERS, Host: "127.0.0.1" }, body: JSON.stringify(INIT) });
    expect(r.status).toBe(503);
    expect(r.body).toBe('{"jsonrpc":"2.0","error":{"code":-32000,"message":"Server unavailable"},"id":null}');
    const bad = await serve(createVercelHandler({ ...baseEnv(), TRANSIT_MCP_HTTP_MAX_BODY_BYTES: "lots" }));
    expect((await raw(bad, { path: "/health", headers: { Host: "127.0.0.1" } })).status).toBe(503);
  });
});
