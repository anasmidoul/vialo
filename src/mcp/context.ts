/**
 * Application context: wires region config, the static store (hot-swappable on daily refresh),
 * the real-time service and the fare engine. Services that hold a store reference are rebuilt
 * when the store version changes, so a long-running session picks up a refreshed feed without
 * downtime. No background polling: refresh is checked lazily, at most once per interval, when a
 * tool is called.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { RegionConfig } from "../config/types.js";
import { FareEngine } from "../fares/index.js";
import { RealtimeService, type RealtimeServiceOptions } from "../realtime/service.js";
import { StoreManager } from "../store/index.js";
import type { StaticStore } from "../store/types.js";
import { UserFacingError } from "../core/types.js";
import { validateRegion } from "../regions/index.js";

export interface AppContextOptions {
  region: RegionConfig;
  dataDir: string;
  realtime?: RealtimeServiceOptions;
  /** Epoch ms clock (injectable for fixture transcripts). */
  now?: () => number;
  /** How often to re-check current.json for a refreshed store (ms). */
  refreshCheckIntervalMs?: number;
  /**
   * Longest a tool call may hold its store lease (ms). Default DEFAULT_MAX_LEASE_MS. See runLeased
   * for the trade-off.
   */
  maxLeaseMs?: number;
}

/**
 * Default lease cap: 2 × the MCP SDK's default request timeout (60 s). A call still running after
 * that has already been abandoned by a client using the default timeout.
 */
export const DEFAULT_MAX_LEASE_MS = 120_000;

export interface LeaseOptions {
  /** The MCP request's cancellation signal (RequestHandlerExtra.signal): releases the lease on abort. */
  signal?: AbortSignal;
}

export interface Services {
  store: StaticStore;
  storeVersion: string;
  realtime: RealtimeService;
  fares: FareEngine | null;
  region: RegionConfig;
  now: () => number;
}

/**
 * What tools, the MCP server and /health use: one region's AppContext, or a RegionRouter (router.ts) that
 * answers each call from the region the call names (several regions in one process).
 */
export interface ToolContext {
  readonly region: RegionConfig;
  readonly now: () => number;
  /** Every served region's name, for "outside the area this server covers" messages; absent: region.name. */
  readonly coverageName?: string;
  hasStore(): boolean;
  get(): Services;
  runLeased<T>(fn: () => Promise<T> | T, opts?: LeaseOptions): Promise<T>;
  use<T>(fn: (s: Services) => Promise<T> | T): Promise<T>;
}

export class AppContext implements ToolContext {
  readonly region: RegionConfig;
  readonly now: () => number;
  private readonly manager: StoreManager;
  private readonly opts: AppContextOptions;
  private services: Services | null = null;
  private lastRefreshCheck = 0;
  /** Services leased for the tool call running in this async scope (see runLeased). */
  private readonly leased = new AsyncLocalStorage<Services>();

  constructor(opts: AppContextOptions) {
    this.opts = opts;
    validateRegion(opts.region); // regions handed in directly (tests, embedders) get the same checks as registered ones
    this.region = opts.region;
    this.now = opts.now ?? (() => Date.now());
    this.manager = new StoreManager(opts.region.id, opts.dataDir, { stopNameVocabulary: opts.region.stopNameVocabulary ?? null });
  }

  /** True if a static store has been built for this region. */
  hasStore(): boolean {
    try {
      this.manager.open();
      return true;
    } catch {
      return false;
    }
  }

  /**
   * Services for the current store version. Inside runLeased()/use() it returns the services
   * leased for that call, so a concurrent refresh can never close the store mid-request.
   * Throws a UserFacingError (an honest "no static data" answer) if no store has been ingested.
   */
  get(): Services {
    return this.leased.getStore() ?? this.current();
  }

  private noStaticData(): UserFacingError {
    return new UserFacingError(
      "no-static-data",
      `No static timetable data has been ingested for region '${this.region.id}'. Run \`npm run ingest\` first. ` +
        "No timetable, fare or journey answers can be given without it.",
    );
  }

  /** Lazily check for a refreshed store (at most once per interval) and return current services. */
  private current(): Services {
    const t = Date.now();
    if (!this.services || t - this.lastRefreshCheck > (this.opts.refreshCheckIntervalMs ?? 60_000)) {
      this.lastRefreshCheck = t;
      if (this.services) {
        // A failed refresh must not take down a working store: keep serving the current one.
        try {
          this.manager.refreshIfChanged();
        } catch (e) {
          console.error(`[transit-mcp] store refresh for '${this.region.id}' failed; still serving ${this.services.storeVersion}:`, e);
        }
      } else {
        try {
          this.manager.open();
        } catch {
          throw this.noStaticData();
        }
      }
    }
    const version = this.manager.currentVersion;
    if (version === null) throw this.noStaticData();
    if (!this.services || this.services.storeVersion !== version) {
      const store = this.manager.current;
      const fares = this.region.fares ? new FareEngine(store.fareTables(), this.region.fares) : null;
      const realtime = new RealtimeService(this.region, store, { now: this.now, ...this.opts.realtime });
      this.services = { store, storeVersion: version, realtime, fares, region: this.region, now: this.now };
    }
    return this.services;
  }

  /**
   * Run fn holding a store lease: every ctx.get() inside fn (including after awaits) returns the
   * same leased services, and the leased store stays open until fn settles even if a refresh
   * swaps in a new version meanwhile. With no store ingested, fn runs unleased (its own get()
   * then answers "no static data").
   *
   * The lease is also released, before fn settles, when (a) the request's `signal` aborts (the
   * client cancelled: nobody will read the answer) or (b) it has been held for maxLeaseMs. Without
   * this, a handler that never settles would pin a retired store (file handle, page cache, mmap)
   * forever. Trade-off: a call that is merely slow and outlives the cap, AND overlaps a refresh, may
   * see its retired store closed and fail with "not open" instead of answering late. The cap
   * (default 2 × the default MCP request timeout) is far above any normal call (journey planning
   * ≈0.3 s), so only calls already given up on by the client are affected. Releasing never closes
   * the CURRENT store: a store is closed only once it is retired and has no other leases.
   */
  async runLeased<T>(fn: () => Promise<T> | T, opts: LeaseOptions = {}): Promise<T> {
    if (this.leased.getStore()) return fn();
    let services: Services;
    try {
      services = this.current();
    } catch (e) {
      if (e instanceof UserFacingError) return fn();
      throw e;
    }
    // current() just synchronised manager.current with `services`; lease that same store.
    const lease = this.manager.acquire();
    const maxMs = this.opts.maxLeaseMs ?? DEFAULT_MAX_LEASE_MS;
    const timer = setTimeout(() => {
      console.error(`[transit-mcp] a tool call held its store lease for over ${maxMs} ms; lease released (the store may be closed if it was retired).`);
      lease.release();
    }, maxMs);
    timer.unref?.();
    const onAbort = () => lease.release();
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) lease.release();
    try {
      return await this.leased.run(services, fn);
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      lease.release(); // idempotent
    }
  }

  /** Run fn with leased services (see runLeased). */
  async use<T>(fn: (s: Services) => Promise<T> | T): Promise<T> {
    return this.runLeased(() => fn(this.get()));
  }
}
