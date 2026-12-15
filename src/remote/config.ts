/**
 * Configuration of the remote (Streamable HTTP) server, from the environment. Every value has a safe
 * default except the public host name, which must be given when the server listens on a non-loopback
 * address (DNS rebinding protection: the Host header is checked against it).
 */
import { isIP } from "node:net";

export interface HttpConfig {
  host: string;
  port: number;
  /** Host header names accepted (lower case, no port). ["*"] disables the check. */
  allowedHosts: string[];
  /** Origin header values accepted (lower case, exact). A request without Origin is not affected. */
  allowedOrigins: string[];
  /** Reverse proxies in front of the server whose X-Forwarded-For entries are trusted (0: use the socket address). */
  trustProxyHops: number;
  /** Requests per minute per client address (token bucket of the same size); 0 disables. */
  rateLimitPerMinute: number;
  /**
   * Address ranges known to carry many users' traffic (by default Anthropic's published outbound ranges,
   * which Claude's connectors use). An address there identifies the infrastructure, not a user: it gets
   * `sharedRateLimitPerMinute` and no per-address session cap; per-session limits still apply.
   */
  sharedClientCidrs: string[];
  sharedRateLimitPerMinute: number;
  /** Requests per minute per MCP session; 0 disables. */
  sessionRateLimitPerMinute: number;
  /** POST requests being handled at once, server-wide; above it: 503. */
  maxConcurrentRequests: number;
  maxBodyBytes: number;
  maxSessions: number;
  maxSessionsPerClient: number;
  sessionIdleMs: number;
  /** Optional shared secret: when set, /mcp requires `Authorization: Bearer <token>`. */
  authToken: string | null;
  headersTimeoutMs: number;
  requestTimeoutMs: number;
  /** Scheduled re-ingest interval; 0 disables. */
  refreshIntervalHours: number;
  /** Run an ingest at startup when no store exists yet. */
  ingestOnStart: boolean;
  /** /health reports "degraded" when the static store is older than this. */
  storeMaxAgeHours: number;
  /**
   * No MCP sessions: every POST gets its own server and transport (the SDK's stateless mode), GET and
   * DELETE answer 405. For hosts that may route consecutive requests to different instances (serverless).
   */
  stateless: boolean;
}

export class ConfigError extends Error {
  override name = "ConfigError";
}

/**
 * Anthropic's outbound ranges for MCP connectors, as published at
 * https://platform.claude.com/docs/en/api/ip-addresses (read 2026-12-14). Check that page when deploying.
 */
export const ANTHROPIC_OUTBOUND_CIDRS = ["160.79.104.0/21", "153.61.208.0/20"];

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
/** Claude's web origins; harmless if Claude's servers send no Origin header (connector requests come from Anthropic's cloud). */
export const DEFAULT_ALLOWED_ORIGINS = ["https://claude.ai", "https://claude.com"];

function int(env: NodeJS.ProcessEnv, name: string, def: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return def;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new ConfigError(`${name} must be an integer from ${min} to ${max} (got "${raw}")`);
  return n;
}

