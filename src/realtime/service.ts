/**
 * RealtimeService — the one entry point for live data. Every answer is an RtSnapshot with coverage
 * (live | scheduled-only | no-data), a reason, and provenance (operator, feed, fetchedAt, the
 * feed's own timestamp, age, fromCache). Cached answers keep their ORIGINAL fetchedAt and feed
 * timestamp; only the age is recomputed.
 */
import type { OperatorConfig, RealtimeFeedConfig, RealtimeFeedKind, RegionConfig } from "../config/types.js";
import type { RealtimeOverlay } from "../core/overlay.js";
import { toLocal } from "../core/time.js";
import { UserFacingError, type Coverage, type CoverageNote, type RealtimeProvenance, type StaticProvenance } from "../core/types.js";
import type { StaticStore } from "../store/types.js";
import { getAdapter, type AdapterOutcome } from "./adapters/index.js";
import type { AdapterContext, RealtimeAdapter } from "./adapters/types.js";
import { baselineFileFor, baselineFor, describeBaseline } from "./baseline.js";
import { TtlCache } from "./cache.js";
import { DEFAULT_MAX_BYTES, DEFAULT_TIMEOUT_MS, resolveAuth, type FetchLike } from "./http.js";
import {
  normalizeAlerts,
  normalizeStopArrivals,
  normalizeStructuredAlerts,
  normalizeTripUpdates,
  normalizeVehiclePositions,
  type Normalized,
} from "./normalize.js";
import { buildOverlayFromSnapshots, freshness, withDelayDoubts, withTrainTwins } from "./overlay.js";
import { TrainService } from "../trains/service.js";
import { EntityResolver, StructuredScopeResolver } from "./resolver.js";
import { operatorOf } from "../regions/operator-of.js";
import { staticHorizonFor } from "../store/horizon.js";
import type {
  FeedCapability,
  OperatorRealtimeStatus,
  ResolutionStats,
  RtAlert,
  RtSnapshot,
  RtStopArrival,
  RtTripUpdate,
  RtVehiclePosition,
} from "./types.js";

export interface RealtimeServiceOptions {
  fetch?: FetchLike;
  env?: Record<string, string | undefined>;
  /** Epoch ms. */
  now?: () => number;
  offline?: boolean;
  /** Operators whose live feeds are never fetched (default: TRANSIT_MCP_REALTIME_DISABLED_OPERATORS, comma-separated ids). */
  disabledOperators?: string[];
  timeoutMs?: number;
  maxBytes?: number;
}

interface CachedCore {
  items: unknown[];
  stats: ResolutionStats | null;
  fetchedAtMs: number;
  feedTimestamp: number | null;
  sourceUrl: string;
  sourceQualifier: string | null;
  /** Stop arrivals: the response shape was verified against a real keyed response. */
  verifiedLive: boolean;
  corrections: string[];
}

interface Failure {
  failure: true;
  reason: string;
  detail: string;
  sourceUrl: string | null;
  atMs: number;
}

const DEFAULT_MIN_RESOLUTION_RATE = 0.9;
/** Failures are cached briefly so an outage does not cost a full timeout on every call. */
export const FAILURE_TTL_SECONDS = 15;
/** A feed timestamp this far ahead of our fetch time means one of the two clocks is wrong. */
export const CLOCK_SKEW_TOLERANCE_S = 60;
/** Feeds with updateIntervalSeconds: never refetched sooner than this after a fetch. */
export const MIN_REFRESH_SECONDS = 5;
/** Time between a version's header timestamp and the file being served (Renfe, 2026-12-19: at most 4 s). */
export const PUBLISH_MARGIN_SECONDS = 5;

/**
 * How long, from `nowMs`, to keep a payload fetched at `fetchedAtMs` whose header says `feedTimestamp`. Counted from
 * the fetch, not from now: a payload reused from the shared raw cache expires when it would have anyway. Without a
 * known update interval: ttlSeconds after the fetch. With one: when the next version is due (+ margin), between
 * MIN_REFRESH_SECONDS and ttlSeconds after the fetch. A version already two intervals old means the source is late or
 * stopped: plain ttlSeconds, so a stalled feed is never polled faster than before. ≤ 0: not cached.
 */
export function cacheSeconds(
  feed: Pick<RealtimeFeedConfig, "ttlSeconds" | "updateIntervalSeconds">,
  feedTimestamp: number | null,
  fetchedAtMs: number,
  nowMs: number = fetchedAtMs,
): number {
  const every = feed.updateIntervalSeconds;
  const fetchedS = fetchedAtMs / 1000;
  let keep = feed.ttlSeconds;
  if (every && feedTimestamp !== null && fetchedS - feedTimestamp < 2 * every) {
    keep = Math.min(feed.ttlSeconds, Math.max(MIN_REFRESH_SECONDS, feedTimestamp + every + PUBLISH_MARGIN_SECONDS - fetchedS));
  }
  return fetchedS + keep - nowMs / 1000;
}

