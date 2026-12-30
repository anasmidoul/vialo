/**
 * Timetable gaps for feeds that opt in (StaticFeedConfig.reportTimetableGaps), recorded at ingest in route_service_days
 * and reported in answers (coverage audit F10–F13, T2–T3). Nothing is inferred about whether a line runs: answers say
 * what the published timetable lists, and that a gap in it is not evidence of no service.
 *
 * - A line published without any trip: no departure can be listed or planned on it.
 * - A weekday lapse: a weekday the line's regular calendars cover, whose last date with service is more than
 *   LAPSE_MARGIN_DAYS before the line's last date (e.g. Monday–Thursday service ends 10 Dec while Friday–Sunday
 *   continues into 2028). Weekdays that appear only through calendar_dates additions (a Sunday service on a
 *   holiday) are not regular, so a line is never said to have lost a weekday it never had. Nor is a route's weekday
 *   while other routes of the line serve every stop of it on that weekday, until LAPSE_MARGIN_DAYS before its last
 *   date (SqliteStore.loadGaps): a works variant beside the line's regular routes.
 *
 * Thin days (thin_service, every feed): dates on which an operator that is running now has under a tenth of the trips it
 * usually has on that weekday (usualByWeekday), or none after its last date. A hole in the published file (no metro on a Friday), an
 * operator's timetable that ends, or a holiday: answers say the timetable is nearly empty, not which of them it is.
 */
import type Database from "better-sqlite3";
import type { StaticFeedConfig } from "../config/types.js";
import { serviceDates } from "./repair.js";
import type { RouteRow, StaticStore } from "./types.js";

/** A weekday lapse is reported only when the line's service continues at least this much longer on other days. */
export const LAPSE_MARGIN_DAYS = 14;

const fromYmd = (n: number): Date => new Date(Date.UTC(Math.floor(n / 10_000), (Math.floor(n / 100) % 100) - 1, n % 100));
/** Monday = 0 … Sunday = 6. */
const addDays = (ymd: number, days: number): number => {
  const d = fromYmd(ymd);
  d.setUTCDate(d.getUTCDate() + days);
  return d.getUTCFullYear() * 10_000 + (d.getUTCMonth() + 1) * 100 + d.getUTCDate();
};
export const weekdayOf = (ymd: number): number => (fromYmd(ymd).getUTCDay() + 6) % 7;

/** Fills route_service_days for the routes of the opted feeds. Run after timetable repairs, before indexes. */
export function recordRouteServiceDays(db: Database.Database, feeds: StaticFeedConfig[]): void {
  const opted = feeds.filter((f) => f.reportTimetableGaps).map((f) => f.id);
  if (opted.length === 0) return;
  const ins = db.prepare("INSERT INTO route_service_days (route_idx, has_trips, regular_days, last_by_weekday, last_date) VALUES (?, ?, ?, ?, ?)");
  const services = db.prepare("SELECT DISTINCT service_idx FROM trips WHERE route_idx = ?");
  const mask = db.prepare("SELECT days FROM calendar WHERE service_idx = ?");
  const datesCache = new Map<number, number[]>();
  db.transaction(() => {
    for (const feed of opted) {
      for (const { route_idx } of db.prepare("SELECT route_idx FROM routes WHERE feed_id = ?").all(feed) as Array<{ route_idx: number }>) {
        const svcs = (services.all(route_idx) as Array<{ service_idx: number }>).map((r) => r.service_idx);
        if (svcs.length === 0) {
          ins.run(route_idx, 0, 0, null, null);
          continue;
        }
        let regular = 0;
        const last = [0, 0, 0, 0, 0, 0, 0];
        for (const s of svcs) {
          regular |= (mask.get(s) as { days: number } | undefined)?.days ?? 0;
          let ds = datesCache.get(s);
          if (!ds) datesCache.set(s, (ds = [...serviceDates(db, s)]));
          for (const d of ds) {
            const w = weekdayOf(d);
            if (d > last[w]!) last[w] = d;
          }
        }
        const lastDate = Math.max(...last);
        ins.run(route_idx, 1, regular, JSON.stringify(last), lastDate > 0 ? lastDate : null);
      }
    }
  })();
}

const THIN_SHARE = 0.1;
/** An operator or line with fewer trips than this on its fullest such weekday is left alone. */
const THIN_MIN_TRIPS = 10;
/** Running now: it has trips within this many days of the ingest. Seasonal services out of season are not thin. */
const THIN_RUNNING_DAYS = 21;

/** Weeks around the ingest that say what is usual now: a summer peak or an old exception does not. */
const USUAL_DAYS = 42;
/** A weekday is usual when this many of its dates in those weeks have at least half its fullest day's trips. */
const USUAL_MIN_DATES = 3;
/** The one weekday that is not may be a hole in the file (every Friday but the holidays) when its fullest day has this share of the busiest weekday's. */
const HOLE_MIN_SHARE = 0.4;

type GapFeed = Pick<StaticFeedConfig, "id" | "reportTimetableGaps" | "townInRouteId">;

