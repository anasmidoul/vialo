/**
 * Renfe long-distance GTFS-RT (gtfsrt.renfe.com/*_LD.pb): the standard decoder plus corrections for
 * the feed's observed defects (docs/research/spain-national-rail-coach-integration.md §5, fixtures in
 * test/fixtures/rt/renfe-ld/). Every correction is reported in `corrections`, never applied silently.
 *
 *  - Header clock: the vehicle-positions header runs a whole number of hours (seen: 1 h) behind the
 *    fetch time while the trip-updates header of the same moment is current. When NO entity carries
 *    its own timestamp and the lag is within RENFE_HEADER_TOLERANCE_S of 1 h or 2 h, the header is
 *    moved forward by that amount. Any other lag is left alone (a really stale feed stays stale).
 *  - Stop-time arrival/departure `time` values are not usable (they disagree with the delay and the
 *    timetable): they are dropped, the delays are kept. Each trip's own `delay` is the usable signal.
 *  - Repeated entity ids: identical repeats are dropped; vehicle positions that share an id but differ
 *    (portions of one train, segment variants) are all kept and counted.
 */
import type { DecodedFeed } from "../gtfs-rt-decode.js";
import { gtfsRtAdapter } from "./gtfs-rt.js";
import type { AdapterOutcome, RealtimeAdapter } from "./types.js";

export const RENFE_HEADER_OFFSETS_S = [3600, 7200] as const;
export const RENFE_HEADER_TOLERANCE_S = 120;

export interface RenfeCorrection {
  feed: DecodedFeed;
  corrections: string[];
}

export function correctRenfeLd(feed: DecodedFeed, fetchedAtMs: number): RenfeCorrection {
  const corrections: string[] = [];
  let timestamp = feed.timestamp;
  const ownStamps = feed.vehiclePositions.some((v) => v.timestamp !== null) || feed.tripUpdates.some((t) => t.timestamp !== null);
  if (timestamp !== null && !ownStamps) {
    const lag = Math.round(fetchedAtMs / 1000) - timestamp;
    const offset = RENFE_HEADER_OFFSETS_S.find((o) => Math.abs(lag - o) <= RENFE_HEADER_TOLERANCE_S);
    if (offset !== undefined) {
      timestamp += offset;
      corrections.push(
        `header-clock: the feed header was ${lag} s behind the fetch time; moved forward ${offset} s (known whole-hour offset of this feed).`,
      );
    }
  }

  let droppedTimes = 0;
  const seenTu = new Set<string>();
  let dupTu = 0;
  const tripUpdates = feed.tripUpdates.flatMap((tu) => {
    const key = `${tu.entityId}|${tu.trip.tripId ?? ""}`;
    if (seenTu.has(key)) {
      dupTu++;
      return [];
    }
    seenTu.add(key);
    return [
      {
        ...tu,
        stopTimeUpdates: tu.stopTimeUpdates.map((s) => {
          if (s.arrival?.time != null || s.departure?.time != null) droppedTimes++;
          return {
            ...s,
            arrival: s.arrival ? { delay: s.arrival.delay ?? tu.delay, time: null } : null,
            departure: s.departure ? { delay: s.departure.delay ?? tu.delay, time: null } : null,
          };
        }),
      },
    ];
  });
  if (droppedTimes) corrections.push(`stop-times: ${droppedTimes} published arrival/departure time(s) ignored as unreliable; delays kept.`);
  if (dupTu) corrections.push(`duplicates: ${dupTu} repeated trip update(s) dropped.`);

  const seenVp = new Map<string, number>();
  let dupVp = 0;
  let sharedVp = 0;
  const vehiclePositions = feed.vehiclePositions.filter((v) => {
    const key = `${v.entityId}|${v.trip?.tripId ?? ""}|${v.lat}|${v.lon}`;
    if (seenVp.has(key)) {
      dupVp++;
      return false;
    }
    seenVp.set(key, 1);
    return true;
  });
  const byId = new Map<string, number>();
  for (const v of vehiclePositions) byId.set(v.entityId, (byId.get(v.entityId) ?? 0) + 1);
  for (const n of byId.values()) if (n > 1) sharedVp += n;
  if (dupVp) corrections.push(`duplicates: ${dupVp} identical vehicle position(s) dropped.`);
  if (sharedVp) corrections.push(`shared-ids: ${sharedVp} vehicle positions share an entity id with another (several reported positions for one train); all kept.`);

  return { feed: { ...feed, timestamp, tripUpdates, vehiclePositions }, corrections };
}

export const renfeLdAdapter: RealtimeAdapter = {
  name: "renfe-ld",
  unverified: false,
  async fetch(feed, ctx, req): Promise<AdapterOutcome> {
    const out = await gtfsRtAdapter.fetch(feed, ctx, req);
    if (!out.ok || out.kind !== "gtfs-rt") return out;
    const { feed: fixed, corrections } = correctRenfeLd(out.feed, out.fetchedAtMs);
    return { ...out, feed: fixed, corrections };
  },
};