const KINDS: RealtimeFeedKind[] = ["trip-updates", "alerts", "vehicle-positions", "stop-arrivals"];

const iso = (ms: number) => new Date(ms).toISOString();
const pct = (r: number | null) => (r === null ? "n/a" : `${(r * 100).toFixed(1)}%`);
const payloadTimestamp = (o: Extract<AdapterOutcome, { ok: true }>): number | null => (o.kind === "gtfs-rt" ? o.feed.timestamp : o.feedTimestamp);

export class RealtimeService {
  private readonly fetchImpl: FetchLike;
  private readonly env: Record<string, string | undefined>;
  private readonly now: () => number;
  private readonly offline: boolean;
  private readonly disabled: Set<string>;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly cache: TtlCache<CachedCore>;
  private readonly inflight: TtlCache<CachedCore | Failure>;
  /**
   * Raw payloads by source (adapter, kind, transport, auth, stop): several operators reading one national feed
   * (Renfe's Cercanías feed, read by each núcleo's operator within its scope) fetch and decode it once.
   */
  private readonly raw: TtlCache<AdapterOutcome>;
  private readonly failures: TtlCache<Failure>;
  /** Per snapshot key: the last trip-updates / vehicle-positions snapshot that had entries in scope (see snapshot()). */
  private readonly lastWithTrips = new Map<string, CachedCore>();

  constructor(
    private readonly region: RegionConfig,
    private readonly store: StaticStore,
    opts: RealtimeServiceOptions = {},
  ) {
    this.fetchImpl = opts.fetch ?? ((...args: Parameters<FetchLike>) => fetch(...args));
    this.env = opts.env ?? process.env;
    this.now = opts.now ?? (() => Date.now());
    this.offline = opts.offline ?? this.env.TRANSIT_MCP_OFFLINE === "1";
    const disabled = opts.disabledOperators ?? (this.env.TRANSIT_MCP_REALTIME_DISABLED_OPERATORS ?? "").split(",");
    this.disabled = new Set(disabled.map((s) => s.trim()).filter((s) => s.length > 0));
    // Fail closed: a misspelt id would otherwise leave that operator's live data switched on.
    for (const id of this.disabled) {
      if (!region.operators.some((o) => o.id === id)) {
        throw new Error(`TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: unknown operator '${id}'. Known: ${region.operators.map((o) => o.id).join(", ")}`);
      }
    }
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES;
    this.cache = new TtlCache<CachedCore>(this.now);
    this.inflight = new TtlCache<CachedCore | Failure>(this.now);
    this.raw = new TtlCache<AdapterOutcome>(this.now);
    this.failures = new TtlCache<Failure>(this.now);
  }

  tripUpdates(operatorId: string): Promise<RtSnapshot<RtTripUpdate>> {
    return this.snapshot<RtTripUpdate>(operatorId, "trip-updates");
  }

  /**
   * Alerts of one feed: `feedId` names one of the operator's alert feeds (an operator may have several,
   * e.g. metro and bus, each gated on its own — see relevantAlertFeeds); without it, the first.
   */
  alerts(operatorId: string, feedId?: string): Promise<RtSnapshot<RtAlert>> {
    return this.snapshot<RtAlert>(operatorId, "alerts", undefined, undefined, feedId);
  }

  vehiclePositions(operatorId: string): Promise<RtSnapshot<RtVehiclePosition>> {
    return this.snapshot<RtVehiclePosition>(operatorId, "vehicle-positions");
  }

  /**
   * Stop-level arrivals for a stop code. With `stopId` (the static stop the code was read from), the
   * operator's stop-arrivals feed whose `stopIdPrefixes` cover that stop answers (e.g. metro vs bus);
   * without it, the operator's first stop-arrivals feed.
   */
  stopArrivals(operatorId: string, stopCode: string, stopId?: string): Promise<RtSnapshot<RtStopArrival>> {
    return this.snapshot<RtStopArrival>(operatorId, "stop-arrivals", String(stopCode).trim(), stopId);
  }

  /** Router overlay from resolved, LIVE TripUpdates of the given operators (default: every operator with a TripUpdates feed). */
  async buildOverlay(operatorIds?: string[]): Promise<RealtimeOverlay> {
    const ids =
      operatorIds ?? this.region.operators.filter((o) => this.feedFor(o, "trip-updates") !== undefined).map((o) => o.id);
    const snaps = await Promise.all([...new Set(ids)].map((id) => this.tripUpdates(id)));
    const overlay = withTrainTwins(buildOverlayFromSnapshots(snaps, freshness(this.region, Math.floor(this.now() / 1000))), this.store, this.region);
    // The delays train_status rejects are rejected here too (one rule for boards, journeys and train_status).
    return this.region.trains ? withDelayDoubts(overlay, await new TrainService(this.region, this.store, this, this.now).delayDoubts()) : overlay;
  }

