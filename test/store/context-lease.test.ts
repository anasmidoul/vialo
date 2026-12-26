/**
 * Review cycles 1–2: a store refresh must never close the store under an in-flight tool
 * call, and a failed refresh must keep serving the working store.
 */
import { cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it, vi } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { pointerPath } from "../../src/store/layout.js";
import type { StoreManager } from "../../src/store/store-manager.js";
import { SLICE_DIR } from "../helpers/store-fixture.js";

const region: RegionConfig = {
  ...catalonia,
  id: "lease-test",
  fares: null,
  staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "renfe-cercanias"),
  // validateRegion rejects credits that name a feed the region does not have.
  attribution: catalonia.attribution?.filter((a) => a.staticFeedIds.every((f) => f === "renfe-cercanias")),
};

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "tmcp-lease-"));
  const feedDir = join(dir, "feed");
  cpSync(join(SLICE_DIR, "renfe-cercanias"), feedDir, { recursive: true });
  const ingest = () => ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { "renfe-cercanias": feedDir } });
  let n = 0;
  /** Change the feed content and re-ingest → a new store version; current.json switches. */
  const reingest = async () => {
    writeFileSync(join(feedDir, "transfers.txt"), `from_stop_id,to_stop_id,transfer_type,min_transfer_time\n${"\n".repeat(++n)}`);
    return ingest();
  };
  const first = await ingest();
  return { dir, first, reingest };
}

interface Schema {
  type?: string;
  enum?: unknown[];
  minimum?: number;
  minItems?: number;
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
}
/** Smallest value that passes the tool's input schema: required properties only. */
function minimalArgs(s: Schema): unknown {
  if (s.enum) return s.enum[0];
  switch (s.type) {
    case "object":
      return Object.fromEntries((s.required ?? []).map((k) => [k, minimalArgs(s.properties?.[k] ?? {})]));
    case "array":
      return Array.from({ length: s.minItems ?? 0 }, () => minimalArgs(s.items ?? {}));
    case "integer":
    case "number":
      return s.minimum ?? 1;
    case "boolean":
      return false;
    default:
      return "ROD_71801";
  }
}

