/**
 * Scheduled re-ingest for a long-running server. Each run is a child process (`node dist/src/ingest.js
 * --prune`), so the ingest's memory peak and CPU-bound parsing never block the server's event loop.
 * The child builds a new store version and switches current.json atomically; the server picks it up
 * on its next tool call (AppContext's lazy refresh check), and in-flight calls keep their leased store.
 *
 * Runs never overlap: a run requested while one is going is skipped, and the ingest lock
 * (store/layout.ts) also keeps out a manual `npm run ingest` on the same data dir (exit 75: "busy").
 * The status is safe to publish on /health: times, outcome and store version only, never output text.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { EXIT_INGEST_BUSY } from "../store/layout.js";

export type RefreshOutcome = "ok" | "failed" | "busy" | "timeout";

export interface RefreshRun {
  startedAt: string;
  finishedAt: string;
  outcome: RefreshOutcome;
  /** Store version the run built or reused (outcome "ok" only). */
  storeVersion: string | null;
}

export interface RefreshStatus {
  enabled: boolean;
  intervalHours: number | null;
  running: boolean;
  lastRun: RefreshRun | null;
  lastSuccessAt: string | null;
  nextRunAt: string | null;
}

export interface RefreshOptions {
  /** 0: no schedule (runOnce() still works, e.g. for the first ingest at startup). */
  intervalMs: number;
  /** Command and arguments of one run. Default: this build's ingest CLI with --prune. */
  command?: { file: string; args: string[] };
  dataDir: string;
  regionId: string;
  /** Kill a run that takes longer than this (default 45 min). */
  timeoutMs?: number;
  now?: () => number;
  log?: (msg: string) => void;
}

/** The ingest CLI next to this module: dist/src/ingest.js when built, src/ingest.ts under tsx. */
export function defaultIngestCommand(dataDir: string, regionId: string): { file: string; args: string[] } {
  const args = ["--region", regionId, "--data-dir", dataDir, "--prune"];
  const js = fileURLToPath(new URL("../ingest.js", import.meta.url));
  if (existsSync(js)) return { file: process.execPath, args: [js, ...args] };
  const ts = fileURLToPath(new URL("../ingest.ts", import.meta.url));
  return { file: process.execPath, args: ["--import", "tsx", ts, ...args] };
}

const MAX_CAPTURE = 64 * 1024;

export class RefreshScheduler {
  private timer: NodeJS.Timeout | null = null;
  private child: ChildProcess | null = null;
  private current: Promise<RefreshRun> | null = null;
  private lastRun: RefreshRun | null = null;
  private lastSuccessAt: string | null = null;
  private nextRunAt: number | null = null;
  private stopped = false;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;

  constructor(private readonly opts: RefreshOptions) {
    this.now = opts.now ?? (() => Date.now());
    this.log = opts.log ?? ((m) => console.error(`[transit-mcp] refresh: ${m}`));
  }

  /** Start the schedule; with runNow, the first run starts immediately (e.g. no store yet). */
  start({ runNow = false }: { runNow?: boolean } = {}): void {
    if (runNow) void this.runOnce();
    this.schedule();
  }

  private schedule(): void {
    if (this.stopped || this.opts.intervalMs <= 0) return;
    this.nextRunAt = this.now() + this.opts.intervalMs;
    this.timer = setTimeout(() => {
      void this.runOnce().finally(() => this.schedule());
    }, this.opts.intervalMs);
    this.timer.unref();
  }

  /** Run one ingest now, or return the run already in progress (runs never overlap). */
  runOnce(): Promise<RefreshRun> {
    if (this.current) return this.current;
    const run = this.execute().finally(() => {
      this.current = null;
    });
    this.current = run;
    return run;
  }

  private execute(): Promise<RefreshRun> {
    const startedAt = new Date(this.now()).toISOString();
    const { file, args } = this.opts.command ?? defaultIngestCommand(this.opts.dataDir, this.opts.regionId);
    this.log(`starting ingest of region '${this.opts.regionId}'`);
    return new Promise<RefreshRun>((resolveRun) => {
      let stdout = "";
      let timedOut = false;
      const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
      this.child = child;
      child.stdout!.setEncoding("utf8").on("data", (d: string) => {
        if (stdout.length < MAX_CAPTURE) stdout += d;
      });
      // Progress lines go to the server's log (stderr), never to a client.
      child.stderr!.setEncoding("utf8").on("data", (d: string) => {
        for (const line of d.split("\n")) if (line.trim()) console.error(`[transit-mcp] ingest: ${line.slice(0, 500)}`);
      });
      const timeout = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
      }, this.opts.timeoutMs ?? 45 * 60_000);
      timeout.unref();
      const finish = (code: number | null, error?: Error) => {
        clearTimeout(timeout);
        this.child = null;
        let storeVersion: string | null = null;
        try {
          const parsed = JSON.parse(stdout) as { storeVersion?: unknown };
          if (typeof parsed.storeVersion === "string") storeVersion = parsed.storeVersion;
        } catch {
          // no JSON summary: the run failed
        }
        const outcome: RefreshOutcome = timedOut ? "timeout" : code === 0 && storeVersion ? "ok" : code === EXIT_INGEST_BUSY ? "busy" : "failed";
        const run: RefreshRun = { startedAt, finishedAt: new Date(this.now()).toISOString(), outcome, storeVersion: outcome === "ok" ? storeVersion : null };
        this.lastRun = run;
        if (outcome === "ok") this.lastSuccessAt = run.finishedAt;
        this.log(`ingest ${outcome}${storeVersion && outcome === "ok" ? ` (store ${storeVersion})` : ""}${error ? `: ${error.message}` : code !== null && outcome !== "ok" ? ` (exit ${code})` : ""}`);
        resolveRun(run);
      };
      child.once("error", (e) => finish(null, e));
      child.once("close", (code) => finish(code));
    });
  }

  status(): RefreshStatus {
    const enabled = this.opts.intervalMs > 0;
    return {
      enabled,
      intervalHours: enabled ? this.opts.intervalMs / 3_600_000 : null,
      running: this.current !== null,
      lastRun: this.lastRun,
      lastSuccessAt: this.lastSuccessAt,
      nextRunAt: enabled && this.nextRunAt !== null && !this.stopped ? new Date(this.nextRunAt).toISOString() : null,
    };
  }

  /** Stop the schedule and ask a running ingest to stop (the next ingest removes its partial build). */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const running = this.current;
    if (running) {
      this.child?.kill("SIGTERM");
      await running;
    }
  }
}