  operatorStatus(operatorId: string): OperatorRealtimeStatus {
    const op = this.operator(operatorId);
    const capabilities = {} as OperatorRealtimeStatus["capabilities"];
    const feeds: OperatorRealtimeStatus["feeds"] = [];
    for (const kind of KINDS) {
      const kindFeeds = this.feedsFor(op, kind);
      if (kindFeeds.length === 0) {
        capabilities[kind] = "none";
        continue;
      }
      for (const [i, feed] of kindFeeds.entries()) {
      const auth = resolveAuth(feed.auth, this.env);
      const adapter = getAdapter(feed.adapter);
      let cap: FeedCapability = "available";
      if (!adapter || adapter.unverified || feed.transport.kind === "unverified") cap = "unverified";
      if (auth.missing.length > 0 && feed.transport.kind !== "unverified") cap = "requires-credentials";
      if ((this.offline || this.disabled.has(op.id)) && feed.transport.kind !== "unverified") cap = "offline";
      // Several feeds of one kind (e.g. metro + bus arrivals): "available" if any is.
      if (i === 0 || cap === "available") capabilities[kind] = cap;
      feeds.push({
        feedId: feed.id,
        kind,
        adapter: feed.adapter,
        source: this.sourceLabel(feed, adapter?.unverified ? "unverified" : null),
        credentials: auth.envVars.length === 0 ? "not-required" : auth.missing.length > 0 ? "missing" : "present",
        credentialEnvVars: auth.envVars,
        ...(feed.auth.kind === "login" ? { credentialSets: feed.auth.sets.map((s) => s.map((x) => x.envVar)) } : {}),
      });
      }
    }
    const baseline = baselineFor(this.region, op.id);
    const mode = this.mode(op);
    const anyLive = Object.values(capabilities).some((c) => c === "available");
    const anyNetwork = Object.values(capabilities).some((c) => c === "offline");
    const needsCreds = Object.values(capabilities).some((c) => c === "requires-credentials");
    const headline =
      mode === "offline" && anyNetwork && !this.offline
        ? `${op.name}: live data is DISABLED on this server — live sources exist but nothing is fetched; every answer is scheduled-only.`
        : mode === "offline" && anyNetwork
        ? `${op.name}: OFFLINE mode — live sources exist but nothing is fetched; every answer is scheduled-only.`
        : mode === "replay" && anyLive
          ? `${op.name}: REPLAY mode — "live" answers come from recorded snapshots, not current data.`
          : anyLive && Object.values(capabilities).some((c) => c === "requires-credentials" || c === "unverified")
            ? mixedHeadline(op.name, capabilities)
            : anyLive
            ? `${op.name}: live data available.`
            : needsCreds
              ? `${op.name}: live sources exist but need credentials this server does not have; answers are scheduled-only.`
              : `${op.name}: no verified live data source.`;
    const summary = [headline, op.noRealtimeReason ?? "", this.baselineText(op)]
      .filter((s) => s.length > 0)
      .join(" ");
    return {
      operatorId: op.id,
      name: op.name,
      capabilities,
      feeds,
      resolutionStrategy: op.resolution?.strategy ?? null,
      mode,
      baseline,
      noRealtimeReason: op.noRealtimeReason,
      headline,
      summary,
    };
  }

  // ---------------------------------------------------------------------------

  private mode(op: OperatorConfig): "online" | "offline" | "replay" {
    if (this.offline || this.disabled.has(op.id)) return "offline";
    const feeds = this.region.realtimeFeeds.filter((f) => op.realtimeFeedIds.includes(f.id) || f.operatorId === op.id);
    return feeds.some((f) => f.replayActive) ? "replay" : "online";
  }

  private storeProvenance(): StaticProvenance | null {
    try {
      return this.store.provenance();
    } catch {
      return null;
    }
  }

  private baselineText(op: OperatorConfig): string {
    return describeBaseline(baselineFor(this.region, op.id), {
      nowMs: this.now(),
      file: baselineFileFor(this.region),
      store: this.storeProvenance(),
    });
  }

  private staticHorizon(op: OperatorConfig): string | null {
    return staticHorizonFor(this.store, op, this.region);
  }

  /**
   * Fallback when the store reports no horizon: true if the operator has ANY scheduled static service within ±3 h of `epoch` — used to tell an
   * expired static timetable apart from an id-join failure when a snapshot does not resolve.
   */
  private hasStaticServiceNear(op: OperatorConfig, epoch: number): boolean {
    try {
      const { date, seconds } = toLocal(epoch, this.region.timezone);
      const b = this.store.connectionsInWindow(date, seconds - 3 * 3600, seconds + 3 * 3600);
      const seen = new Set<number>();
      for (let i = 0; i < b.length; i++) {
        const t = b.trip[i]!;
        if (seen.has(t)) continue;
        seen.add(t);
        const trip = this.store.getTrip(this.store.tripIdOf(t));
        if (trip && operatorOf(this.region, trip.routeId, this.store)?.id === op.id) return true;
      }
      return false;
    } catch {
      return true; // cannot tell → do not claim expiry
    }
  }

