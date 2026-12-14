/**
 * Security and honesty of the remote transport: request limits, rate limiting, Host/Origin checks,
 * the optional bearer token, session isolation, no secret or path leakage, configuration validation,
 * and the live/scheduled/stale/no-data semantics as seen by an HTTP client.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect as netConnect } from "node:net";
import { AppContext } from "../../src/mcp/context.js";
import { ConfigError, DEFAULT_ALLOWED_ORIGINS, httpConfigFromEnv } from "../../src/remote/config.js";
import { clientAddress, RateLimiter } from "../../src/remote/rate-limit.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";
import { call, connect, INIT, loopbackFetch, MCP_HEADERS, raw, startServer, type Running, type Structured } from "./helpers.js";
import type { IncomingMessage } from "node:http";

const NOW_MS = (RENFE_TU_TS + 30) * 1000;
const SECRET_ID = "tmb-id-SHOULD-NEVER-LEAK-4f1c";
const SECRET_KEY = "tmb-key-SHOULD-NEVER-LEAK-9a7e";
let dir: string;
let ctx: AppContext;

beforeAll(async () => {
  dir = (await buildRenfeFixtureStore()).dir;
  ctx = new AppContext({ region: sliceRegion, dataDir: dir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: { TMB_APP_ID: SECRET_ID, TMB_APP_KEY: SECRET_KEY } } });
}, 120_000);

describe("request limits and timeouts", () => {
  let srv: Running;
  beforeAll(async () => (srv = await startServer(ctx, { maxBodyBytes: 4096, requestTimeoutMs: 300, headersTimeoutMs: 200 }, { connectionsCheckingIntervalMs: 50 })));
  afterAll(() => srv.app.close());

  it("a body over the limit → 413, whether declared by Content-Length or streamed", async () => {
    const big = JSON.stringify({ ...INIT, pad: "x".repeat(10_000) });
    expect((await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: big })).status).toBe(413);
    const streamed = await raw(srv.port, { method: "POST", headers: { ...MCP_HEADERS, "Transfer-Encoding": "chunked" }, body: big });
    expect(streamed.status).toBe(413);
  });

  it("a client that sends its request too slowly is cut off (408)", async () => {
    const answer = await new Promise<string>((resolve) => {
      const sock = netConnect(srv.port, "127.0.0.1", () => {
        sock.write("POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{");
      });
      let got = "";
      sock.on("data", (d) => (got += d.toString()));
      sock.on("close", () => resolve(got));
    });
    expect(answer).toMatch(/^HTTP\/1\.1 408/);
  });
});

describe("rate limiting", () => {
  it("over the per-client limit → 429 with Retry-After; /health is limited too", async () => {
    const srv = await startServer(ctx, { rateLimitPerMinute: 3 });
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await raw(srv.port, { path: "/health" })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    const r = await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) });
    expect(r.status).toBe(429);
    expect(Number(r.headers["retry-after"])).toBeGreaterThanOrEqual(1);
    await srv.app.close();
  });

  it("token bucket refills over time and forgets idle clients when the table is full", () => {
    let t = 0;
    const rl = new RateLimiter(60, () => t, 2);
    for (let i = 0; i < 60; i++) expect(rl.take("a").ok).toBe(true);
    expect(rl.take("a")).toEqual({ ok: false, retryAfterS: 1 });
    t += 1_000;
    expect(rl.take("a").ok).toBe(true);
    rl.take("b");
    rl.take("c"); // table full: refilled buckets are dropped first, then the least recently seen
    expect(rl.trackedClients).toBeLessThanOrEqual(2);
  });

  it("X-Forwarded-For is trusted only for the configured number of proxies", () => {
    const req = (xff: string | undefined) => ({ socket: { remoteAddress: "10.0.0.9" }, headers: xff ? { "x-forwarded-for": xff } : {} }) as unknown as IncomingMessage;
    expect(clientAddress(req("1.2.3.4"), 0)).toBe("10.0.0.9"); // not trusted
    expect(clientAddress(req("6.6.6.6, 1.2.3.4"), 1)).toBe("1.2.3.4"); // spoofed left entry ignored
    expect(clientAddress(req("6.6.6.6, 1.2.3.4, 10.0.0.2"), 2)).toBe("1.2.3.4");
    expect(clientAddress(req("1.2.3.4"), 2)).toBe("10.0.0.9"); // chain shorter than the proxies: socket only
    expect(clientAddress(req(undefined), 1)).toBe("10.0.0.9");
  });

  it("sessions per client are capped (429), and the server-wide cap answers 503", async () => {
    const srv = await startServer(ctx, { maxSessionsPerClient: 2, maxSessions: 3 });
    const init = () => raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) });
    expect((await init()).status).toBe(200);
    expect((await init()).status).toBe(200);
    expect((await init()).status).toBe(429);
    await srv.app.close();
    const global = await startServer(ctx, { maxSessionsPerClient: 10, maxSessions: 1 });
    expect((await raw(global.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) })).status).toBe(200);
    const full = await raw(global.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) });
    expect(full.status).toBe(503);
    expect(full.headers["retry-after"]).toBe("30");
    await global.app.close();
  });
});

describe("Host and Origin validation (DNS rebinding protection)", () => {
  let srv: Running;
  beforeAll(async () => (srv = await startServer(ctx)));
  afterAll(() => srv.app.close());

  it("a Host header outside the allowlist → 403; loopback names with any port pass", async () => {
    expect((await raw(srv.port, { path: "/health", headers: { Host: "evil.example" } })).status).toBe(403);
    expect((await raw(srv.port, { path: "/health", headers: { Host: "localhost.evil.example:3000" } })).status).toBe(403);
    expect((await raw(srv.port, { path: "/health", headers: { Host: `localhost:${srv.port}` } })).status).toBe(200);
    expect((await raw(srv.port, { path: "/health", headers: { Host: "[::1]:1" } })).status).toBe(200);
  });

  it("a configured public host name is accepted, others refused", async () => {
    const pub = await startServer(ctx, { allowedHosts: ["mcp.example.org"] });
    expect((await raw(pub.port, { path: "/health", headers: { Host: "mcp.example.org" } })).status).toBe(200);
    expect((await raw(pub.port, { path: "/health", headers: { Host: "127.0.0.1" } })).status).toBe(403);
    await pub.app.close();
  });

  it("an Origin outside the allowlist → 403; no Origin passes; an allowed Origin gets CORS headers", async () => {
    expect((await raw(srv.port, { method: "POST", headers: { ...MCP_HEADERS, Origin: "https://evil.example" }, body: JSON.stringify(INIT) })).status).toBe(403);
    const ok = await raw(srv.port, { method: "POST", headers: { ...MCP_HEADERS, Origin: "https://claude.ai" }, body: JSON.stringify(INIT) });
    expect(ok.status).toBe(200);
    expect(ok.headers["access-control-allow-origin"]).toBe("https://claude.ai");
    expect(ok.headers["access-control-expose-headers"]).toBe("Mcp-Session-Id");
    const none = await raw(srv.port, { path: "/health" });
    expect(none.headers["access-control-allow-origin"]).toBeUndefined();
    expect(DEFAULT_ALLOWED_ORIGINS).toEqual(["https://claude.ai", "https://claude.com"]);
  });

  it("CORS preflight is answered only for an allowed Origin; never a wildcard", async () => {
    const pre = await raw(srv.port, { method: "OPTIONS", headers: { Origin: "https://claude.com", "Access-Control-Request-Method": "POST" } });
    expect(pre.status).toBe(204);
    expect(pre.headers["access-control-allow-origin"]).toBe("https://claude.com");
    expect((await raw(srv.port, { method: "OPTIONS", headers: { Origin: "https://evil.example" } })).status).toBe(403);
    expect(JSON.stringify(pre.headers)).not.toContain('"*"');
  });

  it("security headers are set on every response", async () => {
    const r = await raw(srv.port, { path: "/health" });
    expect(r.headers["x-content-type-options"]).toBe("nosniff");
    expect(r.headers["cache-control"]).toBe("no-store");
  });
});

describe("optional bearer token", () => {
  const TOKEN = "t".repeat(40);
  let srv: Running;
  beforeAll(async () => (srv = await startServer(ctx, { authToken: TOKEN })));
  afterAll(() => srv.app.close());

  it("missing or wrong token → 401; /health stays public", async () => {
    expect((await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) })).status).toBe(401);
    const wrong = await raw(srv.port, { method: "POST", headers: { ...MCP_HEADERS, Authorization: `Bearer ${"u".repeat(40)}` }, body: JSON.stringify(INIT) });
    expect(wrong.status).toBe(401);
    expect(wrong.headers["www-authenticate"]).toBe('Bearer realm="vialo"');
    expect((await raw(srv.port, { path: "/health" })).status).toBe(200);
  });

  it("the right token works through the SDK client (Claude's 'API key → Authorization: Bearer' sign-in)", async () => {
    const { client, transport } = await connect(srv.url, { Authorization: `Bearer ${TOKEN}` });
    expect((await call(client, "coverage_report")).isError).toBe(false);
    await transport.terminateSession();
    await client.close();
  });
});

describe("session isolation", () => {
  it("session ids are random UUIDs; another client's id cannot be guessed, and closing one session leaves others intact", async () => {
    const srv = await startServer(ctx);
    const a = await connect(srv.url);
    const b = await connect(srv.url);
    expect(a.transport.sessionId).not.toBe(b.transport.sessionId);
    expect(a.transport.sessionId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    const guess = a.transport.sessionId!.slice(0, -1) + (a.transport.sessionId!.endsWith("0") ? "1" : "0");
    expect((await raw(srv.port, { method: "POST", headers: { ...MCP_HEADERS, "Mcp-Session-Id": guess }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status).toBe(404);
    await a.transport.terminateSession();
    expect((await call(b.client, "coverage_report")).isError).toBe(false);
    await b.transport.terminateSession();
    await a.client.close();
    await b.client.close();
    await srv.app.close();
  });
});

describe("no secret or internal detail reaches a client", () => {
  it("tool answers, /health and errors carry no credential, data path or stack trace", async () => {
    const srv = await startServer(ctx);
    const { client, transport } = await connect(srv.url);
    const bodies: string[] = [];
    for (const [name, args] of [
      ["coverage_report", {}],
      ["stop_board", { stop_id: "ROD_71802" }],
      ["service_alerts", { stop_id: "ROD_71802" }],
      ["lines_at_stop", { stop_id: "TMB_NOT_A_STOP" }],
      ["plan_journey", { from_stop_id: "nope", to_stop_id: "ROD_71802" }],
    ] as const) {
      const r = await client.callTool({ name, arguments: args });
      bodies.push(JSON.stringify(r));
    }
    bodies.push((await raw(srv.port, { path: "/health" })).body);
    bodies.push((await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: "{" })).body);
    for (const b of bodies) {
      expect(b).not.toContain(SECRET_ID);
      expect(b).not.toContain(SECRET_KEY);
      expect(b).not.toContain(dir);
      expect(b).not.toMatch(/\bat \S+ \((?:\/|file:|node:)[^)]*:\d+:\d+\)|node_modules/); // no stack frame
    }
    await transport.terminateSession();
    await client.close();
    await srv.app.close();
  });

  it("tools cannot change the answer's source credits: attribution comes from the region, not the input", async () => {
    const srv = await startServer(ctx);
    const { client, transport } = await connect(srv.url);
    const r = await call(client, "coverage_report", { attribution: [{ id: "evil", text: "forged" }] } as Record<string, unknown>);
    expect(JSON.stringify(r.s.attribution)).not.toContain("forged");
    await transport.terminateSession();
    await client.close();
    await srv.app.close();
  });
});

describe("honesty over HTTP: live, scheduled, stale and missing data are labelled as on stdio", () => {
  const board = async (c: AppContext) => {
    const srv = await startServer(c);
    const { client, transport } = await connect(srv.url);
    const r = await call(client, "stop_board", { stop_id: "ROD_71802", window_minutes: 60 });
    const alerts = await call(client, "service_alerts", { stop_id: "ROD_71802" });
    await transport.terminateSession();
    await client.close();
    await srv.app.close();
    return { r, alerts };
  };
  const renfe = (s: Structured) => (s.perOperator as Structured[]).find((o) => o.operatorId === "renfe-rodalies")!;

  it("a feed older than its staleness limit is reported stale, never live", async () => {
    const stale = new AppContext({ region: sliceRegion, dataDir: dir, now: () => NOW_MS + 2 * 3600_000, realtime: { fetch: fakeFetch().fetch, env: {} } });
    const { r } = await board(stale);
    expect(renfe(r.s).coverage).not.toBe("live");
    expect(JSON.stringify(renfe(r.s))).toContain("stale-feed");
    expect((r.s.departures as Structured[]).every((d) => d.liveTime === null)).toBe(true);
  });

  it("offline: departures are scheduled-only, and missing alerts are 'unknown', not 'no disruption'", async () => {
    const offline = new AppContext({ region: sliceRegion, dataDir: dir, now: () => NOW_MS, realtime: { offline: true, env: {} } });
    const { r, alerts } = await board(offline);
    expect((r.s.departures as Structured[]).length).toBeGreaterThan(0);
    expect((r.s.departures as Structured[]).every((d) => d.status === "scheduled-only" && d.liveTime === null)).toBe(true);
    expect(alerts.text).toMatch(/unknown, not "no disruption"/);
  });
});

describe("configuration", () => {
  it("defaults: loopback only, anonymous, limits on", () => {
    const c = httpConfigFromEnv({});
    expect(c).toMatchObject({ host: "127.0.0.1", port: 3000, allowedHosts: ["localhost", "127.0.0.1", "[::1]"], authToken: null, rateLimitPerMinute: 120, maxBodyBytes: 262144, refreshIntervalHours: 0 });
  });

  it("refuses a public listen address without an explicit host allowlist, a short token, or malformed values", () => {
    expect(() => httpConfigFromEnv({ TRANSIT_MCP_HTTP_HOST: "0.0.0.0" })).toThrow(ConfigError);
    expect(httpConfigFromEnv({ TRANSIT_MCP_HTTP_HOST: "0.0.0.0", TRANSIT_MCP_HTTP_ALLOWED_HOSTS: "mcp.example.org" }).allowedHosts).toEqual(["mcp.example.org"]);
    expect(() => httpConfigFromEnv({ TRANSIT_MCP_HTTP_AUTH_TOKEN: "short" })).toThrow(/at least 32/);
    expect(() => httpConfigFromEnv({ TRANSIT_MCP_HTTP_PORT: "70000" })).toThrow(ConfigError);
    expect(() => httpConfigFromEnv({ TRANSIT_MCP_HTTP_ALLOWED_HOSTS: "https://x.org/mcp" })).toThrow(ConfigError);
    expect(() => httpConfigFromEnv({ TRANSIT_MCP_HTTP_ALLOWED_ORIGINS: "*" })).toThrow(ConfigError);
    expect(httpConfigFromEnv({ TRANSIT_MCP_HTTP_ALLOWED_ORIGINS: "none" }).allowedOrigins).toEqual([]);
  });

  it("the loopback-only test fetch refuses any other address (the suite stays offline)", async () => {
    await expect(loopbackFetch("https://example.org/")).rejects.toThrow(/Network access is disabled/);
  });
});
