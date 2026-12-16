/**
 * Vialo on Vercel Functions (api/mcp.js): the same HTTP server as the `transit-mcp-http` entry, handed each
 * request instead of listening on a port, and stateless, because consecutive requests may reach different
 * instances. The build ingests the feeds into data/store, which ships inside the function: each deployment
 * is one immutable data snapshot (docs/vercel.md).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { logStartupNotes, runtimeFromEnv } from "./mcp/runtime.js";
import { httpConfigFromEnv } from "./remote/config.js";
import { createHttpServer, type VialoHttpServer } from "./remote/http-server.js";
import { PUBLIC_PATHS } from "./remote/public-api.js";

export type Handler = (req: IncomingMessage, res: ServerResponse) => void;

/**
 * The settings this deployment target fixes or defaults; everything else comes from the environment.
 * Region-specific defaults (which operators' live data stays off) belong to the deployment: api/mcp.js.
 */
export function vercelEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return {
    ...env,
    TRANSIT_MCP_HTTP_STATELESS: "1",
    // Vercel's edge sets X-Forwarded-For to the client address, replacing what the client sent: one trusted hop.
    TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS: env.TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS ?? "1",
    TRANSIT_MCP_HTTP_ALLOWED_HOSTS: [env.TRANSIT_MCP_HTTP_ALLOWED_HOSTS, env.VERCEL_URL, env.VERCEL_BRANCH_URL, env.VERCEL_PROJECT_PRODUCTION_URL]
      .filter((h) => h && h.trim())
      .join(","),
  };
}

const unavailable = JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Server unavailable" }, id: null });

export function createVercelHandler(processEnv: NodeJS.ProcessEnv = process.env): Handler {
  let app: VialoHttpServer | null = null;
  try {
    const t0 = Date.now();
    const env = vercelEnv(processEnv);
    const config = httpConfigFromEnv(env);
    const runtime = runtimeFromEnv(env);
    logStartupNotes(runtime);
    // Open the store and build the services now: the first request does not pay for it, and a bad setting fails here.
    const store = runtime.ctx.hasStore();
    if (store) runtime.ctx.get();
    app = createHttpServer(runtime.ctx, config, { realtimeMode: env.TRANSIT_MCP_OFFLINE === "1" ? "offline" : "online" });
    console.error(`[transit-mcp] vercel instance ready in ${Date.now() - t0} ms (store ${store ? "open" : "missing"})`);
  } catch (e) {
    // Answer 503 rather than crash on every request; the reason goes to the function log only.
    console.error("[transit-mcp] startup failed:", e instanceof Error ? e.message : String(e));
  }
  return (req, res) => {
    // A rewrite may hand over /api/mcp (vercel.json routes /mcp, /health with route=health, and the public
    // JSON paths with route=<path>, keeping their own query parameters).
    const url = new URL(req.url ?? "/", "http://x");
    if (url.pathname === "/api/mcp") {
      const route = url.searchParams.get("route");
      url.searchParams.delete("route");
      const rest = url.searchParams.toString();
      req.url =
        route === "health"
          ? "/health"
          : route && (PUBLIC_PATHS as readonly string[]).includes(`/${route}`)
            ? `/${route}${rest ? `?${rest}` : ""}`
            : "/mcp";
    }
    if (!app) {
      res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(unavailable);
      return;
    }
    app.handle(req, res);
  };
}
