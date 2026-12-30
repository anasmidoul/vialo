/**
 * Vialo's remote transport: MCP Streamable HTTP (the SDK's StreamableHTTPServerTransport) on node:http.
 *
 *   POST/GET/DELETE /mcp   the MCP endpoint (stateful sessions, Mcp-Session-Id header; or, with
 *                          config.stateless, POST only: one server and transport per request)
 *   GET /health            operational status (health.ts), separate from the protocol
 *
 * One AppContext (store, real-time caches, fare engine) is shared by every session; each session gets
 * its own McpServer from the same createServer() the stdio entry uses, so both transports expose the
 * same ten tools with the same schemas, attribution and store leasing.
 *
 * Checks before a request reaches the SDK, in order: Host header (DNS rebinding protection, port-
 * agnostic like the SDK's hostHeaderValidation middleware), Origin (allowlist; requests without one,
 * e.g. from Claude's servers, pass), per-client rate limit, optional bearer token, method, body size
 * and JSON. Errors are JSON-RPC shaped and generic: no stack traces, paths or configuration.
 */
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer as createHttp, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { BlockList, isIP, type AddressInfo } from "node:net";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import type { ToolContext } from "../mcp/context.js";
import { createServer as createMcpServer } from "../mcp/server.js";
import type { HttpConfig } from "./config.js";
import { health } from "./health.js";
import { clientAddress, RateLimiter } from "./rate-limit.js";
import type { RefreshScheduler } from "./refresh.js";

export const MCP_PATH = "/mcp";
export const HEALTH_PATH = "/health";

interface Session {
  transport: StreamableHTTPServerTransport;
  server: McpServer;
  client: string;
  lastSeen: number;
}

export interface HttpServerOptions {
  realtimeMode?: "online" | "offline" | "replay";
  refresh?: RefreshScheduler | null;
  /** node:http connection-timeout check interval (tests shorten it; default 30 s). */
  connectionsCheckingIntervalMs?: number;
  /** How long close() waits for in-flight POSTs before closing sessions (default 10 s). */
  shutdownGraceMs?: number;
  /** At the session cap, the least recently used session is closed if idle at least this long (default 60 s). */
  evictIdleMs?: number;
  log?: (event: string, fields?: Record<string, unknown>) => void;
}

export interface VialoHttpServer {
  readonly http: Server;
  /** The request listener, for hosts that hand over requests themselves (a serverless function). */
  readonly handle: (req: IncomingMessage, res: ServerResponse) => void;
  listen(): Promise<AddressInfo>;
  close(): Promise<void>;
  sessionCount(): number;
}

const rpcError = (code: number, message: string) => ({ jsonrpc: "2.0", error: { code, message }, id: null });

function send(res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

/** Host header → host name without port, lower case ("[::1]:3000" → "[::1]"). */
function hostName(raw: string | undefined): string | null {
  if (!raw) return null;
  const h = raw.trim().toLowerCase();
  if (h.startsWith("[")) {
    const end = h.indexOf("]");
    return end > 0 ? h.slice(0, end + 1) : null;
  }
  return h.split(":")[0] || null;
}

function digest(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

/** Read the body up to `max` bytes. null: too large (the caller answers 413 and closes the connection). */
function readBody(req: IncomingMessage, max: number): Promise<Buffer | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let done = false;
    req.on("data", (c: Buffer) => {
      if (done) return;
      size += c.length;
      if (size > max) {
        done = true;
        req.pause();
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!done) resolve(Buffer.concat(chunks));
    });
    req.on("error", (e) => {
      if (!done) reject(e);
    });
  });
}

