/**
 * Public-beta limits. Claude's connectors reach the server from Anthropic's published outbound ranges, so
 * many users share a few addresses: those addresses get a higher per-address allowance and no per-address
 * session cap, while every session has its own rate limit and the server caps concurrent work. These tests
 * cover normal Claude-like usage (nothing refused) and excessive usage (refused, without hurting others).
 */
import { beforeAll, describe, expect, it } from "vitest";
import { connect as netConnect } from "node:net";
import { AppContext } from "../../src/mcp/context.js";
import { ANTHROPIC_OUTBOUND_CIDRS, ConfigError, httpConfigFromEnv } from "../../src/remote/config.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";
import { call, connect, INIT, MCP_HEADERS, raw, startServer } from "./helpers.js";

const ANTHROPIC = "160.79.104.10"; // inside a published Anthropic outbound range
const ORDINARY = "203.0.113.5"; // documentation address, not shared
let ctx: AppContext;

beforeAll(async () => {
  const { dir } = await buildRenfeFixtureStore();
  ctx = new AppContext({ region: sliceRegion, dataDir: dir, now: () => (RENFE_TU_TS + 30) * 1000, realtime: { fetch: fakeFetch().fetch, env: {} } });
}, 120_000);

/** One Claude-like conversation: initialize, list tools, a few calls. Returns how many steps failed. */
async function conversation(url: URL, from: string): Promise<number> {
  try {
    const c = await connect(url, { "X-Forwarded-For": from });
    await c.client.listTools();
    let failed = 0;
    for (const [name, args] of [["coverage_report", {}], ["resolve_stop", { query: "Sants" }], ["service_alerts", { stop_id: "ROD_71801" }]] as const) {
      const r = await call(c.client, name, args).catch(() => null);
      if (!r) failed++;
    }
    await c.transport.terminateSession().catch(() => {});
    await c.client.close();
    return failed;
  } catch {
    return 1;
  }
}

describe("normal usage behind shared Claude infrastructure", () => {
  it("40 concurrent conversations from one Anthropic address all succeed with the default limits", async () => {
    const srv = await startServer(ctx, { trustProxyHops: 1 });
    const failures = await Promise.all(Array.from({ length: 40 }, () => conversation(srv.url, ANTHROPIC)));
    expect(failures.reduce((a, b) => a + b, 0)).toBe(0);
    await srv.app.close();
  }, 60_000);

  it("the same traffic from one ordinary address is throttled (that is the abuse protection)", async () => {
    const srv = await startServer(ctx, { trustProxyHops: 1 });
    const failures = await Promise.all(Array.from({ length: 40 }, () => conversation(srv.url, ORDINARY)));
    expect(failures.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    await srv.app.close();
  }, 60_000);

  it("shared addresses have no per-address session cap; ordinary addresses keep theirs", async () => {
    const srv = await startServer(ctx, { trustProxyHops: 1, maxSessionsPerClient: 2 });
    const init = (from: string) => raw(srv.port, { method: "POST", headers: { ...MCP_HEADERS, "X-Forwarded-For": from }, body: JSON.stringify(INIT) });
    for (const from of [ANTHROPIC, ANTHROPIC, ANTHROPIC, "153.61.208.1"]) expect((await init(from)).status).toBe(200);
    expect([(await init(ORDINARY)).status, (await init(ORDINARY)).status, (await init(ORDINARY)).status]).toEqual([200, 200, 429]);
    await srv.app.close();
  });
});

describe("excessive usage", () => {
  it("one session over its own limit gets 429; another session from the same shared address keeps working", async () => {
    const srv = await startServer(ctx, { trustProxyHops: 1, sessionRateLimitPerMinute: 5 });
    const noisy = await connect(srv.url, { "X-Forwarded-For": ANTHROPIC });
    const quiet = await connect(srv.url, { "X-Forwarded-For": ANTHROPIC });
    const results = [];
    for (let i = 0; i < 8; i++) results.push(await call(noisy.client, "coverage_report").then(() => "ok", (e: Error) => e.message));
    expect(results.filter((r) => r === "ok").length).toBeLessThan(8);
    expect(results.some((r) => /Too many requests in this session/.test(r))).toBe(true);
    expect((await call(quiet.client, "coverage_report")).isError).toBe(false);
    await srv.app.close();
  });

  it("a shared address over its own allowance is still limited", async () => {
    const srv = await startServer(ctx, { trustProxyHops: 1, sharedRateLimitPerMinute: 3 });
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await raw(srv.port, { path: "/health", headers: { "X-Forwarded-For": ANTHROPIC } })).status);
    expect(statuses).toEqual([200, 200, 200, 429]);
    await srv.app.close();
  });

  it("more concurrent requests than the server cap → 503 with Retry-After, instead of an unbounded queue", async () => {
    const srv = await startServer(ctx, { maxConcurrentRequests: 1 });
    // Hold one request in flight: headers sent, body not finished.
    const sock = netConnect(srv.port, "127.0.0.1", () => sock.write(`POST /mcp HTTP/1.1\r\nHost: localhost\r\nContent-Type: application/json\r\nContent-Length: 1000\r\n\r\n{`));
    await new Promise((r) => setTimeout(r, 100));
    const busy = await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) });
    expect(busy.status).toBe(503);
    expect(busy.headers["retry-after"]).toBe("2");
    sock.destroy();
    await new Promise((r) => setTimeout(r, 100));
    expect((await raw(srv.port, { method: "POST", headers: MCP_HEADERS, body: JSON.stringify(INIT) })).status).toBe(200);
    await srv.app.close();
  });

  it("at the session cap, the least recently used idle session is closed to admit a new one", async () => {
    const srv = await startServer(ctx, { maxSessions: 1 }, { evictIdleMs: 0 });
    const old = await connect(srv.url);
    const fresh = await connect(srv.url); // would be 503 without eviction
    expect(srv.app.sessionCount()).toBe(1);
    expect((await call(fresh.client, "coverage_report")).isError).toBe(false);
    await expect(call(old.client, "coverage_report")).rejects.toThrow(/404|Session not found/);
    await srv.app.close();
  });
});

