/**
 * The two real entry points, as processes: the stdio server (src/index.ts, unchanged behaviour) and the
 * Streamable HTTP server (src/http.ts) start from the same environment, list the same 10 tools with the
 * same schemas, answer the same call the same way, and exit cleanly. A bad HTTP config exits 2.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { connect } from "./helpers.js";

// An empty data dir: both entries must start and answer honestly ("no static data") without a store.
const env = { PATH: process.env.PATH ?? "", TRANSIT_MCP_OFFLINE: "1", TRANSIT_MCP_DATA_DIR: mkdtempSync(join(tmpdir(), "vialo-entry-")) };
const children: ChildProcess[] = [];
afterAll(() => children.forEach((c) => c.kill("SIGKILL")));

function startHttp(extra: Record<string, string> = {}): { child: ChildProcess; ready: Promise<string>; exit: Promise<number | null>; stderr: () => string } {
  const child = spawn(process.execPath, ["--import", "tsx", resolve("src/http.ts")], { env: { ...env, TRANSIT_MCP_HTTP_PORT: "0", ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  children.push(child);
  let err = "";
  let out = "";
  child.stdout!.on("data", (d) => (out += d));
  const ready = new Promise<string>((ok, fail) => {
    child.stderr!.on("data", (d) => {
      err += d;
      const m = /ready: Streamable HTTP on ([\d.]+):(\d+)\/mcp/.exec(err);
      if (m) ok(`http://127.0.0.1:${m[2]}/mcp`);
    });
    child.on("close", () => fail(new Error(`exited before ready: ${err}`)));
  });
  const exit = new Promise<number | null>((done) => child.on("close", (code) => done(code)));
  return { child, ready, exit, stderr: () => err + out };
}

describe("entry points", () => {
  it("stdio and HTTP expose the same 10 tools and the same answer; both shut down cleanly", async () => {
    const stdio = new Client({ name: "entry-test", version: "1" });
    const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", resolve("src/index.ts")], env, stderr: "pipe" });
    await stdio.connect(transport);
    const http = startHttp();
    const remote = await connect(new URL(await http.ready));

    const [a, b] = await Promise.all([stdio.listTools(), remote.client.listTools()]);
    expect(a.tools).toHaveLength(10);
    expect(b.tools).toEqual(a.tools);
    const [ra, rb] = await Promise.all([
      stdio.callTool({ name: "coverage_report", arguments: {} }),
      remote.client.callTool({ name: "coverage_report", arguments: {} }),
    ]);
    expect(rb).toEqual(ra);

    await stdio.close();
    await remote.transport.terminateSession();
    await remote.client.close();
    http.child.kill("SIGTERM");
    expect(await http.exit).toBe(0);
    expect(http.stderr()).toContain("SIGTERM: shutting down");
    expect(http.stderr()).not.toMatch(/^\{/m); // nothing JSON-RPC-like leaked to the logs
  }, 60_000);

  it("the HTTP entry refuses an unsafe configuration with exit code 2", async () => {
    const http = startHttp({ TRANSIT_MCP_HTTP_HOST: "0.0.0.0" }); // public bind without a host allowlist
    http.ready.catch(() => {});
    expect(await http.exit).toBe(2);
    expect(http.stderr()).toMatch(/TRANSIT_MCP_HTTP_ALLOWED_HOSTS/);
  }, 30_000);
});