  /**
   * Operators of a static stop, attributed like src/stops (stopOperatorIds): by the agencies of the
   * routes serving the stop or its child platforms (shared operatorOf: route agency first, then
   * prefix); by the stop id's prefix only when no route serves it.
   */
  private stopOperatorIds(stopId: string): Set<string> {
    const ids = new Set<string>();
    try {
      const family = [stopId, ...this.store.childStops(stopId).map((c) => c.stopId)];
      for (const r of this.store.routesServingStops(family)) {
        const op = operatorOf(this.region, r.routeId, this.store);
        if (op) ids.add(op.id);
      }
    } catch {
      // store cannot answer → fall back to the id prefix below
    }
    if (ids.size === 0) {
      const op = operatorOf(this.region, stopId, this.store);
      if (op) ids.add(op.id);
    }
    return ids;
  }

  private operator(operatorId: string): OperatorConfig {
    const op = this.region.operators.find((o) => o.id === operatorId);
    if (!op) {
      throw new UserFacingError(
        "unknown-operator",
        `Unknown operator '${operatorId}'. Known: ${this.region.operators.map((o) => o.id).join(", ")}`,
      );
    }
    return op;
  }

  private feedsFor(op: OperatorConfig, kind: RealtimeFeedKind): RealtimeFeedConfig[] {
    return this.region.realtimeFeeds.filter((f) => f.kind === kind && (op.realtimeFeedIds.includes(f.id) || f.operatorId === op.id));
  }

  /** The operator's feed of `kind`; for a static stop id, the first feed whose stopIdPrefixes cover it. */
  private feedFor(op: OperatorConfig, kind: RealtimeFeedKind, stopId?: string, feedId?: string): RealtimeFeedConfig | undefined {
    const feeds = this.feedsFor(op, kind);
    if (feedId !== undefined) return feeds.find((f) => f.id === feedId);
    if (stopId === undefined) return feeds[0];
    return feeds.find((f) => !f.stopIdPrefixes || f.stopIdPrefixes.some((p) => stopId.startsWith(p)));
  }

  private sourceLabel(feed: RealtimeFeedConfig, qualifier: string | null): string {
    return qualifier ? `${feed.sourceLabel} — ${qualifier}` : feed.sourceLabel;
  }

  private noData<T>(operatorId: string, feedId: string, reason: string, detail: string, sourceUrl: string | null = null): RtSnapshot<T> {
    return {
      feedId,
      operatorId,
      coverage: "no-data",
      note: { coverage: "no-data", reason, detail },
      provenance: null,
      items: [],
      resolution: null,
      sourceUrl,
    };
  }

