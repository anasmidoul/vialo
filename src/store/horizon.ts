/** Static-timetable horizon: the last service date each operator's static feed covers. */
import type { OperatorConfig, RegionConfig } from "../config/types.js";
import { toLocal } from "../core/time.js";
import type { StaticStore } from "./types.js";

/**
 * Last service date of the static feed(s) holding this operator's timetable: feeds namespaced with
 * one of the operator's prefixes; else, inside un-namespaced feeds, the services whose ids carry one
 * of the operator's (non-empty) prefixes (e.g. FGC_ services in the multi-operator ATM feed end
 * earlier than the feed as a whole); else the un-namespaced feeds as a whole. null when the store
 * cannot tell.
 * Stores ingested before idPrefix was recorded report it as null; `region` fills it in from the
 * feed config, so a namespaced feed is never pooled with the un-namespaced ones.
 */
export function staticHorizonFor(store: StaticStore, op: OperatorConfig, region?: RegionConfig): string | null {
  let raw;
  try {
    raw = store.feedServiceRanges?.();
  } catch {
    return null;
  }
  if (!raw || raw.length === 0) return null;
  const configured = new Map((region?.staticFeeds ?? []).map((f) => [f.id, f.idPrefix]));
  const ranges = raw.map((r) => (r.idPrefix === null && configured.get(r.feedId) ? { ...r, idPrefix: configured.get(r.feedId)! } : r));
  const own = ranges.filter((r) => r.idPrefix !== null && op.staticIdPrefixes.includes(r.idPrefix));
  let lasts: string[];
  if (own.length > 0) {
    lasts = own.map((r) => r.lastServiceDate).filter((d): d is string => d !== null);
  } else {
    lasts = [];
    if (store.serviceRangeForIdPrefix) {
      for (const p of op.staticIdPrefixes) {
        if (p === "") continue;
        let r;
        try {
          r = store.serviceRangeForIdPrefix(p);
        } catch {
          r = null;
        }
        if (r?.lastServiceDate) lasts.push(r.lastServiceDate);
      }
    }
    if (lasts.length === 0) lasts = ranges.filter((r) => r.idPrefix === null).map((r) => r.lastServiceDate).filter((d): d is string => d !== null);
  }
  return lasts.length > 0 ? lasts.sort().at(-1)! : null;
}

export interface ExpiredTimetable {
  operatorId: string;
  name: string;
  lastServiceDate: string;
  /** Set when only some of the operator's lines expired: their labels (the operator's other lines continue). */
  routes?: string[];
}

/** Local date (YYYYMMDD) the store was ingested, or null when the store cannot tell. */
function ingestDate(store: StaticStore, region: RegionConfig): string | null {
  try {
    const at = Date.parse(store.provenance().ingestedAt);
    return Number.isFinite(at) ? toLocal(at / 1000, region.timezone ?? "UTC").date : null;
  } catch {
    return null;
  }
}

/**
 * Lines of `op` that ran when the store was ingested but whose timetable ends before `serviceDate`, while
 * the operator as a whole still runs (e.g. FGC's suburban lines end a year before its Montserrat line).
 * A line that had already ended before the ingest is the publisher's statement, not an expiry. So is a variant
 * that ends while the line goes on: publishers give one line several routes (by direction, holiday variants).
 */
function expiredLines(store: StaticStore, region: RegionConfig, op: OperatorConfig, serviceDate: string): ExpiredTimetable | null {
  if (!store.routeServiceEndsForIdPrefix) return null;
  const since = ingestDate(store, region);
  const ends = op.staticIdPrefixes
    .filter((p) => p !== "")
    .flatMap((p) => {
      try {
        return store.routeServiceEndsForIdPrefix!(p);
      } catch {
        return [];
      }
    });
  const lastByLine = new Map<string, string>();
  for (const r of ends) {
    const line = r.shortName || r.routeId;
    if (r.lastServiceDate > (lastByLine.get(line) ?? "")) lastByLine.set(line, r.lastServiceDate);
  }
  const ended = [...lastByLine].filter(([, last]) => last < serviceDate && (since === null || last >= since));
  if (ended.length === 0) return null;
  return { operatorId: op.id, name: op.name, lastServiceDate: ended.map(([, last]) => last).sort().at(-1)!, routes: ended.map(([line]) => line).sort() };
}

