/**
 * Remote-transport test helpers: a real node:http server on a free loopback port, and the SDK's own
 * Streamable HTTP client (the same client code other MCP hosts use).
 */
import { request } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { AppContext } from "../../src/mcp/context.js";
import { httpConfigFromEnv, type HttpConfig } from "../../src/remote/config.js";
import { createHttpServer, type HttpServerOptions, type VialoHttpServer } from "../../src/remote/http-server.js";

/** fetch that reaches this machine's loopback only (test/setup/no-network.ts); the global fetch stays blocked. */
export const loopbackFetch = (globalThis as Record<symbol, unknown>)[Symbol.for("vialo.test.loopbackFetch")] as typeof fetch;

export interface Running {
  app: VialoHttpServer;
  base: string;
  url: URL;
  port: number;
}

export async function startServer(ctx: AppContext, overrides: Partial<HttpConfig> = {}, opts: HttpServerOptions = {}): Promise<Running> {
  const config = { ...httpConfigFromEnv({}), port: 0, ...overrides };
  const app = createHttpServer(ctx, config, { log: () => {}, ...opts });
  const addr = await app.listen();
  const base = `http://127.0.0.1:${addr.port}`;
  return { app, base, url: new URL(`${base}/mcp`), port: addr.port };
}

export async function connect(url: URL, headers: Record<string, string> = {}): Promise<{ client: Client; transport: StreamableHTTPClientTransport }> {
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers }, fetch: loopbackFetch });
  const client = new Client({ name: "vialo-test", version: "0" });
  await client.connect(transport);
  return { client, transport };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests read untyped structured tool output
export type Structured = Record<string, any>;

export async function call(client: Client, name: string, args: Record<string, unknown> = {}) {
  const r = await client.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text?: string }>).find((x) => x.type === "text")?.text ?? "";
  return { isError: !!r.isError, s: r.structuredContent as Structured, text };
}

export const INIT = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "raw", version: "0" } },
};

export const MCP_HEADERS = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };

/** A raw request with full control over headers (fetch cannot set Host). */
export function raw(
  port: number,
  opts: { method?: string; path?: string; headers?: Record<string, string>; body?: string | Buffer },
): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, method: opts.method ?? "GET", path: opts.path ?? "/mcp", headers: opts.headers ?? {} }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (d: string) => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    if (opts.body !== undefined) req.write(opts.body);
    req.end();
  });
}