  private async snapshot<T>(operatorId: string, kind: RealtimeFeedKind, stopCode?: string, stopId?: string, feedId?: string): Promise<RtSnapshot<T>> {
    const op = this.operator(operatorId);
    const feed = this.feedFor(op, kind, stopId, feedId);
    if (!feed && feedId !== undefined) {
      return this.noData(op.id, feedId, "unknown-feed", `${op.name} has no ${kind} feed '${feedId}'.`);
    }
    if (!feed) {
      if (stopId !== undefined && this.feedsFor(op, kind).length > 0) {
        return this.noData(op.id, "", "no-feed-for-stop", `None of ${op.name}'s ${kind} feeds covers stop ${stopId}. ${op.noRealtimeReason ?? ""}`.trim());
      }
      const reason = op.realtimeFeedIds.length === 0 ? "operator-has-no-realtime" : "feed-kind-not-available";
      const detail = op.noRealtimeReason ?? `${op.name} publishes no ${kind} feed; answers are scheduled-only.`;
      return this.noData(op.id, "", reason, detail);
    }
    const adapter = getAdapter(feed.adapter);
    if (!adapter) return this.noData(op.id, feed.id, "adapter-missing", `No adapter '${feed.adapter}' is registered.`);

    const ctx = { fetch: this.fetchImpl, env: this.env, now: this.now, timeoutMs: this.timeoutMs, maxBytes: this.maxBytes };
    // Unverified endpoints never touch the network, so they answer the same offline or online.
    if (feed.transport.kind !== "unverified" && this.offline) {
      return this.noData(
        op.id,
        feed.id,
        "offline",
        "Offline mode (TRANSIT_MCP_OFFLINE=1): no live data is fetched; answers are scheduled-only.",
      );
    }
    if (feed.transport.kind !== "unverified" && this.disabled.has(op.id)) {
      return this.noData(
        op.id,
        feed.id,
        "disabled-on-server",
        `Live ${op.name} data is disabled on this server (TRANSIT_MCP_REALTIME_DISABLED_OPERATORS): nothing is fetched; answers are scheduled-only.`,
      );
    }

    const key = `${feed.id}|${op.id}|${stopCode ?? ""}`;
    const cached = this.cache.get(key);
    if (cached) return this.finish<T>(op, feed, kind, cached, true);
    const failed = this.failures.get(key);
    if (failed) {
      return this.noData(
        op.id,
        feed.id,
        failed.reason,
        `${failed.detail} (cached failure from ${iso(failed.atMs)}; retried after ${FAILURE_TTL_SECONDS} s)`,
        failed.sourceUrl,
      );
    }

    const result = await this.inflight.dedupe(key, async (): Promise<CachedCore | Failure> => {
      const outcome = await this.fetchRaw(adapter, feed, ctx, stopCode);
      const fail = (reason: string, detail: string, sourceUrl: string | null): Failure => {
        const f: Failure = { failure: true, reason, detail, sourceUrl, atMs: this.now() };
        // Config/credential failures are deterministic and cheap; network/decode failures are cached briefly.
        if (!["missing-credentials", "invalid-stop-code", "endpoint-unverified"].includes(reason)) {
          this.failures.set(key, f, FAILURE_TTL_SECONDS);
        }
        return f;
      };
      if (!outcome.ok) return fail(outcome.reason, outcome.detail, outcome.sourceUrl);
      const normalized = this.normalize(op, feed, kind, outcome, stopCode ?? "");
      if (!normalized) {
        return fail("unexpected-payload", `Feed ${feed.id} returned a payload that does not match kind ${kind}.`, outcome.sourceUrl);
      }
      let c: CachedCore = {
        items: normalized.items,
        stats: normalized.stats,
        fetchedAtMs: outcome.fetchedAtMs,
        feedTimestamp: outcome.kind === "gtfs-rt" ? outcome.feed.timestamp : outcome.feedTimestamp,
        sourceUrl: outcome.sourceUrl,
        sourceQualifier: outcome.kind === "gtfs-rt" ? null : outcome.sourceQualifier,
        verifiedLive: outcome.kind === "stop-arrivals" ? outcome.verifiedLive === true : outcome.kind === "structured-alerts",
        corrections: outcome.kind === "gtfs-rt" ? (outcome.corrections ?? []) : [],
      };
      if (kind === "trip-updates" || kind === "vehicle-positions") {
        // Renfe's national Cercanías file sometimes leaves a whole núcleo out for a minute (Madrid, 10: 61, 57, 0, 0…
        // trips between 22:28 and 22:43Z on 2026-12-16). An empty answer right after one with entries keeps the
        // earlier snapshot, with its own (older) timestamp, while that is within staleAfterSeconds: never past it.
        const prev = this.lastWithTrips.get(key);
        const nowS = this.now() / 1000;
        if ((c.stats?.tripsTotal ?? 0) > 0) this.lastWithTrips.set(key, c);
        else if (prev?.feedTimestamp != null && c.feedTimestamp !== null && c.feedTimestamp > prev.feedTimestamp && nowS - prev.feedTimestamp <= feed.staleAfterSeconds) {
          c = {
            ...prev,
            corrections: [
              ...prev.corrections,
              `gap: the snapshot of ${iso(c.feedTimestamp * 1000)} had no ${kind} for ${op.name}; the previous one (${iso(prev.feedTimestamp * 1000)}) is kept until it is ${feed.staleAfterSeconds} s old.`,
            ],
          };
        }
      }
      // A kept earlier snapshot (gap above) still expires on the fetched payload's schedule.
      this.cache.set(key, c, cacheSeconds(feed, payloadTimestamp(outcome), outcome.fetchedAtMs, this.now()));
      return c;
    });
    if ("failure" in result) return this.noData(op.id, feed.id, result.reason, result.detail, result.sourceUrl);
    const core = result;
    // A concurrent caller that joined an in-flight fetch still gets fromCache=false: it was fetched now.
    return this.finish<T>(op, feed, kind, core, false);
  }

  /** One fetch per source and TTL, shared by every feed config naming the same source (normalization stays per operator). */
  private async fetchRaw(adapter: RealtimeAdapter, feed: RealtimeFeedConfig, ctx: AdapterContext, stopCode: string | undefined): Promise<AdapterOutcome> {
    const key = `${feed.adapter}|${feed.kind}|${JSON.stringify(feed.transport)}|${JSON.stringify(feed.auth)}|${stopCode ?? ""}`;
    const hit = this.raw.get(key);
    // A payload cached for another feed config is reused only while this feed's own rule would keep it.
    if (hit?.ok && cacheSeconds(feed, payloadTimestamp(hit), hit.fetchedAtMs, this.now()) > 0) return hit;
    return this.raw.dedupe(key, async () => {
      const outcome = await adapter.fetch(feed, ctx, { stopCode });
      if (outcome.ok) this.raw.set(key, outcome, cacheSeconds(feed, payloadTimestamp(outcome), outcome.fetchedAtMs, this.now()));
      return outcome;
    });
  }