/** The operator (one agency, one mode), or for feeds with reportTimetableGaps the line (of its town), whose thin days are counted together. */
const thinKey = (r: { agencyId: string; routeType: number; feedId: string; shortName: string | null; routeId: string }, feed: GapFeed | undefined): string => {
  const town = feed?.townInRouteId ? (new RegExp(feed.townInRouteId).exec(r.routeId)?.[1] ?? "") : "";
  return JSON.stringify([r.agencyId, r.routeType, ...(feed?.reportTimetableGaps ? [r.feedId, r.shortName, ...(town ? [town] : [])] : [])]);
};

/**
 * The trips usual on each weekday (Monday = 0), 0 where the operator does not normally run: a line that runs only at
 * weekends also runs on a holiday that falls on a Wednesday, and its other Wednesdays are not a hole.
 */
function usualByWeekday(perDay: Map<number, number>, today: number): number[] {
  const [from, to] = [addDays(today, -USUAL_DAYS), addDays(today, USUAL_DAYS)];
  const near = [0, 1, 2, 3, 4, 5, 6].map((w) => [...perDay].filter(([d]) => d >= from && d <= to && weekdayOf(d) === w).map(([, n]) => n));
  const most = near.map((ns) => Math.max(0, ...ns));
  const rare = near.map((ns, w) => ns.filter((n) => n >= most[w]! / 2).length < USUAL_MIN_DATES);
  const oneHole = rare.filter(Boolean).length === 1;
  return most.map((n, w) => (!rare[w] || (oneHole && n >= Math.max(...most) * HOLE_MIN_SHARE) ? n : 0));
}

/** Fills thin_service. Run after timetable repairs. `today`: YYYYMMDD. */
export function recordThinService(db: Database.Database, feeds: StaticFeedConfig[], today: number): void {
  const feedOf = new Map(feeds.map((f) => [f.id, f]));
  const groups = new Map<string, Map<number, number>>(); // key → service → trips
  for (const r of db
    .prepare("SELECT r.agency_id AS agencyId, r.route_type AS routeType, r.feed_id AS feedId, r.short_name AS shortName, r.route_id AS routeId, t.service_idx AS service, count(*) AS n FROM trips t JOIN routes r ON r.route_idx = t.route_idx GROUP BY 1, 2, 3, 4, 5, 6")
    .iterate() as Iterable<{ agencyId: string; routeType: number; feedId: string; shortName: string | null; routeId: string; service: number; n: number }>) {
    const key = thinKey(r, feedOf.get(r.feedId));
    const g = groups.get(key) ?? new Map<number, number>();
    groups.set(key, g.set(r.service, (g.get(r.service) ?? 0) + r.n));
  }
  const dates = new Map<number, number[]>();
  const [from, to] = [addDays(today, -THIN_RUNNING_DAYS), addDays(today, THIN_RUNNING_DAYS)];
  const ins = db.prepare("INSERT INTO thin_service (key, last_date, dates) VALUES (?, ?, ?)");
  db.transaction(() => {
    for (const [key, services] of groups) {
      const perDay = new Map<number, number>();
      for (const [s, n] of services) {
        let ds = dates.get(s);
        if (!ds) dates.set(s, (ds = [...serviceDates(db, s)]));
        for (const d of ds) perDay.set(d, (perDay.get(d) ?? 0) + n);
      }
      const usual = usualByWeekday(perDay, today);
      let last = 0;
      let running = false;
      for (const d of perDay.keys()) {
        if (d > last) last = d;
        if (d >= from && d <= to) running = true;
      }
      if (!running || Math.max(...perDay.values()) < THIN_MIN_TRIPS) continue;
      const thin: number[] = [];
      for (let d = today; d <= last; d = addDays(d, 1)) {
        const n = usual[weekdayOf(d)]!;
        if (n >= THIN_MIN_TRIPS && (perDay.get(d) ?? 0) < n * THIN_SHARE) thin.push(d);
      }
      ins.run(key, last, JSON.stringify(thin));
    }
  })();
}

/** Weekdays (Monday = 0) whose service lapsed long before the line's: [] when none. */
export function lapsedWeekdays(regularDays: number, lastByWeekday: number[], lastDate: number): number[] {
  const limit = addDays(lastDate, -LAPSE_MARGIN_DAYS);
  return [0, 1, 2, 3, 4, 5, 6].filter((w) => (regularDays & (1 << w)) !== 0 && lastByWeekday[w]! > 0 && lastByWeekday[w]! < limit);
}

/** A line of an opted feed published without any trip, and no other route of its feed with that short name has one. */
export interface LineWithoutTrips {
  routeId: string;
  shortName: string | null;
  longName: string | null;
  feedId: string;
}

/** A line whose published service ends on some weekdays long before it ends on others. */
export interface WeekdayLapse {
  routeId: string;
  shortName: string | null;
  longName: string | null;
  feedId: string;
  /** Lapsed weekdays, Monday = 0. */
  weekdays: number[];
  /** Last date with service on each lapsed weekday (YYYYMMDD), in the same order. */
  lastDates: number[];
  /** The line's last date with service (YYYYMMDD). */
  lineLastDate: number;
}

