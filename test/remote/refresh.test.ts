/**
 * Data lifecycle of a long-running server: the ingest lock (no overlapping ingests), the refresh
 * scheduler (child process, outcomes, no overlap, timeout), and a store refresh while HTTP clients are
 * querying: every call answers, calls after the switch see the new store, /health follows it.
 */
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { health } from "../../src/remote/health.js";
import { RefreshScheduler } from "../../src/remote/refresh.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { acquireIngestLock, EXIT_INGEST_BUSY, IngestBusyError, readPointer, regionStoreDir } from "../../src/store/layout.js";
import { DEMO_FEED_DIR, demoRegion } from "../helpers/demo-region.js";
import { call, connect, loopbackFetch, startServer, type Structured } from "./helpers.js";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `vialo-${p}-`));
const node = (code: string) => ({ file: process.execPath, args: ["-e", code] });

describe("ingest lock", () => {
  it("a second ingest of the same data dir fails with IngestBusyError while the first runs; then the lock is released", async () => {
    const dataDir = tmp("lock");
    const first = ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR } });
    await expect(ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR } })).rejects.toThrow(IngestBusyError);
    await first;
    expect(existsSync(join(regionStoreDir(dataDir, demoRegion.id), "ingest.lock"))).toBe(false);
    await expect(ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR } })).resolves.toMatchObject({ reused: true });
  });

  it("a stale lock (its process is gone) is taken over; a failed ingest releases the lock", async () => {
    const dataDir = tmp("stale");
    const lock = join(regionStoreDir(dataDir, demoRegion.id), "ingest.lock");
    acquireIngestLock(dataDir, demoRegion.id); // never released, as if the process had been killed
    writeFileSync(lock, JSON.stringify({ pid: 2 ** 22 + 12_345, startedAt: new Date().toISOString() }));
    await ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR } });
    await expect(ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: join(dataDir, "missing") } })).rejects.toThrow();
    expect(existsSync(lock)).toBe(false);
  });

  it("a lock held by a live process for too long is treated as stale", () => {
    const dataDir = tmp("old");
    const release = acquireIngestLock(dataDir, "r");
    expect(() => acquireIngestLock(dataDir, "r")).toThrow(IngestBusyError);
    const lock = join(regionStoreDir(dataDir, "r"), "ingest.lock");
    writeFileSync(lock, JSON.stringify({ pid: process.pid, startedAt: new Date(Date.now() - 7 * 3600_000).toISOString() }));
    expect(() => acquireIngestLock(dataDir, "r")()).not.toThrow();
    release();
  });

  it("an interrupted build's temp file is removed by the next ingest", async () => {
    const dataDir = tmp("partial");
    const r = await ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR } });
    const stray = `${r.dbPath}.building-424242`;
    writeFileSync(stray, "partial");
    await ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR }, force: true });
    expect(existsSync(stray)).toBe(false);
  });

  it("--prune keeps only the newest download of each feed, and never touches files put there by hand", async () => {
    const dataDir = tmp("downloads");
    const feedDir = join(dataDir, "downloads", "demo");
    for (const stamp of ["20261201T030000Z", "20261212T030000Z", "20261214T030000Z"]) {
      mkdirSync(join(feedDir, stamp), { recursive: true });
      writeFileSync(join(feedDir, stamp, "feed.zip"), "x");
    }
    writeFileSync(join(feedDir, "manual.zip"), "x");
    await ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR }, prune: true });
    expect(readdirSync(feedDir).sort()).toEqual(["20261214T030000Z", "manual.zip"]);
  });

  it("the ingest CLI exits 75 (busy) without touching anything when the lock is held", async () => {
    const dataDir = tmp("cli");
    const release = acquireIngestLock(dataDir, "catalonia");
    const code = await new Promise<number | null>((done) => {
      const child = spawn(process.execPath, ["--import", "tsx", resolve("src/ingest.ts"), "--region", "catalonia", "--data-dir", dataDir, "--offline"], { stdio: "ignore" });
      child.on("close", done);
    });
    release();
    expect(code).toBe(EXIT_INGEST_BUSY);
    expect(readPointer(dataDir, "catalonia")).toBeNull();
  }, 60_000);
});

