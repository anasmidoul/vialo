/**
 * Which of an operator's alert feeds apply to a set of static stops and lines. An operator may have
 * several alert feeds (e.g. metro and bus), each gated on its own; an answer consults only those whose
 * entity scopes cover what it is about, so one network's matching problems never mark the other's
 * answer as unchecked. Pure config: no fetch.
 */
import type { RealtimeFeedConfig } from "../config/types.js";
import type { RtInformedEntity } from "./types.js";

type FeedLite = Pick<RealtimeFeedConfig, "id" | "kind" | "operatorId" | "entityScopes" | "scopeLabel">;
type RegionLite<F extends FeedLite> = { operators: Array<{ id: string; realtimeFeedIds?: string[] }>; realtimeFeeds?: F[] };

export function operatorAlertFeeds<F extends FeedLite>(region: RegionLite<F>, operatorId: string): F[] {
  const op = region.operators.find((o) => o.id === operatorId);
  if (!op) return [];
  return (region.realtimeFeeds ?? []).filter((f) => f.kind === "alerts" && ((op.realtimeFeedIds ?? []).includes(f.id) || f.operatorId === op.id));
}

/** Feeds without entity scopes (GTFS-RT) cover the whole operator; scoped feeds cover the stops and lines with their prefixes. */
export function relevantAlertFeeds<F extends FeedLite>(
  region: RegionLite<F>,
  operatorId: string,
  ids: { stopIds: Iterable<string>; routeIds: Iterable<string> },
): F[] {
  const stops = [...ids.stopIds];
  const routes = [...ids.routeIds];
  return operatorAlertFeeds(region, operatorId).filter((f) => {
    if (!f.entityScopes) return true;
    const scopes = Object.values(f.entityScopes);
    const sp = scopes.flatMap((s) => [...s.stopIdPrefixes, ...(s.sharedCodeFallback?.stopIdPrefixes ?? [])]);
    const rp = scopes.flatMap((s) => s.routeIdPrefixes);
    return stops.some((id) => sp.some((p) => id.startsWith(p))) || routes.some((id) => rp.some((p) => id.startsWith(p)));
  });
}

/**
 * True when no selector names a line, stop or train (no selector at all, or e.g. agency_id only, the
 * GTFS-RT way to address a whole network): such an alert may concern any journey or stop.
 */
export const namesNoLineStopOrTrain = (entities: RtInformedEntity[]): boolean =>
  entities.every((e) => !e.rtRouteId && !e.routeId && !e.rtStopId && !e.stopId && !e.rtTripId && !e.tripId && !e.unlocatedRouteId);
