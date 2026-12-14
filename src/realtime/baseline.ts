/**
 * Measured M1 coverage baselines. A baseline belongs to ONE region (RegionConfig.realtimeCoverageBaseline,
 * written by scripts/measure-coverage.ts --region <id>) and is looked up by (regionId, operatorId):
 * another region's operator with the same id never inherits these numbers.
 */
import type { OperatorCoverageBaseline, RealtimeCoverageBaseline, RegionConfig } from "../config/types.js";
import type { StaticProvenance } from "../core/types.js";

export function baselineFileFor(region: RegionConfig): RealtimeCoverageBaseline | null {
  const file = region.realtimeCoverageBaseline ?? null;
  return file && file.regionId === region.id ? file : null;
}

export function baselineFor(region: RegionConfig, operatorId: string): OperatorCoverageBaseline | null {
  return baselineFileFor(region)?.operators.find((o) => o.operatorId === operatorId) ?? null;
}

/**
 * Static feeds whose content hash differs from the one the baseline was measured on (or that the
 * baseline does not record). Empty when they match or when no store provenance is available.
 */
export function staticDrift(file: RealtimeCoverageBaseline | null, store: StaticProvenance | null): string[] {
  if (!file || !store) return [];
  const measured = new Map((file.feedVersions ?? []).map((f) => [f.feedId, f.version]));
  if (measured.size === 0) return store.feeds.map((f) => f.feedId);
  return store.feeds.filter((f) => measured.get(f.feedId) !== f.version).map((f) => f.feedId);
}

const pct = (r: number | null) => (r === null ? "n/a" : `${(r * 100).toFixed(1)}%`);

/** GTFS route_type → mode name (basic types + extended-type families). */
export function gtfsModeName(routeType: string | number): string {
  const t = Number(routeType);
  const basic: Record<number, string> = {
    0: "tram",
    1: "metro",
    2: "rail",
    3: "bus",
    4: "ferry",
    5: "cable tram",
    6: "aerial lift",
    7: "funicular",
    11: "trolleybus",
    12: "monorail",
  };
  if (basic[t]) return basic[t]!;
  if (t >= 100 && t < 200) return "rail";
  if (t >= 200 && t < 300) return "coach";
  if (t >= 400 && t < 500) return "urban rail";
  if (t >= 700 && t < 800) return "bus";
  if (t >= 900 && t < 1000) return "tram";
  return `route_type ${routeType}`;
}

export interface DescribeOptions {
  /** Epoch ms "now", to state the baseline's age. */
  nowMs?: number;
  file?: RealtimeCoverageBaseline | null;
  store?: StaticProvenance | null;
}

/** Number-citing summary of an operator's measured baseline, with its date, age and a static-drift note. */
export function describeBaseline(b: OperatorCoverageBaseline | null, opts: DescribeOptions = {}): string {
  if (!b) return "No measured coverage baseline is recorded for this operator in this region.";
  const drift = staticDrift(opts.file ?? null, opts.store ?? null);
  // Live data is checked against the OPEN store on every fetch; only the recorded rates belong to the old one.
  const driftText =
    drift.length > 0
      ? ` Note: this baseline was measured on an earlier static store (feeds: ${drift.join(", ")}); its rates describe that store, and each live snapshot is still checked against the open timetable when fetched: trip updates trip by trip, alerts by the share of their selectors that match it, stop-level arrivals by their age.`
      : "";
  if (b.status === "verified-stop-level" || b.status === "verified-trip-level") {
    const v = b.verification;
    const evidence = v ? ` ${v.sources.map((s) => `${s.feedId} — ${s.sample}: ${s.observed}`).join("; ")}.` : "";
    const scope =
      b.status === "verified-stop-level"
        ? "stop-level sources only; no trip-level live share exists to measure"
        : "trip-level; outcomes only, no rates are published for this operator";
    return `Verified against real responses${v ? ` on ${v.verifiedAt.slice(0, 10)}` : ""} (${scope}).${evidence} ${b.notes.join(" ")}${driftText}`.trim();
  }
  if (b.status !== "measured") return `Coverage baseline: ${b.status} (${b.notes.join(" ")})`.trim();
  const ls = b.liveShareOfRunningService;
  const byType = Object.entries(b.liveShareByRouteType ?? {});
  const split =
    byType.length > 1
      ? ` — ${byType.map(([t, v]) => `${gtfsModeName(t)} (route_type ${t}) ${pct(v.rate)} (${v.withUpdate}/${v.running})`).join(", ")}`
      : "";
  const ageDays =
    b.measuredAt && opts.nowMs !== undefined ? Math.max(0, Math.floor((opts.nowMs - Date.parse(b.measuredAt)) / 86_400_000)) : null;
  return (
    `Measured ${b.measuredAt?.slice(0, 10) ?? "?"}${ageDays !== null ? ` (${ageDays} day(s) ago)` : ""} over ${b.snapshots} snapshot(s): ` +
    `${pct(b.trips.rate)} of real-time trips (${b.trips.resolved}/${b.trips.total}) and ` +
    `${pct(b.stopTimeUpdates.rate)} of stop updates (${b.stopTimeUpdates.matched}/${b.stopTimeUpdates.total}) matched the timetable; ` +
    `${pct(ls.rate)} of trips running at fetch time carried a live update (${ls.withUpdate}/${ls.running})${split}. ` +
    `A trip without an update has no live information — it is not known to be on time.` +
    driftText
  );
}