  private normalize(
    op: OperatorConfig,
    feed: RealtimeFeedConfig,
    kind: RealtimeFeedKind,
    outcome: AdapterOutcome,
    stopCode: string,
  ): Normalized<unknown> | null {
    if (!outcome.ok) return null;
    if (outcome.kind === "structured-alerts") {
      if (kind !== "alerts") return null;
      return normalizeStructuredAlerts(outcome.alerts, new StructuredScopeResolver(this.store, feed.entityScopes ?? {}));
    }
    const feedStops = feed.stopIdPrefixes;
    const resolver = new EntityResolver(
      this.store,
      op.resolution,
      this.region.timezone,
      // The operator's stops, narrowed to the feed's own stops when it declares them (metro vs bus codes overlap).
      (stopId) => (!feedStops || feedStops.some((p) => stopId.startsWith(p))) && this.stopOperatorIds(stopId).has(op.id),
      this.region.bbox,
    );
    const nowEpoch = Math.floor(this.now() / 1000);
    let platformPattern: RegExp | null;
    try {
      platformPattern = feed.vehicleLabelPlatformPattern ? new RegExp(feed.vehicleLabelPlatformPattern) : null;
    } catch {
      platformPattern = null;
    }
    if (outcome.kind === "gtfs-rt") {
      if (kind === "trip-updates") return normalizeTripUpdates(outcome.feed, resolver, nowEpoch, { platformPattern });
      if (kind === "alerts") {
        return normalizeAlerts(outcome.feed, resolver, nowEpoch, { alertTextEncoding: feed.alertTextEncoding ?? "plain" });
      }
      if (kind === "vehicle-positions") return normalizeVehiclePositions(outcome.feed, resolver, nowEpoch, { platformPattern });
      return null;
    }
    if (kind !== "stop-arrivals") return null;
    return normalizeStopArrivals(stopCode, outcome.arrivals, resolver, Math.floor(outcome.fetchedAtMs / 1000));
  }

  private finish<T>(op: OperatorConfig, feed: RealtimeFeedConfig, kind: RealtimeFeedKind, core: CachedCore, fromCache: boolean): RtSnapshot<T> {
    const nowMs = this.now();
    const ageSeconds = core.feedTimestamp !== null ? Math.max(0, Math.round(nowMs / 1000 - core.feedTimestamp)) : null;
    const provenance: RealtimeProvenance = {
      operatorId: op.id,
      feedId: feed.id,
      source: this.sourceLabel(feed, core.sourceQualifier),
      fetchedAt: iso(core.fetchedAtMs),
      feedTimestamp: core.feedTimestamp !== null ? iso(core.feedTimestamp * 1000) : null,
      ageSeconds,
      fromCache,
    };
    const note = this.assess(op, feed, kind, core, ageSeconds, nowMs);
    // Stop arrivals: seconds-to-arrival are relative to NOW, recomputed from the absolute prediction
    // at every read (a cached answer must not repeat the countdown as of fetch time). A prediction
    // whose time has passed is no longer an upcoming arrival and is dropped.
    const nowEpoch = Math.floor(nowMs / 1000);
    // A relative prediction is anchored at the request's start, so one the response calls "now" can read
    // as up to a request (the fetch timeout) in the past: kept as due (0 s) that long, then dropped.
    const dueGrace = Math.ceil(this.timeoutMs / 1000);
    const items =
      kind === "stop-arrivals"
        ? (core.items as RtStopArrival[])
            .filter((a) => a.predictedArrival === null || a.predictedArrival >= nowEpoch - dueGrace)
            .map((a) => (a.predictedArrival !== null ? { ...a, secondsToArrival: Math.max(0, a.predictedArrival - nowEpoch) } : a))
        : core.items;
    return {
      feedId: feed.id,
      operatorId: op.id,
      coverage: note.coverage,
      note,
      provenance,
      items: items as T[],
      resolution: core.stats,
      sourceUrl: core.sourceUrl,
      ...(core.corrections.length ? { corrections: core.corrections } : {}),
    };
  }

