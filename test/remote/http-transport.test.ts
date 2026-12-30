/**
 * Streamable HTTP transport, end to end through the SDK's HTTP client, on the public Renfe fixture store
 * with the recorded Renfe feeds. Every tool is called over HTTP and over the in-memory transport on the
 * SAME core (one AppContext), and the answers must be identical: one Vialo core, two transports.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/sdk/types.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";
import { call, connect, INIT, loopbackFetch, MCP_HEADERS, raw, startServer, type Running, type Structured } from "./helpers.js";

const NOW_MS = (RENFE_TU_TS + 30) * 1000;
const TOOLS = ["check_journey_disruptions", "coverage_report", "fare_quote", "lines_at_stop", "nearby", "plan_journey", "recommend_fare_title", "resolve_stop", "service_alerts", "stop_board", "transport_card"];

let ctx: AppContext;
let srv: Running;
let http: Client;
let local: Client;

beforeAll(async () => {
  const { dir } = await buildRenfeFixtureStore();
  ctx = new AppContext({ region: sliceRegion, dataDir: dir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
  srv = await startServer(ctx);
  http = (await connect(srv.url)).client;
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  local = new Client({ name: "local", version: "0" });
  await local.connect(b);
}, 120_000);

afterAll(async () => {
  await http?.close();
  await local?.close();
  await srv?.app.close();
});

describe("Streamable HTTP: protocol", () => {
  it("initializes a session with the SDK's latest protocol version and the server's identity and instructions", async () => {
    const { client, transport } = await connect(srv.url);
    expect(transport.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(transport.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    expect(client.getServerVersion()?.name).toBe("transit-mcp");
    expect(client.getInstructions()).toMatch(/^Vialo answers/);
    await transport.terminateSession();
    await client.close();
  });

  it("lists the same tools, with the same schemas and annotations, as the in-memory transport", async () => {
    const overHttp = (await http.listTools()).tools;
    expect(overHttp.map((t) => t.name).sort()).toEqual(TOOLS);
    expect(overHttp).toEqual((await local.listTools()).tools);
  });

  it("a raw initialize answers as JSON-RPC over SSE with an Mcp-Session-Id header", async () => {
    const r = await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) });
    expect(r.status).toBe(200);
    expect(r.headers["mcp-session-id"]).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.body).toMatch(/"protocolVersion":"2025-11-25"/);
    await raw(srv.port, { method: "DELETE", headers: { "Mcp-Session-Id": String(r.headers["mcp-session-id"]) } });
  });
});

describe("Streamable HTTP: every tool answers exactly as over the in-memory transport", () => {
  const both = async (name: string, args: Record<string, unknown> = {}) => {
    // Warm the shared real-time cache first, so neither answer differs only in `fromCache`.
    await call(local, name, args);
    const [h, l] = await Promise.all([call(http, name, args), call(local, name, args)]);
    expect(h).toEqual(l);
    expect(h.s.attribution.length).toBeGreaterThan(0); // every answer credits its sources
    return h;
  };

  it("coverage_report", async () => {
    const r = await both("coverage_report");
    expect(r.isError).toBe(false);
    expect(r.s.summary).toMatch(/^Coverage for/);
  });

  it("lines_at_stop and resolve_stop (by the stop's own name)", async () => {
    const lines = await both("lines_at_stop", { stop_id: "ROD_71802" });
    expect(lines.isError).toBe(false);
    const name: string = lines.s.stop.name;
    const resolved = await both("resolve_stop", { query: name });
    expect(resolved.s.candidates.some((c: Structured) => c.stopId === "ROD_71802" || c.childStopIds?.includes?.("ROD_71802") || c.name === name)).toBe(true);
  });

  it("stop_board: live rows carry provenance; nothing without a live time is called live", async () => {
    const r = await both("stop_board", { stop_id: "ROD_71802", window_minutes: 60 });
    expect(r.s.realtimeProvenance.some((p: Structured) => p.feedTimestamp === "2026-12-11T20:45:03.000Z")).toBe(true);
    for (const d of r.s.departures as Structured[]) expect(d.liveTime !== null).toBe(d.status === "live" || d.status === "live-propagated");
  });

  it("nearby (with consent) and service_alerts", async () => {
    expect((await both("nearby", { lat: 41.387, lon: 2.17, location_consent: true })).isError).toBe(false);
    expect((await both("nearby", { lat: 41.387, lon: 2.17, location_consent: false })).s.status).toBe("location-permission-required");
    expect((await both("service_alerts", { stop_id: "ROD_71802" })).isError).toBe(false);
  });

  it("plan_journey and check_journey_disruptions (the canceled R2 is detected on the scheduled plan)", async () => {
    const sched = await both("plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46", apply_realtime: false });
    const itinerary = sched.s.plan.alternatives[sched.s.plan.recommended].itinerary;
    const chk = await both("check_journey_disruptions", { itinerary });
    expect(chk.s.report.status).toBe("disrupted");
  });

  it("fare_quote and recommend_fare_title (the public fixture has no fare tables: answers say so)", async () => {
    const q = await both("fare_quote", { from_stop_id: "ROD_71802", to_stop_id: "ROD_71708" });
    expect(q.isError).toBe(false);
    expect(q.text).toMatch(/fare unknown/);
    const byZones = await both("recommend_fare_title", { trips_per_month: 40, zones: 2 });
    expect(byZones.s.error.code).toBe("unknown-zone-count");
    await both("recommend_fare_title", { trips_per_month: 40, from_stop_id: "ROD_71802", to_stop_id: "ROD_71708" });
  });

  it("transport_card (no credits line: it reads no timetable)", async () => {
    const [h, l] = await Promise.all([call(http, "transport_card", { card: "salamanca-de-transportes" }), call(local, "transport_card", { card: "salamanca-de-transportes" })]);
    expect(h).toEqual(l);
    expect(h.s.status).toBe("found");
  });

  it("an invalid argument is rejected by the SDK's schema validation, as on stdio", async () => {
    const r = await http.callTool({ name: "plan_journey", arguments: { from_lat: 95, from_lon: 2, to_stop_id: "ROD_71802" } });
    expect(r.isError).toBe(true);
    expect((r.content as Array<{ text: string }>)[0]!.text).toMatch(/Input validation error/);
  });
});

describe("Streamable HTTP: sessions and clients", () => {
  it("serves several clients concurrently, each in its own session", async () => {
    const clients = await Promise.all(Array.from({ length: 5 }, () => connect(srv.url)));
    expect(new Set(clients.map((c) => c.transport.sessionId)).size).toBe(5);
    const results = await Promise.all(clients.flatMap((c) => [call(c.client, "stop_board", { stop_id: "ROD_71802" }), call(c.client, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" })]));
    expect(results.every((r) => !r.isError)).toBe(true);
    expect(results.filter((_, i) => i % 2 === 0).every((r) => JSON.stringify(r.s) === JSON.stringify(results[0]!.s))).toBe(true);
    await Promise.all(clients.map(async (c) => (await c.transport.terminateSession(), c.client.close())));
  });

  it("DELETE ends a session: its id then answers 404, and other sessions are unaffected", async () => {
    const a = await connect(srv.url);
    const b = await connect(srv.url);
    const before = srv.app.sessionCount();
    const id = a.transport.sessionId!;
    await a.transport.terminateSession();
    expect(srv.app.sessionCount()).toBe(before - 1);
    const r = await raw(srv.port, { method: "POST", headers: { ...MCP_HEADERS, "Mcp-Session-Id": id }, body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) });
    expect(r.status).toBe(404);
    expect(JSON.parse(r.body).error.message).toBe("Session not found");
    expect((await call(b.client, "coverage_report")).isError).toBe(false);
    await b.transport.terminateSession();
    await a.client.close();
    await b.client.close();
  });

  it("idle sessions expire", async () => {
    const short = await startServer(ctx, { sessionIdleMs: 1_000 });
    const c = await connect(short.url);
    expect(short.app.sessionCount()).toBe(1);
    await new Promise((r) => setTimeout(r, 2_200));
    expect(short.app.sessionCount()).toBe(0);
    await c.client.close();
    await short.app.close();
  });

  it("a client that disconnects mid-call does not break the server", async () => {
    const init = await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) });
    const sid = String(init.headers["mcp-session-id"]);
    const ac = new AbortController();
    const pending = loopbackFetch(`${srv.base}/mcp`, {
      method: "POST",
      headers: { ...MCP_HEADERS, "Mcp-Session-Id": sid, "Mcp-Protocol-Version": "2025-11-25" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "plan_journey", arguments: { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004" } } }),
      signal: ac.signal,
    }).catch((e: unknown) => e);
    ac.abort();
    await pending;
    expect((await call(http, "coverage_report")).isError).toBe(false);
    await raw(srv.port, { method: "DELETE", headers: { "Mcp-Session-Id": sid } });
  });
});

describe("Streamable HTTP: invalid requests", () => {
  const post = (body: string, headers: Record<string, string> = MCP_HEADERS) => raw(srv.port, { method: "POST", headers, body });

  it("malformed JSON → 400 parse error", async () => {
    const r = await post("{not json");
    expect(r.status).toBe(400);
    expect(JSON.parse(r.body).error.code).toBe(-32700);
  });

  it("a request other than initialize without a session → 400; GET without a session → 400", async () => {
    expect((await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }))).status).toBe(400);
    expect((await raw(srv.port, { method: "GET", headers: { Accept: "text/event-stream" } })).status).toBe(400);
  });

  it("an unknown session id → 404", async () => {
    expect((await post(JSON.stringify(INIT), { ...MCP_HEADERS, "Mcp-Session-Id": "00000000-0000-4000-8000-000000000000" })).status).toBe(404);
  });

  it("unsupported methods → 405 with Allow; unknown paths → 404", async () => {
    const put = await raw(srv.port, { method: "PUT", body: "{}" });
    expect(put.status).toBe(405);
    expect(put.headers.allow).toBe("GET, POST, DELETE");
    expect((await raw(srv.port, { method: "POST", path: "/health", body: "{}" })).status).toBe(405);
    expect((await raw(srv.port, { path: "/" })).status).toBe(404);
    expect((await raw(srv.port, { path: "/mcp/../etc/passwd" })).status).toBe(404);
  });

  it("the SDK enforces Accept and Content-Type on POST (406 / 415)", async () => {
    expect((await post(JSON.stringify(INIT), { "Content-Type": "application/json", Accept: "application/json" })).status).toBe(406);
    expect((await post(JSON.stringify(INIT), { "Content-Type": "text/plain", Accept: MCP_HEADERS.Accept })).status).toBe(415);
  });

  it("an unsupported protocol version on a session request → 400", async () => {
    const init = await post(JSON.stringify(INIT));
    const sid = String(init.headers["mcp-session-id"]);
    const r = await post(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }), { ...MCP_HEADERS, "Mcp-Session-Id": sid, "Mcp-Protocol-Version": "1999-01-01" });
    expect(r.status).toBe(400);
    await raw(srv.port, { method: "DELETE", headers: { "Mcp-Session-Id": sid } });
  });

  it("error responses carry no stack trace, path or configuration", async () => {
    for (const r of [await post("{"), await post("[]"), await raw(srv.port, { method: "PATCH" })]) {
      expect(r.body).not.toMatch(/\bat \S+ \((?:\/|file:|node:)[^)]*:\d+:\d+\)|\/Users\/|\/tmp\/|node_modules|TRANSIT_MCP_/);
    }
  });
});

describe("Streamable HTTP: graceful shutdown", () => {
  it("in-flight calls finish, sessions close, and new connections are refused", async () => {
    const s = await startServer(ctx);
    const c = await connect(s.url);
    const arrived = new Promise<void>((ok) => s.app.http.on("request", (req: { method?: string }) => req.method === "POST" && ok()));
    const inflight = call(c.client, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" });
    await arrived; // the server has the call (possibly still reading its body) when shutdown starts
    const closing = s.app.close();
    expect((await inflight).isError).toBe(false);
    await closing;
    expect(s.app.sessionCount()).toBe(0);
    await expect(loopbackFetch(`${s.base}/health`)).rejects.toThrow();
    await c.client.close().catch(() => {});
  });
});
