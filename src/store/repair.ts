/**
 * Timetable repairs for feeds that opt in (StaticFeedConfig.timetableRepair), run once after every feed is loaded:
 * repeated runs before trips.last_seq is derived, impossible hops after it and before connections are derived.
 * Published times are never changed and no time, stop or connection is invented: a run is only hidden on dates
 * another identical run covers, or cut where its published times are impossible.
 *
 * 1. Repeated runs (nearDuplicateSeconds): two trips of one feed with the same route, headsign, direction and stops,
 *    every time within N s. On the dates both run, only the earlier trip (by trip_idx) is listed: the later one keeps
 *    the dates the earlier one does not run (a derived service of explicit dates), or is removed if none remain.
 * 2. Impossible hops (implausibleHops): a hop between consecutive stops over minKm that takes no time or implies more
 *    than maxKmh, or one that goes back in time by a minute or more. The trip is split there, so the planner can
 *    neither ride across the hop nor stay aboard past it. If a stop's hops in and out are both impossible but the
 *    stop before and the stop after fit together, the run itself is plausible and only that stop's call (its position
 *    or its times are wrong; which one is unknown) is taken out of journey planning. Every part keeps the run's
 *    headsign and last stop number, so boards still list each published departure; the parts are recorded in
 *    timetable_repairs for the board note.
 */
import type Database from "better-sqlite3";
import type { StaticFeedConfig } from "../config/types.js";
import { SUBMINUTE_BACKWARD_TOLERANCE_S } from "./ingest.js";
import { haversineM } from "./text.js";

export interface RepairCounts {
  /** Trips removed: an earlier identical run covers every date they run. */
  repeatedRunsRemoved: number;
  /** Trips kept only on the dates no earlier identical run covers. */
  repeatedRunsNarrowed: number;
  /** Impossible hops the planner no longer rides across (the trip is split there). */
  hopsCut: number;
  /** Stop calls taken out of journey planning (the stop before and after fit; the call does not). */
  callsExcluded: number;
  /** Trips split or with a call taken out. */
  tripsRepaired: number;
}

export const emptyRepairCounts = (): RepairCounts => ({ repeatedRunsRemoved: 0, repeatedRunsNarrowed: 0, hopsCut: 0, callsExcluded: 0, tripsRepaired: 0 });

const ymd = (d: Date): number => d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
const fromYmd = (n: number): Date => new Date(Date.UTC(Math.floor(n / 10_000), (Math.floor(n / 100) % 100) - 1, n % 100));

/** Every date a service runs (calendar days in range, plus additions, minus removals), as YYYYMMDD numbers. */
export function serviceDates(db: Database.Database, serviceIdx: number): Set<number> {
  const out = new Set<number>();
  const cal = db.prepare("SELECT days, start_date, end_date FROM calendar WHERE service_idx = ?").get(serviceIdx) as
    | { days: number; start_date: number; end_date: number }
    | undefined;
  if (cal) {
    for (let d = fromYmd(cal.start_date); ymd(d) <= cal.end_date; d.setUTCDate(d.getUTCDate() + 1)) {
      // days: Monday = bit 0 … Sunday = bit 6; getUTCDay(): Sunday = 0.
      if (cal.days & (1 << ((d.getUTCDay() + 6) % 7))) out.add(ymd(d));
    }
  }
  for (const x of db.prepare("SELECT date, exception_type FROM calendar_dates WHERE service_idx = ?").all(serviceIdx) as Array<{ date: number; exception_type: number }>) {
    if (x.exception_type === 1) out.add(x.date);
    else out.delete(x.date);
  }
  return out;
}