describe("AppContext store leases", () => {
  it("reproduces the race: an unleased services handle is closed by a concurrent refresh", async () => {
    const { dir, reingest } = await setup();
    const ctx = new AppContext({ region, dataDir: dir, refreshCheckIntervalMs: 0 });
    const a = ctx.get(); // call A, unleased (pre-fix behaviour of every tool)
    await reingest();
    ctx.get(); // call B refreshes → A's store has no lease and is closed
    expect(() => a.store.getStop("ROD_71801")).toThrow(/not open/);
  });

  it("a leased call keeps its store (and its services) across a refresh and awaits", async () => {
    const { dir, first, reingest } = await setup();
    const ctx = new AppContext({ region, dataDir: dir, refreshCheckIntervalMs: 0 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    // call A: leased, suspended at an await (like buildOverlay)
    const callA = ctx.runLeased(async () => {
      const a = ctx.get();
      expect(a.storeVersion).toBe(first.storeVersion);
      await gate;
      expect(ctx.get()).toBe(a); // still A's leased services after the await
      return a.store.getStop("ROD_71801")?.name;
    });
    await new Promise((r) => setTimeout(r, 5));
    // meanwhile: re-ingest, and call B (outside A's scope) refreshes to the new version
    const second = (await reingest()).storeVersion;
    expect(ctx.get().storeVersion).toBe(second);
    release();
    const result = await callA;
    expect(result).toBe("Barcelona-Sants");
    expect(ctx.get().storeVersion).toBe(second);
    // nested use() inside a lease reuses it
    await ctx.use(async (s) => expect(s.storeVersion).toBe(second));
  });

  it("every MCP tool handler but transport_card's runs inside exactly one store lease (all tools from listTools)", async () => {
    const { dir } = await setup();
    const ctx = new AppContext({ region, dataDir: dir, realtime: { env: {}, offline: true } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reach the private manager
    const manager = (ctx as any).manager as StoreManager;
    const acquire = vi.spyOn(manager, "acquire");
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    const client = new Client({ name: "t", version: "0" });
    await client.connect(b);
    const { tools } = await client.listTools();
    expect(tools.length).toBeGreaterThanOrEqual(10);
    for (const t of tools) {
      acquire.mockClear();
      const args = minimalArgs(t.inputSchema as Schema) as Record<string, unknown>;
      const r = await client.callTool({ name: t.name, arguments: args });
      // An error RESULT is fine (minimal args); a protocol-level validation error would mean the
      // handler never ran, which callTool surfaces as a thrown error instead.
      expect(r.content, t.name).toBeDefined();
      if (t.name === "transport_card") {
        expect(acquire, "transport_card reads no store").not.toHaveBeenCalled();
        continue;
      }
      expect(acquire, `${t.name}: leases taken`).toHaveBeenCalledTimes(1);
      // ...and released: the current handle has no outstanding refs once the call returns.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- reach the private handle
      expect((manager as any).currentHandle.refs, `${t.name}: lease released`).toBe(0);
    }
    // no store → still an honest structured answer, not a protocol error
    const empty = new AppContext({ region, dataDir: mkdtempSync(join(tmpdir(), "tmcp-empty-")) });
    const [c, d] = InMemoryTransport.createLinkedPair();
    await createServer(empty).connect(c);
    const client2 = new Client({ name: "t", version: "0" });
    await client2.connect(d);
    const e = await client2.callTool({ name: "resolve_stop", arguments: { query: "x" } });
    expect((e.structuredContent as { error: { code: string } }).error.code).toBe("no-static-data");
  });

  it("a handler that never settles releases its lease after maxLeaseMs, so the retired store is closed", async () => {
    const { dir, reingest } = await setup();
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const ctx = new AppContext({ region, dataDir: dir, refreshCheckIntervalMs: 0, maxLeaseMs: 150 });
    // Fake only the lease timer clock, so a slow re-ingest on a loaded machine cannot race the cap.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      let held!: ReturnType<AppContext["get"]>;
      void ctx.runLeased(async () => {
        held = ctx.get();
        await new Promise(() => {}); // never settles
      });
      await new Promise((r) => setImmediate(r));
      await reingest();
      ctx.get(); // refresh: the held store is retired but still leased
      vi.advanceTimersByTime(149);
      expect(held.store.getStop("ROD_71801")).toBeDefined(); // a slow call under the cap keeps its store
      vi.advanceTimersByTime(1);
      expect(() => held.store.getStop("ROD_71801")).toThrow(/not open/);
    } finally {
      vi.useRealTimers();
    }
    expect(String(err.mock.calls.at(-1)?.[0])).toMatch(/held its store lease for over 150 ms/);
    err.mockRestore();
  });

  it("a cancelled request (aborted signal) releases its lease; the current store is never closed", async () => {
    const { dir, reingest } = await setup();
    const ctx = new AppContext({ region, dataDir: dir, refreshCheckIntervalMs: 0 });
    const ac = new AbortController();
    let held!: ReturnType<AppContext["get"]>;
    void ctx.runLeased(
      async () => {
        held = ctx.get();
        await new Promise(() => {});
      },
      { signal: ac.signal },
    );
    await new Promise((r) => setTimeout(r, 5));
    // Abort while the store is still current: releasing must not close it.
    ac.abort();
    expect(held.store.getStop("ROD_71801")).toBeDefined();
    await reingest();
    ctx.get(); // refresh: the old store is retired with no lease → closed
    expect(() => held.store.getStop("ROD_71801")).toThrow(/not open/);
    expect(ctx.get().store.getStop("ROD_71801")).toBeDefined();
  });

  it("a failed refresh keeps serving the working store (not 'no static data')", async () => {
    const { dir, first } = await setup();
    const ctx = new AppContext({ region, dataDir: dir, refreshCheckIntervalMs: 0 });
    expect(ctx.get().storeVersion).toBe(first.storeVersion);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    writeFileSync(pointerPath(dir, region.id), "{ not json");
    const s = ctx.get();
    expect(s.storeVersion).toBe(first.storeVersion);
    expect(s.store.getStop("ROD_71801")).toBeDefined();
    expect(err).toHaveBeenCalled();
    expect(String(err.mock.calls[0]![0])).toMatch(/refresh .* failed/);
    err.mockRestore();
  });
});