/** The lapses that apply on `date` (YYYYMMDD string): its weekday lapsed, after that weekday's last date, while the line runs. */
export function lapsesOn(lapses: WeekdayLapse[], date: string, routeIds?: Set<string>): Array<WeekdayLapse & { lastDate: number }> {
  const d = Number(date);
  const w = weekdayOf(d);
  return lapses.flatMap((l) => {
    const i = l.weekdays.indexOf(w);
    if (i < 0 || (routeIds && !routeIds.has(l.routeId))) return [];
    return d > l.lastDates[i]! && d <= l.lineLastDate ? [{ ...l, lastDate: l.lastDates[i]! }] : [];
  });
}

/**
 * The weekdays already lapsed on `today` (YYYYMMDD) or lapsing within LAPSE_MARGIN_DAYS; lines with none dropped. Lapses
 * months ahead (end-of-year trims of a feed that runs on) are left to the answers for those dates.
 */
export function lapsesStartingBy(lapses: WeekdayLapse[], today: string): WeekdayLapse[] {
  const limit = addDays(Number(today), LAPSE_MARGIN_DAYS);
  return lapses.flatMap((l) => {
    const keep = l.weekdays.map((_, i) => i).filter((i) => l.lastDates[i]! < limit);
    return keep.length ? [{ ...l, weekdays: keep.map((i) => l.weekdays[i]!), lastDates: keep.map((i) => l.lastDates[i]!) }] : [];
  });
}

/** A board's weekday-gap note: lines here whose published service on this weekday ended (store/gaps.ts). */
export interface TimetableGapNote {
  lines: string[];
  /** The weekday (Monday = 0) of the date asked about, which these lines' published service lacks. */
  weekdays: number[];
  /** Last date with service on this weekday, YYYY-MM-DD. */
  lastDate: string;
}

const isoDate = (ymd: number): string => `${String(ymd).slice(0, 4)}-${String(ymd).slice(4, 6)}-${String(ymd).slice(6, 8)}`;

/** Whether any feed of the region reports gaps. Other regions never query the gap tables: no extra store calls. */
export function reportsTimetableGaps(region: { staticFeeds?: ReadonlyArray<{ reportTimetableGaps?: boolean }> }): boolean {
  return region.staticFeeds?.some((f) => f.reportTimetableGaps === true) ?? false;
}

/** Weekday gaps on `date` (YYYYMMDD) of the given lines, grouped by weekdays and last date; [] for stores without gap data. */
export function timetableGapsAt(store: Pick<StaticStore, "weekdayLapses">, routeIds: Set<string>, date: string): TimetableGapNote[] {
  const lapses = lapsesOn(store.weekdayLapses?.() ?? [], date, routeIds);
  const groups = new Map<string, TimetableGapNote>();
  // Only the weekday of `date`: other lapsed weekdays may have ended on other dates.
  const weekday = weekdayOf(Number(date));
  for (const l of lapses) {
    const key = String(l.lastDate);
    const g = groups.get(key) ?? { lines: [], weekdays: [weekday], lastDate: isoDate(l.lastDate) };
    const name = l.shortName ?? l.routeId;
    if (!g.lines.includes(name)) g.lines.push(name);
    groups.set(key, g);
  }
  return [...groups.values()];
}

/** Lines whose published timetable cannot be taken at its word on a date. */
export interface ThinServiceNote {
  lines: string[];
  /** thin: nearly no service that day (thin_service). holiday: a public holiday the feed does not reflect (holidaysNotInTimetable). */
  kind: "thin" | "holiday";
}

/** Those of `routes`, on `date` (YYYYMMDD), except the lines another note already explains (`except`, by name). */
export function thinServiceAt(
  store: Pick<StaticStore, "thinService">,
  feeds: ReadonlyArray<GapFeed & Pick<StaticFeedConfig, "holidaysNotInTimetable">> | undefined,
  routes: Iterable<RouteRow>,
  date: string,
  except: ReadonlySet<string> = new Set(),
): ThinServiceNote[] {
  const thin = store.thinService?.();
  const lines = { thin: new Set<string>(), holiday: new Set<string>() };
  for (const r of routes) {
    const name = r.shortName || r.routeId;
    if (except.has(name)) continue;
    const feed = feeds?.find((f) => f.id === r.feedId);
    const t = thin?.get(thinKey(r, feed));
    if (t && (Number(date) > t.lastDate || t.dates.has(Number(date)))) lines.thin.add(name);
    else if (feed?.holidaysNotInTimetable?.dates.includes(date) && (feed.holidaysNotInTimetable.agencyIds?.includes(r.agencyId) ?? true)) lines.holiday.add(name);
  }
  return (["thin", "holiday"] as const).filter((k) => lines[k].size > 0).map((kind) => ({ kind, lines: [...lines[kind]].sort((a, b) => a.localeCompare(b, "en", { numeric: true })) }));
}