/** Step 1: repeated runs, for the feeds with nearDuplicateSeconds. */
export function mergeRepeatedRuns(db: Database.Database, feeds: StaticFeedConfig[], counts: Map<string, RepairCounts>): void {
  for (const feed of feeds) {
    const tol = feed.timetableRepair?.nearDuplicateSeconds;
    if (tol === undefined) continue;
    const c = counts.get(feed.id)!;
    // Candidate pairs: same route, headsign, direction and ordered stops, first departure within tol; then every
    // arrival and departure within tol. stop_times is scanned in (trip_idx, stop_seq) order, so the lists are ordered.
    db.exec("DROP TABLE IF EXISTS temp.repair_sig");
    db.prepare(
      `CREATE TEMP TABLE repair_sig AS
        SELECT t.trip_idx, t.route_idx, coalesce(t.headsign, '') AS h, coalesce(t.direction_id, -1) AS d,
               (SELECT group_concat(stop_idx, ',') FROM (SELECT stop_idx FROM stop_times WHERE trip_idx = t.trip_idx ORDER BY stop_seq)) AS stops,
               (SELECT dep FROM stop_times WHERE trip_idx = t.trip_idx ORDER BY stop_seq LIMIT 1) AS dep0
        FROM trips t WHERE t.feed_id = ?`,
    ).run(feed.id);
    db.exec("CREATE INDEX temp.repair_sig_k ON repair_sig (route_idx, h, d, dep0)");
    const pairs = db
      .prepare(
        `SELECT a.trip_idx AS a, b.trip_idx AS b FROM repair_sig a JOIN repair_sig b
           ON b.route_idx = a.route_idx AND b.h = a.h AND b.d = a.d AND b.dep0 BETWEEN a.dep0 - ? AND a.dep0 + ?
          AND b.trip_idx > a.trip_idx AND b.stops = a.stops
         WHERE (SELECT max(max(abs(x.arr - y.arr), abs(x.dep - y.dep))) FROM stop_times x
                JOIN stop_times y ON y.trip_idx = b.trip_idx AND y.stop_seq = x.stop_seq WHERE x.trip_idx = a.trip_idx) <= ?
         ORDER BY b.trip_idx, a.trip_idx`,
      )
      .all(tol, tol, tol) as Array<{ a: number; b: number }>;
    db.exec("DROP TABLE temp.repair_sig");
    if (pairs.length === 0) continue;

    const serviceOf = db.prepare("SELECT service_idx FROM trips WHERE trip_idx = ?");
    // Sorted arrays, not Sets: a few thousand services of up to ~2 years of dates stay a few MB.
    const svcDates = new Map<number, number[]>();
    const datesOfService = (s: number): number[] => {
      let d = svcDates.get(s);
      if (!d) svcDates.set(s, (d = [...serviceDates(db, s)].sort((x, y) => x - y)));
      return d;
    };
    /** Current dates of a trip (after its own narrowing), sorted, or null once removed. */
    const tripDates = new Map<number, number[] | null>();
    const datesOfTrip = (t: number): number[] | null => {
      if (tripDates.has(t)) return tripDates.get(t)!;
      return datesOfService((serviceOf.get(t) as { service_idx: number }).service_idx);
    };
    const earlier = new Map<number, number[]>();
    for (const p of pairs) earlier.set(p.b, [...(earlier.get(p.b) ?? []), p.a]);

    let nextService = (db.prepare("SELECT coalesce(max(service_idx), -1) + 1 AS n FROM services").get() as { n: number }).n;
    const derived = new Map<string, number>();
    const svcRow = db.prepare("SELECT service_id, feed_id FROM services WHERE service_idx = ?");
    const insService = db.prepare("INSERT INTO services (service_idx, service_id, feed_id) VALUES (?, ?, ?)");
    const insDate = db.prepare("INSERT INTO calendar_dates (service_idx, date, exception_type) VALUES (?, ?, 1)");
    const setService = db.prepare("UPDATE trips SET service_idx = ? WHERE trip_idx = ?");
    const delTrip = db.prepare("DELETE FROM trips WHERE trip_idx = ?");
    const delTimes = db.prepare("DELETE FROM stop_times WHERE trip_idx = ?");
    db.transaction(() => {
      for (const [b, as] of earlier) {
        const own = datesOfTrip(b);
        if (!own) continue;
        const taken = new Set(as.flatMap((a) => datesOfTrip(a) ?? []));
        const left = own.filter((d) => !taken.has(d));
        if (left.length === own.length) continue;
        if (left.length === 0) {
          delTimes.run(b);
          delTrip.run(b);
          tripDates.set(b, null);
          c.repeatedRunsRemoved++;
          continue;
        }
        const svc = (serviceOf.get(b) as { service_idx: number }).service_idx;
        const key = `${svc}:${left.join(",")}`;
        let idx = derived.get(key);
        if (idx === undefined) {
          const row = svcRow.get(svc) as { service_id: string; feed_id: string };
          idx = nextService++;
          insService.run(idx, `${row.service_id}~r${idx}`, row.feed_id); // the new service_idx: unique across feeds
          for (const d of left) insDate.run(idx, d);
          derived.set(key, idx);
        }
        setService.run(idx, b);
        tripDates.set(b, left);
        c.repeatedRunsNarrowed++;
      }
    })();
  }
}