function list(raw: string | undefined): string[] | null {
  if (raw === undefined || raw.trim() === "") return null;
  return raw
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function isLoopback(host: string): boolean {
  return host === "localhost" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
}

export function httpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): HttpConfig {
  const host = env.TRANSIT_MCP_HTTP_HOST?.trim() || "127.0.0.1";
  const hosts = list(env.TRANSIT_MCP_HTTP_ALLOWED_HOSTS);
  if (!hosts && !isLoopback(host)) {
    throw new ConfigError(
      `TRANSIT_MCP_HTTP_ALLOWED_HOSTS is required when listening on ${host}: set it to the public host name(s) clients use (e.g. mcp.example.org), comma-separated.`,
    );
  }
  for (const h of hosts ?? []) {
    if (h !== "*" && !/^(\[[0-9a-f:]+\]|[a-z0-9.-]+)$/.test(h)) throw new ConfigError(`TRANSIT_MCP_HTTP_ALLOWED_HOSTS: "${h}" is not a host name (no scheme, port or path)`);
  }
  const origins = list(env.TRANSIT_MCP_HTTP_ALLOWED_ORIGINS);
  for (const o of origins ?? []) {
    if (o !== "none" && !/^https?:\/\/[a-z0-9.-]+(:\d+)?$/.test(o)) throw new ConfigError(`TRANSIT_MCP_HTTP_ALLOWED_ORIGINS: "${o}" is not an origin (scheme://host[:port])`);
  }
  const cidrs = list(env.TRANSIT_MCP_HTTP_SHARED_CLIENT_CIDRS);
  for (const c of cidrs ?? []) {
    const [net, bits, extra] = c.split("/");
    const v = isIP(net ?? "");
    const max = v === 6 ? 128 : 32;
    if (c !== "none" && (!v || extra !== undefined || !/^\d+$/.test(bits ?? "") || Number(bits) > max)) {
      throw new ConfigError(`TRANSIT_MCP_HTTP_SHARED_CLIENT_CIDRS: "${c}" is not an address range (e.g. 160.79.104.0/21)`);
    }
  }
  const token = env.TRANSIT_MCP_HTTP_AUTH_TOKEN?.trim() || null;
  if (token !== null && token.length < 32) throw new ConfigError("TRANSIT_MCP_HTTP_AUTH_TOKEN must be at least 32 characters (e.g. `openssl rand -hex 32`)");
  return {
    host,
    port: int(env, "TRANSIT_MCP_HTTP_PORT", 3000, 0, 65535),
    allowedHosts: hosts ?? LOOPBACK_HOSTS,
    allowedOrigins: origins ? origins.filter((o) => o !== "none") : DEFAULT_ALLOWED_ORIGINS,
    trustProxyHops: int(env, "TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS", 0, 0, 5),
    rateLimitPerMinute: int(env, "TRANSIT_MCP_HTTP_RATE_LIMIT_PER_MINUTE", 120, 0, 100_000),
    sharedClientCidrs: cidrs ? cidrs.filter((c) => c !== "none") : ANTHROPIC_OUTBOUND_CIDRS,
    sharedRateLimitPerMinute: int(env, "TRANSIT_MCP_HTTP_SHARED_RATE_LIMIT_PER_MINUTE", 1200, 0, 1_000_000),
    sessionRateLimitPerMinute: int(env, "TRANSIT_MCP_HTTP_SESSION_RATE_LIMIT_PER_MINUTE", 60, 0, 100_000),
    maxConcurrentRequests: int(env, "TRANSIT_MCP_HTTP_MAX_CONCURRENT_REQUESTS", 16, 1, 10_000),
    maxBodyBytes: int(env, "TRANSIT_MCP_HTTP_MAX_BODY_BYTES", 256 * 1024, 1024, 16 * 1024 * 1024),
    maxSessions: int(env, "TRANSIT_MCP_HTTP_MAX_SESSIONS", 500, 1, 100_000),
    maxSessionsPerClient: int(env, "TRANSIT_MCP_HTTP_MAX_SESSIONS_PER_CLIENT", 20, 1, 100_000),
    sessionIdleMs: int(env, "TRANSIT_MCP_HTTP_SESSION_IDLE_MINUTES", 30, 1, 24 * 60) * 60_000,
    authToken: token,
    headersTimeoutMs: int(env, "TRANSIT_MCP_HTTP_HEADERS_TIMEOUT_MS", 15_000, 100, 120_000),
    requestTimeoutMs: int(env, "TRANSIT_MCP_HTTP_REQUEST_TIMEOUT_MS", 30_000, 100, 300_000),
    refreshIntervalHours: int(env, "TRANSIT_MCP_REFRESH_INTERVAL_HOURS", 0, 0, 24 * 30),
    ingestOnStart: env.TRANSIT_MCP_INGEST_ON_START === "1",
    storeMaxAgeHours: int(env, "TRANSIT_MCP_STORE_MAX_AGE_HOURS", 72, 1, 24 * 365),
    stateless: env.TRANSIT_MCP_HTTP_STATELESS === "1",
  };
}