export function createHttpServer(ctx: ToolContext, config: HttpConfig, opts: HttpServerOptions = {}): VialoHttpServer {
  const log =
    opts.log ??
    ((event: string, fields: Record<string, unknown> = {}) => console.error(`[transit-mcp] http ${event}${Object.keys(fields).length ? " " + JSON.stringify(fields) : ""}`));
  const sessions = new Map<string, Session>();
  const limiter = new RateLimiter(config.rateLimitPerMinute);
  const sharedLimiter = new RateLimiter(config.sharedRateLimitPerMinute);
  const sessionLimiter = new RateLimiter(config.sessionRateLimitPerMinute);
  const shared = addressRanges(config.sharedClientCidrs);
  let warnedForwarded = false;
  const tokenDigest = config.authToken ? digest(`Bearer ${config.authToken}`) : null;
  let inFlight = 0;
  let closing = false;

  const listener = (req: IncomingMessage, res: ServerResponse): void => {
    // Counted from arrival, so close() also waits for a POST that is still reading its body.
    const counted = req.method === "POST";
    if (counted) inFlight++;
    handle(req, res)
      .catch((e: unknown) => {
        log("error", { message: e instanceof Error ? e.message : String(e) });
        send(res, 500, rpcError(-32603, "Internal server error"));
      })
      .finally(() => {
        if (counted) inFlight--;
      });
  };
  const http = createHttp(
    {
      headersTimeout: config.headersTimeoutMs,
      requestTimeout: config.requestTimeoutMs,
      connectionsCheckingInterval: opts.connectionsCheckingIntervalMs ?? 30_000,
    },
    listener,
  );
  // Longer than a reverse proxy's idle upstream timeout (nginx 60 s, the Caddy example 60 s): the proxy, not
  // this server, must close an idle kept-alive connection, or a request sent on it as it closes gets a 502.
  http.keepAliveTimeout = 75_000;

  async function closeSession(id: string, reason: string): Promise<void> {
    const s = sessions.get(id);
    if (!s) return;
    sessions.delete(id);
    log("session-closed", { reason, active: sessions.size });
    await s.server.close().catch(() => {});
  }

  /** At the session cap: close the least recently used session if it has been idle long enough. */
  async function evictForNewSession(): Promise<boolean> {
    let oldest: [string, Session] | null = null;
    for (const e of sessions) if (!oldest || e[1].lastSeen < oldest[1].lastSeen) oldest = e;
    if (!oldest || Date.now() - oldest[1].lastSeen < (opts.evictIdleMs ?? 60_000)) return false;
    await closeSession(oldest[0], "evicted");
    return true;
  }

  function sweepIdle(): void {
    const cutoff = Date.now() - config.sessionIdleMs;
    for (const [id, s] of sessions) if (s.lastSeen < cutoff) void closeSession(id, "idle");
  }
  const sweeper = setInterval(sweepIdle, Math.min(60_000, Math.max(1_000, config.sessionIdleMs / 2)));
  sweeper.unref();

  function corsHeaders(origin: string | undefined): Record<string, string> {
    if (!origin) return {};
    return {
      "Access-Control-Allow-Origin": origin,
      Vary: "Origin",
      "Access-Control-Expose-Headers": "Mcp-Session-Id",
    };
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    const path = (req.url ?? "/").split("?")[0];

    // DNS rebinding protection: only the configured host names are served.
    const host = hostName(req.headers.host);
    if (!config.allowedHosts.includes("*") && (!host || !config.allowedHosts.includes(host))) {
      log("rejected", { reason: "host" });
      return send(res, 403, rpcError(-32000, "Forbidden: host not allowed"));
    }
    const origin = req.headers.origin?.toLowerCase();
    if (origin !== undefined && !config.allowedOrigins.includes(origin)) {
      log("rejected", { reason: "origin", origin: origin.slice(0, 100) });
      return send(res, 403, rpcError(-32000, "Forbidden: origin not allowed"));
    }
    const cors = corsHeaders(origin);
    for (const [k, v] of Object.entries(cors)) res.setHeader(k, v);

    if (config.trustProxyHops === 0 && req.headers["x-forwarded-for"] !== undefined && !warnedForwarded) {
      warnedForwarded = true;
      log("warning", { message: "requests carry X-Forwarded-For but TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS=0: every client counts as the proxy's address" });
    }
    const client = clientAddress(req, config.trustProxyHops);
    const isShared = inRanges(shared, client);
    const allowed = (isShared ? sharedLimiter : limiter).take(client);
    if (!allowed.ok) {
      log("rejected", { reason: "rate", client, shared: isShared });
      return send(res, 429, rpcError(-32000, "Too many requests"), { "Retry-After": String(allowed.retryAfterS) });
    }

    if (path === HEALTH_PATH) {
      if (req.method !== "GET" && req.method !== "HEAD") return send(res, 405, rpcError(-32000, "Method not allowed"), { Allow: "GET, HEAD" });
      const h = health({
        ctx,
        realtimeMode: opts.realtimeMode ?? "online",
        refresh: opts.refresh?.status() ?? null,
        sessions: { active: sessions.size, max: config.maxSessions },
        storeMaxAgeHours: config.storeMaxAgeHours,
      });
      const status = h.status === "unavailable" ? 503 : 200;
      if (req.method === "HEAD") {
        res.writeHead(status);
        res.end();
        return;
      }
      return send(res, status, h);
    }
    if (path !== MCP_PATH) return send(res, 404, rpcError(-32000, "Not found"));

    if (req.method === "OPTIONS") {
      // CORS preflight, only for an allowed Origin (checked above).
      if (!origin) return send(res, 405, rpcError(-32000, "Method not allowed"), { Allow: "GET, POST, DELETE" });
      res.writeHead(204, {
        "Access-Control-Allow-Methods": "GET, POST, DELETE",
        "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
        "Access-Control-Max-Age": "600",
      });
      res.end();
      return;
    }
    if (tokenDigest) {
      const given = req.headers.authorization ?? "";
      if (!timingSafeEqual(digest(given), tokenDigest)) {
        return send(res, 401, rpcError(-32001, "Unauthorized"), { "WWW-Authenticate": 'Bearer realm="vialo"' });
      }
    }
    if (config.stateless ? req.method !== "POST" : req.method !== "POST" && req.method !== "GET" && req.method !== "DELETE") {
      const allow = config.stateless ? "POST" : "GET, POST, DELETE";
      return send(res, 405, rpcError(-32000, "Method not allowed"), { Allow: allow });
    }
    if (closing) return send(res, 503, rpcError(-32000, "Server is shutting down"), { Connection: "close" });
    // inFlight already counts this request: fail fast instead of queueing behind a full event loop.
    if (req.method === "POST" && inFlight > config.maxConcurrentRequests) {
      log("rejected", { reason: "busy", inFlight });
      return send(res, 503, rpcError(-32000, "Server busy; try again shortly"), { "Retry-After": "2" });
    }

    let body: unknown;
    if (req.method === "POST") {
      const declared = Number(req.headers["content-length"]);
      if (Number.isFinite(declared) && declared > config.maxBodyBytes) {
        return send(res, 413, rpcError(-32000, "Request body too large"), { Connection: "close" });
      }
      const raw = await readBody(req, config.maxBodyBytes);
      if (raw === null) return send(res, 413, rpcError(-32000, "Request body too large"), { Connection: "close" });
      try {
        body = JSON.parse(raw.toString("utf8"));
      } catch {
        return send(res, 400, rpcError(-32700, "Parse error: invalid JSON"));
      }
      // One message per request (MCP dropped batches in 2025-06-18): a batch would run many tools for one request, unlogged and past the rate limit.
      if (Array.isArray(body) && body.length > 1) return send(res, 400, rpcError(-32600, "Invalid Request: send one JSON-RPC message per request"));
      if (Array.isArray(body) && body.length === 1) body = body[0]; // so that its call is logged like any other
    }

    if (config.stateless) {
      // No session to find: a fresh server answers this one request (tools keep no per-session state).
      const server = createMcpServer(ctx);
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
      res.on("close", () => void server.close().catch(() => {}));
      await server.connect(transport);
      const tool = toolName(body);
      const t0 = Date.now();
      const c0 = process.cpuUsage();
      await transport.handleRequest(req, res, body);
      if (tool) log("call", { tool, ms: Date.now() - t0, cpuMs: cpuMsSince(c0), rssMb: rssMb(), status: res.statusCode });
      return;
    }

    const sessionId = req.headers["mcp-session-id"];
    if (typeof sessionId === "string") {
      const s = sessions.get(sessionId);
      if (!s) return send(res, 404, rpcError(-32001, "Session not found"));
      const perSession = sessionLimiter.take(sessionId);
      if (!perSession.ok) {
        log("rejected", { reason: "session-rate", client });
        return send(res, 429, rpcError(-32000, "Too many requests in this session"), { "Retry-After": String(perSession.retryAfterS) });
      }
      s.lastSeen = Date.now();
      const tool = toolName(body);
      const t0 = Date.now();
      const c0 = process.cpuUsage();
      await s.transport.handleRequest(req, res, body);
      if (tool) log("call", { tool, ms: Date.now() - t0, cpuMs: cpuMsSince(c0), rssMb: rssMb(), status: res.statusCode });
      return;
    }

    const initializing = Array.isArray(body) ? body.some((m) => isInitializeRequest(m)) : isInitializeRequest(body);
    if (req.method !== "POST" || !initializing) {
      return send(res, 400, rpcError(-32000, "Bad Request: no valid session ID provided"));
    }
    sweepIdle();
    if (sessions.size >= config.maxSessions && !(await evictForNewSession())) {
      log("rejected", { reason: "max-sessions", active: sessions.size });
      return send(res, 503, rpcError(-32000, "Too many sessions; try again later"), { "Retry-After": "30" });
    }
    let own = 0;
    for (const s of sessions.values()) if (s.client === client) own++;
    if (!isShared && own >= config.maxSessionsPerClient) {
      log("rejected", { reason: "client-sessions", client });
      return send(res, 429, rpcError(-32000, "Too many sessions from this client"), { "Retry-After": "60" });
    }

    const server = createMcpServer(ctx);
    const transport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id) => {
        sessions.set(id, { transport, server, client, lastSeen: Date.now() });
        log("session-opened", { active: sessions.size });
      },
    });
    transport.onclose = () => {
      const id = transport.sessionId;
      if (id && sessions.delete(id)) log("session-closed", { reason: "transport", active: sessions.size });
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
    // An initialize that failed (bad protocol version, invalid params) opened no session: free it.
    if (!transport.sessionId || !sessions.has(transport.sessionId)) await server.close().catch(() => {});
  }

  return {
    http,
    handle: listener,
    listen: () =>
      new Promise((resolve, reject) => {
        http.once("error", reject);
        http.listen(config.port, config.host, () => {
          http.off("error", reject);
          resolve(http.address() as AddressInfo);
        });
      }),
    async close() {
      if (closing) return;
      closing = true;
      clearInterval(sweeper);
      const closed = new Promise<void>((resolve) => http.close(() => resolve()));
      // Let in-flight tool calls answer, then end every session (this also ends open GET streams).
      const deadline = Date.now() + (opts.shutdownGraceMs ?? 10_000);
      while (inFlight > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
      await Promise.all([...sessions.keys()].map((id) => closeSession(id, "shutdown")));
      http.closeIdleConnections();
      const force = setTimeout(() => http.closeAllConnections(), 2_000);
      force.unref();
      await closed;
      clearTimeout(force);
    },
    sessionCount: () => sessions.size,
  };
}