describe("operator logs", () => {
  it("each tool call is logged with its name, duration and CPU time, never its arguments; a forwarded header without trusted proxies is warned about once", async () => {
    const lines: Array<[string, Record<string, unknown>]> = [];
    const srv = await startServer(ctx, {}, { log: (e, f = {}) => lines.push([e, f]) });
    const c = await connect(srv.url, { "X-Forwarded-For": ANTHROPIC });
    await call(c.client, "resolve_stop", { query: "Sants SECRET-QUERY" });
    await call(c.client, "coverage_report");
    const calls = lines.filter(([e]) => e === "call").map(([, f]) => f);
    expect(calls.map((f) => f.tool)).toEqual(["resolve_stop", "coverage_report"]);
    expect(calls.every((f) => typeof f.ms === "number" && typeof f.cpuMs === "number" && (f.cpuMs as number) >= 0 && typeof f.rssMb === "number" && (f.rssMb as number) > 0 && f.status === 200)).toBe(true);
    expect(JSON.stringify(lines)).not.toContain("SECRET-QUERY");
    expect(lines.filter(([e]) => e === "warning")).toHaveLength(1);
    await srv.app.close();
  });
});

describe("keep-alive behind a reverse proxy", () => {
  it("an idle kept-alive connection still serves a request after the header timeout has passed", async () => {
    const srv = await startServer(ctx, { headersTimeoutMs: 200 }, { connectionsCheckingIntervalMs: 50 });
    const sock = netConnect(srv.port, "127.0.0.1");
    let got = "";
    sock.on("data", (d) => (got += d.toString()));
    const get = "GET /health HTTP/1.1\r\nHost: localhost\r\nConnection: keep-alive\r\n\r\n";
    sock.write(get);
    await new Promise((r) => setTimeout(r, 600)); // idle for 3× the header timeout
    sock.write(get);
    await new Promise((r) => setTimeout(r, 200));
    expect(got.match(/HTTP\/1\.1 200/g)).toHaveLength(2);
    sock.destroy();
    await srv.app.close();
  });
});

describe("limit configuration", () => {
  it("defaults, Anthropic's published ranges, 'none', and invalid ranges", () => {
    const c = httpConfigFromEnv({});
    expect(c).toMatchObject({ rateLimitPerMinute: 120, sharedRateLimitPerMinute: 1200, sessionRateLimitPerMinute: 60, maxConcurrentRequests: 16, maxSessions: 500 });
    expect(c.sharedClientCidrs).toEqual(ANTHROPIC_OUTBOUND_CIDRS);
    expect(httpConfigFromEnv({ TRANSIT_MCP_HTTP_SHARED_CLIENT_CIDRS: "none" }).sharedClientCidrs).toEqual([]);
    expect(httpConfigFromEnv({ TRANSIT_MCP_HTTP_SHARED_CLIENT_CIDRS: "10.0.0.0/8,2001:db8::/32" }).sharedClientCidrs).toEqual(["10.0.0.0/8", "2001:db8::/32"]);
    for (const bad of ["10.0.0.0/33", "example.com/8", "10.0.0.0", "10.0.0.0/8/1"]) {
      expect(() => httpConfigFromEnv({ TRANSIT_MCP_HTTP_SHARED_CLIENT_CIDRS: bad })).toThrow(ConfigError);
    }
  });
});