  private assess(
    op: OperatorConfig,
    feed: RealtimeFeedConfig,
    kind: RealtimeFeedKind,
    core: CachedCore,
    ageSeconds: number | null,
    nowMs: number,
  ): CoverageNote {
    const s = core.stats;
    const baseline = this.baselineText(op);
    const make = (coverage: Coverage, reason: string | null, detail: string): CoverageNote => ({ coverage, reason, detail });
    const replay = feed.replayActive ? " [REPLAY of a recorded snapshot — not current data]" : "";

    const fetchTimeFresh = feed.freshness === "fetch-time" && core.feedTimestamp === null;
    if (kind !== "stop-arrivals" && core.feedTimestamp === null && !fetchTimeFresh) {
      return make("scheduled-only", "missing-feed-timestamp", "The feed carries no header timestamp, so its freshness cannot be verified; treat as scheduled-only.");
    }
    if (core.feedTimestamp !== null && core.feedTimestamp > core.fetchedAtMs / 1000 + CLOCK_SKEW_TOLERANCE_S) {
      const ahead = Math.round(core.feedTimestamp - core.fetchedAtMs / 1000);
      return make(
        "scheduled-only",
        "clock-skew",
        `The feed's timestamp is ${ahead}s AHEAD of this server's clock at fetch time (tolerance ${CLOCK_SKEW_TOLERANCE_S}s): one of the two clocks is wrong, so the data's age cannot be verified. Items are returned for reference but must not be presented as live.`,
      );
    }
    const effectiveAge = ageSeconds ?? Math.max(0, Math.round((nowMs - core.fetchedAtMs) / 1000));
    if (effectiveAge > feed.staleAfterSeconds) {
      return make(
        "scheduled-only",
        "stale-feed",
        `The feed is ${effectiveAge}s old (threshold ${feed.staleAfterSeconds}s). Items are returned for reference but must not be presented as live.${replay}`,
      );
    }
    if (kind === "trip-updates" || kind === "vehicle-positions" || kind === "alerts") {
      const ref = core.feedTimestamp ?? Math.floor(core.fetchedAtMs / 1000);
      const horizon = this.staticHorizon(op);
      const date = toLocal(ref, this.region.timezone).date;
      // A trip running past midnight on the horizon's last day still belongs to that service day.
      if (horizon !== null && date > horizon && toLocal(ref - 6 * 3600, this.region.timezone).date > horizon) {
        return make(
          "no-data",
          "static-feed-expired",
          `The static timetable for ${op.name} ends on ${horizon} (its calendar horizon), so live updates for ${date} cannot be matched to scheduled trips. Re-run ingestion to load a current timetable.`,
        );
      }
    }
    const minRate = op.resolution?.minResolutionRate ?? DEFAULT_MIN_RESOLUTION_RATE;
    const minStuRate = op.resolution?.minStopTimeUpdateMatchRate ?? minRate;
    // A trip id found in the timetable whose service day is ambiguous (active on two nearby days, no start_date
    // in the feed) proves the ids still join: it is dropped, not counted against the gate. Renfe AV/LD late at
    // night: 20 of 81 entries (morning cancellations and leftovers), which turned every LD delay off (2026-12-16).
    const ambiguous = kind === "trip-updates" || kind === "vehicle-positions" ? (s?.unresolvedReasons["start-date-ambiguous"] ?? 0) : 0;
    const byNumber = s?.unresolvedReasons["trip-matched-by-train-number"] ?? 0;
    const rate =
      kind === "alerts"
        ? (s?.informedEntityResolutionRate ?? null)
        : kind === "stop-arrivals"
          ? null
          : ambiguous && s && s.tripsTotal > ambiguous
            ? s.tripsResolved / (s.tripsTotal - ambiguous)
            : (s?.tripResolutionRate ?? null);
    const stuRate = kind === "trip-updates" ? (s?.stopTimeUpdateMatchRate ?? null) : null;
    const tripGateFails = rate !== null && rate < minRate;
    const stuGateFails = stuRate !== null && stuRate < minStuRate;
    if ((tripGateFails || stuGateFails) && (kind === "trip-updates" || kind === "vehicle-positions")) {
      const ref = core.feedTimestamp ?? Math.floor(core.fetchedAtMs / 1000);
      const tooOld = s?.unresolvedReasons["static-file-too-old"] ?? 0;
      if (tooOld) {
        return make(
          "no-data",
          "static-feed-expired",
          `${tooOld} live ${op.name} trip id(s) come from a newer timetable file than this store's, which is too old to match them by train number (ResolutionConfig.datedTripId), so live updates are not used. Re-run ingestion to load the current timetable.`,
        );
      }
      if (this.staticHorizon(op) === null && !this.hasStaticServiceNear(op, ref)) {
        return make(
          "no-data",
          "static-feed-expired",
          `The static timetable has no ${op.name} service around ${iso(ref * 1000).slice(0, 10)} (its calendar has likely run out), so live updates cannot be matched to scheduled trips. Re-run ingestion to load a current timetable.`,
        );
      }
    }
    if (tripGateFails) {
      return make(
        "scheduled-only",
        "low-resolution-rate",
        `Only ${pct(rate)} of this snapshot's entities matched the timetable (minimum ${pct(minRate)}); the static and real-time feeds are likely out of sync, so the data is not used as live. ${baseline}`,
      );
    }
    if (stuGateFails) {
      return make(
        "scheduled-only",
        "low-resolution-rate",
        `Trips matched (${pct(rate)}), but only ${pct(stuRate)} of stop-time updates matched a scheduled stop (minimum ${pct(minStuRate)}); stop-level predictions are not used as live. ${baseline}`,
      );
    }
    if (kind === "trip-updates" && (s?.tripsTotal ?? 0) === 0) {
      return make("scheduled-only", "no-trip-updates", `The feed is fresh but carries no trip updates for ${op.name}; every trip has no live information. ${baseline}`);
    }
    if (kind === "stop-arrivals") {
      const unresolvedStop = s && s.stopsResolved === 0 ? " The stop code did not resolve to a unique static stop." : "";
      const foreign = Object.entries(s?.unresolvedReasons ?? {})
        .filter(([r]) => r.startsWith("other-operator-namespace:"))
        .reduce((n, [, c]) => n + c, 0);
      const foreignText = foreign ? ` ${foreign} prediction(s) the source attributes to another operator were left out.` : "";
      const stamp =
        core.feedTimestamp !== null
          ? `source data time ${iso(core.feedTimestamp * 1000)}`
          : `the source publishes no data timestamp, so the predictions' own age is unknown; fetched at ${iso(core.fetchedAtMs)}`;
      if (core.verifiedLive) {
        return make(
          "live",
          null,
          `Live stop-level predictions (${core.sourceQualifier ?? "verified source"}), as published by the source (${stamp}); seconds-to-arrival are recomputed from the predicted time at each read. Not matched to timetable trips.${unresolvedStop}${foreignText}${replay}`,
        );
      }
      // A response shape never verified against real data is not presented as live: its items are kept
      // for reference only (consumers list only live snapshots as live predictions).
      return make(
        "scheduled-only",
        "unverified-source-shape",
        `Not used as live: the source answered in a format never verified against real responses (${core.sourceQualifier ?? "unverified format"}; ${stamp}). Its predictions are kept for reference only and must not be presented as live.${unresolvedStop}${foreignText}${replay}`,
      );
    }
    if (kind === "trip-updates") {
      return make(
        "live",
        null,
        `${s?.tripsResolved ?? 0} trip update(s) matched the timetable (${pct(rate)}); ${pct(stuRate)} of stop-time updates matched a scheduled stop.${byNumber ? ` ${byNumber} matched by train number: the feed's ids are from a newer timetable file than this store's (re-run ingestion).` : ""}${ambiguous ? ` ${ambiguous} entr${ambiguous === 1 ? "y" : "ies"} left out: the service day could not be told (active on two nearby days).` : ""} Trips absent from the feed have no live information — not "on time".${replay} ${baseline}`,
      );
    }
    if (kind === "alerts") {
      const unknown = s?.stopOnlyScopeUnknown ? ` ${s.stopOnlyScopeUnknown} stop-only selector(s) named stops not in the static data; their region could not be verified and they were left out.` : "";
      const atFetch = fetchTimeFresh ? ` The source publishes no data timestamp; this is its current state as fetched at ${iso(core.fetchedAtMs)}.` : "";
      return make("live", null, `${core.items.length} alert(s) in scope; ${pct(s?.informedEntityResolutionRate ?? null)} of their selectors matched static entities.${unknown}${atFetch}${replay}`);
    }
    const noTrip = s?.vehiclesWithoutTrip ?? 0;
    if (rate === null && core.items.length > 0) {
      return make(
        "live",
        "no-trip-descriptors",
        `${core.items.length} vehicle position(s) are live, but none carries a trip descriptor, so they cannot be tied to timetable trips.${replay}`,
      );
    }
    return make(
      "live",
      null,
      `${core.items.length} vehicle position(s) in scope; ${pct(rate)} of those with a trip matched a timetable trip${noTrip ? ` (${noTrip} without a trip descriptor)` : ""}.${replay}`,
    );
  }
}

const KIND_LABEL: Record<RealtimeFeedKind, string> = {
  "trip-updates": "trip updates",
  alerts: "service alerts",
  "vehicle-positions": "vehicle positions",
  "stop-arrivals": "stop arrival predictions",
};

/** An operator with some live feeds and others blocked (credentials) or not trusted (unverified format): say which. */
function mixedHeadline(name: string, caps: OperatorRealtimeStatus["capabilities"]): string {
  const of = (c: string) => (Object.entries(caps) as Array<[RealtimeFeedKind, string]>).filter(([, v]) => v === c).map(([k]) => KIND_LABEL[k]);
  const parts = [`${name}: live ${of("available").join(", ")}`];
  if (of("requires-credentials").length) parts.push(`${of("requires-credentials").join(", ")} need credentials this server does not have (scheduled-only)`);
  if (of("unverified").length) parts.push(`${of("unverified").join(", ")}: source format not verified, never shown as live`);
  return `${parts.join("; ")}.`;
}