interface Call {
  seq: number;
  stop: number;
  arr: number;
  dep: number;
  lat: number | null;
  lon: number | null;
}

/** Hop from a to b: distance (km, straight line) and whether it is impossible under the feed's thresholds. */
function hop(a: Call, b: Call, minKm: number, maxKmh: number): { km: number; bad: boolean } {
  const dt = b.arr - a.dep;
  if (dt < -SUBMINUTE_BACKWARD_TOLERANCE_S) return { km: 0, bad: true };
  if (a.lat === null || a.lon === null || b.lat === null || b.lon === null) return { km: 0, bad: false };
  const km = haversineM(a.lat, a.lon, b.lat, b.lon) / 1000;
  return { km, bad: km > minKm && (dt <= 0 || km / (dt / 3600) > maxKmh) };
}

/** Step 2: impossible hops, for the feeds with implausibleHops. Run after trips.last_seq is derived. */
export function splitImpossibleHops(db: Database.Database, feeds: StaticFeedConfig[], counts: Map<string, RepairCounts>): void {
  const opted = feeds.filter((f) => f.timetableRepair?.implausibleHops);
  if (opted.length === 0) return;
  type Plan = { trip: number; feed: string; calls: Call[]; cuts: Set<number>; excluded: Set<number> };
  const plans: Plan[] = [];
  for (const feed of opted) {
    const { minKm, maxKmh } = feed.timetableRepair!.implausibleHops!;
    const rows = db
      .prepare(
        `SELECT st.trip_idx AS trip, st.stop_seq AS seq, st.stop_idx AS stop, st.arr, st.dep, s.lat, s.lon
         FROM trips t JOIN stop_times st ON st.trip_idx = t.trip_idx JOIN stops s ON s.stop_idx = st.stop_idx
         WHERE t.feed_id = ? ORDER BY st.trip_idx, st.stop_seq`,
      )
      .raw(true)
      .iterate(feed.id) as IterableIterator<[number, number, number, number, number, number | null, number | null]>;
    let cur = -1;
    let calls: Call[] = [];
    const plan = (): void => {
      if (calls.length < 2) return;
      const cuts = new Set<number>();
      const excluded = new Set<number>();
      for (let k = 0; k + 1 < calls.length; k++) {
        if (!hop(calls[k]!, calls[k + 1]!, minKm, maxKmh).bad) continue;
        // k → k+1 and k+1 → k+2 both impossible, k → k+2 plausible: only the call at k+1 does not fit.
        if (k + 2 < calls.length && hop(calls[k + 1]!, calls[k + 2]!, minKm, maxKmh).bad && !hop(calls[k]!, calls[k + 2]!, minKm, maxKmh).bad) {
          excluded.add(k + 1);
          k++;
          continue;
        }
        cuts.add(k);
      }
      if (cuts.size || excluded.size) plans.push({ trip: cur, feed: feed.id, calls, cuts, excluded });
    };
    for (const [trip, seq, stop, arr, dep, lat, lon] of rows) {
      if (trip !== cur) {
        plan();
        cur = trip;
        calls = [];
      }
      calls.push({ seq, stop, arr, dep, lat, lon });
    }
    plan();
  }
  if (plans.length === 0) return;

  let nextTrip = (db.prepare("SELECT coalesce(max(trip_idx), -1) + 1 AS n FROM trips").get() as { n: number }).n;
  const tripRow = db.prepare("SELECT trip_id, route_idx, service_idx, headsign, direction_id, last_seq, feed_id FROM trips WHERE trip_idx = ?");
  const insTrip = db.prepare(
    "INSERT INTO trips (trip_idx, trip_id, route_idx, service_idx, headsign, direction_id, last_seq, feed_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  const move = db.prepare("UPDATE stop_times SET trip_idx = ? WHERE trip_idx = ? AND stop_seq = ?");
  const note = db.prepare(
    "INSERT INTO timetable_repairs (trip_idx, kind, from_stop_idx, to_stop_idx, dep, arr, km) VALUES (?, ?, ?, ?, ?, ?, ?)",
  );
  db.transaction(() => {
    for (const p of plans) {
      const t = tripRow.get(p.trip) as { trip_id: string; route_idx: number; service_idx: number; headsign: string | null; direction_id: number | null; last_seq: number; feed_id: string };
      const c = counts.get(p.feed)!;
      c.tripsRepaired++;
      const newTrip = (suffix: string): number => {
        const idx = nextTrip++;
        // last_seq stays the run's own: a part's final call is still a departure, not where the run ends.
        insTrip.run(idx, `${t.trip_id}~${suffix}`, t.route_idx, t.service_idx, t.headsign, t.direction_id, t.last_seq, t.feed_id);
        return idx;
      };
      let part = p.trip;
      let n = 1;
      for (let k = 0; k < p.calls.length; k++) {
        const call = p.calls[k]!;
        if (p.excluded.has(k)) {
          const alone = newTrip(`x${call.seq}`);
          move.run(alone, p.trip, call.seq);
          note.run(alone, "call-excluded", call.stop, null, call.arr, call.dep, null);
          c.callsExcluded++;
          continue;
        }
        if (part !== p.trip) move.run(part, p.trip, call.seq);
        if (p.cuts.has(k)) {
          const next = p.calls[k + 1]!;
          const km = call.lat !== null && call.lon !== null && next.lat !== null && next.lon !== null ? haversineM(call.lat, call.lon, next.lat, next.lon) / 1000 : null;
          note.run(part, "cut-after", call.stop, next.stop, call.dep, next.arr, km);
          part = newTrip(String(++n));
          note.run(part, "cut-before", call.stop, next.stop, call.dep, next.arr, km);
          c.hopsCut++;
        }
      }
    }
  })();
}

/** Ingest-report warnings for a feed's repairs (none when nothing was repaired). */
export function repairWarnings(c: RepairCounts): string[] {
  const out: string[] = [];
  if (c.repeatedRunsRemoved || c.repeatedRunsNarrowed) {
    out.push(
      `trips: ${c.repeatedRunsRemoved + c.repeatedRunsNarrowed} trip(s) repeat an earlier run of the same line (same stops, every time within a few seconds) under another service: ${c.repeatedRunsRemoved} are not stored (the earlier run covers all their dates) and ${c.repeatedRunsNarrowed} are kept only on the dates the earlier run does not cover, so a run is listed once (timetableRepair.nearDuplicateSeconds).`,
    );
  }
  if (c.hopsCut || c.callsExcluded) {
    out.push(
      `stop_times: in ${c.tripsRepaired} trip(s), ${c.hopsCut} hop(s) between consecutive stops are impossible (no time, or faster than the configured speed, over the configured distance) and are not ridden across in journey planning, and ${c.callsExcluded} stop call(s) whose time or position does not fit the run are left out of journey planning; boards keep every published time and say so (timetableRepair.implausibleHops).`,
    );
  }
  return out;
}
