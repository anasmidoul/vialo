/**
 * Per-request context: memoizes real-time snapshots so one answer fetches each feed once, and
 * records every snapshot consulted (for provenance). Created per call and dropped afterwards —
 * nothing here outlives the request (no location or answer is retained).
 */
import type { RealtimeOverlay } from "../core/overlay.js";
import type { Coverage, RealtimeProvenance } from "../core/types.js";
import type { OperatorRealtimeStatus, RtAlert, RtSnapshot, RtStopArrival, RtTripUpdate } from "../realtime/types.js";
import type { Coverages, OperatorCoverage, StopsDeps } from "./types.js";

export class RequestContext {
  private readonly memo = new Map<string, Promise<RtSnapshot<unknown>>>();
  private readonly statuses = new Map<string, OperatorRealtimeStatus>();
  private readonly overlays = new Map<string, Promise<RealtimeOverlay | null>>();
  readonly lastStopNames = new Map<string, string | null>();

  constructor(readonly deps: StopsDeps) {}

  private snap<T>(key: string, f: () => Promise<RtSnapshot<T>>): Promise<RtSnapshot<T>> {
    let p = this.memo.get(key);
    if (!p) {
      p = f() as Promise<RtSnapshot<unknown>>;
      this.memo.set(key, p);
    }
    return p as Promise<RtSnapshot<T>>;
  }

  tripUpdates(op: string): Promise<RtSnapshot<RtTripUpdate>> {
    return this.snap(`tu|${op}`, () => this.deps.realtime.tripUpdates(op));
  }
  alerts(op: string, feedId?: string): Promise<RtSnapshot<RtAlert>> {
    return this.snap(`al|${op}|${feedId ?? ""}`, () => (feedId === undefined ? this.deps.realtime.alerts(op) : this.deps.realtime.alerts(op, feedId)));
  }
  stopArrivals(op: string, code: string, stopId?: string): Promise<RtSnapshot<RtStopArrival>> {
    return this.snap(`sa|${op}|${code}|${stopId ?? ""}`, () => this.deps.realtime.stopArrivals(op, code, stopId));
  }
  /**
   * The shared per-trip live reading (realtime/overlay.ts) for the given operators' trains: which copy of a twin
   * train is newest, and which delays train_status rejects. Null when the real-time source builds no overlay.
   */
  overlay(operatorIds: string[]): Promise<RealtimeOverlay | null> {
    const key = [...new Set(operatorIds)].sort().join(",");
    let p = this.overlays.get(key);
    if (!p) {
      p = this.deps.realtime.buildOverlay ? this.deps.realtime.buildOverlay([...new Set(operatorIds)]) : Promise.resolve(null);
      this.overlays.set(key, p);
    }
    return p;
  }
  status(op: string): OperatorRealtimeStatus {
    let s = this.statuses.get(op);
    if (!s) {
      s = this.deps.realtime.operatorStatus(op);
      this.statuses.set(op, s);
    }
    return s;
  }

  /** Last stop name of a trip (destination when the trip has no headsign). */
  lastStopName(tripId: string): string | null {
    if (!this.lastStopNames.has(tripId)) {
      const st = this.deps.store.tripStopTimes(tripId);
      this.lastStopNames.set(tripId, st.length ? (this.deps.store.getStop(st[st.length - 1]!.stopId)?.name ?? null) : null);
    }
    return this.lastStopNames.get(tripId) ?? null;
  }

  async provenance(): Promise<RealtimeProvenance[]> {
    const snaps = await Promise.all(this.memo.values());
    const seen = new Set<string>();
    const out: RealtimeProvenance[] = [];
    for (const s of snaps) {
      if (!s.provenance) continue;
      const k = JSON.stringify(s.provenance);
      if (!seen.has(k)) out.push(s.provenance);
      seen.add(k);
    }
    return out;
  }

  /**
   * Overall coverage + per-operator breakdown + provenance. Overall is conservative: "live" only when
   * EVERY operator is live. An operator that is scheduled-only or has no data makes the answer
   * "scheduled-only" (reason "partial-live" when some operator, or some of one operator's rows, is live), so relaying the overall label
   * alone never presents scheduled times, or a check that could not be made, as live. "no-data" only
   * when no operator has data. Individual rows keep their own live status.
   */
  async coverages(perOperator: OperatorCoverage[]): Promise<Coverages> {
    const by = (c: Coverage) =>
      perOperator.filter((o) => o.coverage === c).map((o) => `${o.name}${o.reason === "partial-live" ? " (partly live — see each row's status)" : ""}`);
    const live = by("live");
    const sched = by("scheduled-only");
    const none = by("no-data");
    const coverage: Coverage =
      perOperator.length === 0 || none.length === perOperator.length ? "no-data" : live.length === perOperator.length ? "live" : "scheduled-only";
    const mixed = new Set(perOperator.map((o) => o.coverage)).size > 1;
    // Some live data in a not-wholly-live answer: across operators, or within one partly-live operator.
    const coverageReason = (mixed && live.length) || perOperator.some((o) => o.reason === "partial-live") ? "partial-live" : null;
    const parts = [
      live.length ? `live: ${live.join(", ")}` : "",
      sched.length ? `scheduled-only: ${sched.join(", ")}` : "",
      none.length ? `no data: ${none.join(", ")}` : "",
    ].filter(Boolean);
    const coverageNote =
      perOperator.length === 0
        ? "No operator data in this answer."
        : `${mixed ? `Mixed coverage, so the answer as a whole is not live — ` : ""}${parts.join("; ")}. See perOperator.`;
    return {
      coverage,
      coverageReason,
      coverageNote,
      perOperator,
      realtimeProvenance: await this.provenance(),
      staticProvenance: this.deps.store.provenance(),
    };
  }
}

export const feedInfo = (s: RtSnapshot<unknown>, kind: string) => ({
  feedId: s.feedId,
  kind,
  coverage: s.coverage,
  reason: s.note.reason,
  detail: s.note.detail,
});