describe("refresh scheduler", () => {
  const sched = (command: { file: string; args: string[] }, extra: Partial<ConstructorParameters<typeof RefreshScheduler>[0]> = {}) =>
    new RefreshScheduler({ intervalMs: 0, dataDir: "/unused", regionId: "r", command, log: () => {}, ...extra });

  it("a run that prints the ingest summary is 'ok' with its store version", async () => {
    const s = sched(node("console.log(JSON.stringify({ storeVersion: 'abc123def456' }))"));
    const run = await s.runOnce();
    expect(run).toMatchObject({ outcome: "ok", storeVersion: "abc123def456" });
    expect(s.status()).toMatchObject({ enabled: false, running: false, lastSuccessAt: run.finishedAt });
  });

  it("failed, busy (exit 75) and timed-out runs are reported as such, with no output text", async () => {
    expect((await sched(node("console.error('/secret/path'); process.exit(3)")).runOnce()).outcome).toBe("failed");
    expect((await sched(node(`process.exit(${EXIT_INGEST_BUSY})`)).runOnce()).outcome).toBe("busy");
    const slow = sched(node("setTimeout(() => {}, 10000)"), { timeoutMs: 200 });
    expect((await slow.runOnce()).outcome).toBe("timeout");
    expect(JSON.stringify(slow.status())).not.toContain("secret");
  });

  it("runs never overlap: a run requested during another returns that same run", async () => {
    const s = sched(node("setTimeout(() => console.log(JSON.stringify({ storeVersion: 'aaaaaa' })), 300)"));
    const a = s.runOnce();
    const b = s.runOnce();
    expect(b).toBe(a);
    expect(s.status().running).toBe(true);
    await a;
    expect(s.status().running).toBe(false);
  });

  it("runs on its interval and stops cleanly", async () => {
    const s = sched(node("console.log(JSON.stringify({ storeVersion: 'bbbbbb' }))"), { intervalMs: 150 });
    s.start();
    expect(s.status()).toMatchObject({ enabled: true, nextRunAt: expect.any(String) });
    await new Promise((r) => setTimeout(r, 700));
    expect(s.status().lastRun?.outcome).toBe("ok");
    await s.stop();
    expect(s.status().nextRunAt).toBeNull();
  });

  it("/health turns 'degraded' after a failed refresh, and 'unavailable' with no store", async () => {
    const dataDir = tmp("health");
    const ctx = new AppContext({ region: demoRegion, dataDir, realtime: { offline: true, env: {} } });
    const base = { ctx, realtimeMode: "offline" as const, sessions: { active: 0, max: 1 }, storeMaxAgeHours: 72 };
    expect(health({ ...base, refresh: null }).status).toBe("unavailable");
    await ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: DEMO_FEED_DIR } });
    const fresh = new AppContext({ region: demoRegion, dataDir, now: () => Date.parse("2027-03-15T12:00:00Z"), realtime: { offline: true, env: {} } });
    const failed = sched(node("process.exit(1)"));
    await failed.runOnce();
    const h = health({ ...base, ctx: fresh, refresh: failed.status(), storeMaxAgeHours: 24 * 365 * 5 });
    expect(h.status).toBe("degraded");
    expect(h.problems).toContain("last scheduled refresh: failed");
  });
});

describe("store refresh under live HTTP traffic", () => {
  it("every call answers while a new store version is ingested and switched; later calls and /health see it", async () => {
    const dataDir = tmp("swap");
    const feedA = join(tmp("feedA"), "feed");
    cpSync(DEMO_FEED_DIR, feedA, { recursive: true });
    const v1 = (await ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: feedA } })).storeVersion;
    const ctx = new AppContext({ region: demoRegion, dataDir, refreshCheckIntervalMs: 0, now: () => Date.parse("2027-03-15T09:00:00Z"), realtime: { offline: true, env: {} } });
    const srv = await startServer(ctx, { rateLimitPerMinute: 100_000, sessionRateLimitPerMinute: 0 });
    const clients = await Promise.all([connect(srv.url), connect(srv.url), connect(srv.url)]);

    const seen = new Set<string>();
    let failures = 0;
    let calls = 0;
    let stop = false;
    const load = clients.map(async ({ client }) => {
      while (!stop) {
        const [cov, board] = await Promise.all([call(client, "coverage_report"), call(client, "stop_board", { stop_id: "PAR" })]);
        calls += 2;
        if (cov.isError || board.isError) failures++;
        seen.add((cov.s as Structured).staticProvenance.storeVersion);
      }
    });

    const feedB = join(tmp("feedB"), "feed");
    cpSync(DEMO_FEED_DIR, feedB, { recursive: true });
    const stops = join(feedB, "stops.txt");
    writeFileSync(stops, readFileSync(stops, "utf8").replace("Rio Square", "Rio Square (renamed)"));
    await new Promise((r) => setTimeout(r, 150));
    const v2 = (await ingestRegion({ region: demoRegion, dataDir, offline: true, feedOverrides: { demo: feedB }, prune: true })).storeVersion;
    expect(v2).not.toBe(v1);
    await new Promise((r) => setTimeout(r, 300));
    stop = true;
    await Promise.all(load);

    expect(failures).toBe(0);
    expect(calls).toBeGreaterThan(10);
    expect([...seen]).toEqual(expect.arrayContaining([v1, v2]));
    const after = await call(clients[0]!.client, "coverage_report");
    expect(after.s.staticProvenance.storeVersion).toBe(v2);
    const h = (await (await loopbackFetch(`${srv.base}/health`)).json()) as Structured;
    expect(h.store.version).toBe(v2);

    await Promise.all(clients.map(async (c) => (await c.transport.terminateSession(), c.client.close())));
    await srv.app.close();
  }, 120_000);
});