/** Resident memory of the process, in MB (the instance's real memory use, e.g. with several regions' stores open). */
export function rssMb(): number {
  return Math.round(process.memoryUsage.rss() / 1048576);
}

/** Process CPU time since `c0`, in ms: the call's own cost when calls do not overlap, an upper bound when they do. */
function cpuMsSince(c0: NodeJS.CpuUsage): number {
  const d = process.cpuUsage(c0);
  return Math.round((d.user + d.system) / 1000);
}

/** Tool name of a tools/call request, for the call log (never its arguments). */
function toolName(body: unknown): string | null {
  const m = body as { method?: unknown; params?: { name?: unknown } } | null;
  if (!m || typeof m !== "object" || m.method !== "tools/call") return null;
  const name = m.params?.name;
  return typeof name === "string" && /^[a-z_]{1,40}$/.test(name) ? name : "other";
}

function addressRanges(cidrs: string[]): BlockList {
  const list = new BlockList();
  for (const c of cidrs) {
    const [net, bits] = c.split("/") as [string, string];
    list.addSubnet(net, Number(bits), isIP(net) === 6 ? "ipv6" : "ipv4");
  }
  return list;
}

function inRanges(list: BlockList, address: string): boolean {
  const a = address.startsWith("::ffff:") && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
  const v = isIP(a);
  return v !== 0 && list.check(a, v === 6 ? "ipv6" : "ipv4");
}