/**
 * Operators whose static timetable ends before `serviceDate` (YYYYMMDD), or some of whose lines do.
 * Answers for that date must say the timetable has expired, never "no service".
 */
export function expiredTimetables(store: StaticStore, region: RegionConfig, serviceDate: string): ExpiredTimetable[] {
  const out: ExpiredTimetable[] = [];
  for (const op of region.operators) {
    const last = staticHorizonFor(store, op, region);
    if (last !== null && serviceDate > last) out.push({ operatorId: op.id, name: op.name, lastServiceDate: last });
    else {
      const partial = expiredLines(store, region, op, serviceDate);
      if (partial) out.push(partial);
    }
  }
  return out;
}

type Line = { operatorId: string | null; routeShortName: string | null; routeId: string };

/**
 * The expiries that concern a journey. With `atEnds` (the lines at its origin and destination): the operators or lines
 * found there or ridden by a leg, never those of another city. Without it: a whole operator's always; some lines' only
 * when a leg rides one of them, or when there are no legs (no connection found, so any expired line may be the cause).
 */
export function relevantExpired(expired: ExpiredTimetable[], legs: Line[] | null, atEnds?: Line[]): ExpiredTimetable[] {
  const among = (e: ExpiredTimetable, lines: Line[]) => lines.some((l) => l.operatorId === e.operatorId && (!e.routes || e.routes.includes(l.routeShortName || l.routeId)));
  if (atEnds) return expired.filter((e) => among(e, atEnds) || among(e, legs ?? []));
  return expired.filter((e) => !e.routes || !legs?.length || among(e, legs));
}

const MAX_LISTED_LINES = 20;

/** 20261231 → "2026-12-31". */
export const isoDay = (ymd: string): string => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;

/** "FGC (ends 2026-12-31)", or for some lines only "FGC lines RL1, S1 (timetable ends …; other lines … continue)". */
export function expiredLabel(e: ExpiredTimetable): string {
  if (!e.routes) return `${e.name} (ends ${isoDay(e.lastServiceDate)})`;
  const shown = e.routes.slice(0, MAX_LISTED_LINES).join(", ") + (e.routes.length > MAX_LISTED_LINES ? ` and ${e.routes.length - MAX_LISTED_LINES} more` : "");
  return `${e.name} lines ${shown} (timetable ends ${isoDay(e.lastServiceDate)}; other lines of this operator continue)`;
}

/** One user-facing sentence for expired timetables, or null when none expired. */
export function describeExpired(expired: ExpiredTimetable[], serviceDate: string): string | null {
  if (expired.length === 0) return null;
  const list = expired.map(expiredLabel).join(", ");
  return `The loaded timetable does not cover ${isoDay(serviceDate)} for: ${list}. Missing departures or connections for these operators mean the timetable has expired, not that there is no service.`;
}

/**
 * Operators with stops in the store (from a stations-only feed, stopAccess "expose") but no trip: no departure or
 * journey leg can use them (Madrid: Metro de Madrid while CRTM publishes no valid Metro GTFS). [] in regions without
 * such a feed, with no store call, and for stores that cannot tell.
 */
export function operatorsWithoutTimetable<O extends { staticIdPrefixes: string[] }>(
  store: Pick<StaticStore, "hasTripsForRouteIdPrefix">,
  region: { staticFeeds?: ReadonlyArray<{ stopAccess?: "expose" }>; operators: readonly O[] },
): O[] {
  if (!region.staticFeeds?.some((f) => f.stopAccess === "expose") || !store.hasTripsForRouteIdPrefix) return [];
  return region.operators.filter((op) => {
    const prefixes = op.staticIdPrefixes.filter((p) => p !== "");
    return prefixes.length > 0 && !prefixes.some((p) => store.hasTripsForRouteIdPrefix!(p));
  });
}
