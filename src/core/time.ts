/**
 * Time helpers for GTFS service-day arithmetic in a region timezone.
 * Service-day seconds are measured from "noon minus 12h" of the service date, as GTFS defines it
 * (serviceDayStartEpoch). That equals local midnight except on DST-change days.
 */

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function formatter(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    dtfCache.set(tz, f);
  }
  return f;
}

/** Epoch seconds → local calendar date (YYYYMMDD) and seconds since local midnight. */
export function toLocal(epochSeconds: number, tz: string): { date: string; seconds: number } {
  const parts = formatter(tz).formatToParts(new Date(epochSeconds * 1000));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00";
  const date = `${get("year")}${get("month")}${get("day")}`;
  const seconds = Number(get("hour")) * 3600 + Number(get("minute")) * 60 + Number(get("second"));
  return { date, seconds };
}

/** Offset (seconds) of tz from UTC at a given instant. */
function tzOffsetSeconds(epochSeconds: number, tz: string): number {
  const { date, seconds } = toLocal(epochSeconds, tz);
  const asUtc = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))) / 1000 + seconds;
  return asUtc - epochSeconds;
}

/** Local midnight of a service date → epoch seconds. */
export function localMidnightEpoch(serviceDate: string, tz: string): number {
  const utcMidnight =
    Date.UTC(Number(serviceDate.slice(0, 4)), Number(serviceDate.slice(4, 6)) - 1, Number(serviceDate.slice(6, 8))) / 1000;
  // Two-pass to handle DST correctly at midnight.
  let guess = utcMidnight - tzOffsetSeconds(utcMidnight, tz);
  guess = utcMidnight - tzOffsetSeconds(guess, tz);
  return guess;
}

/**
 * Start of a GTFS service day: local noon minus 12 h (the GTFS reference point). This equals local
 * midnight except on DST-change days, where counting from midnight would shift every time by 1 h.
 */
const dayStartCache = new Map<string, number>();
export function serviceDayStartEpoch(serviceDate: string, tz: string): number {
  // Pure in (date, tz) and on every real-time resolution path (Intl is slow): cached, bounded.
  const key = `${serviceDate}|${tz}`;
  const hit = dayStartCache.get(key);
  if (hit !== undefined) return hit;
  if (dayStartCache.size > 4096) dayStartCache.clear();
  const v = computeServiceDayStart(serviceDate, tz);
  dayStartCache.set(key, v);
  return v;
}

function computeServiceDayStart(serviceDate: string, tz: string): number {
  const utcNoon =
    Date.UTC(Number(serviceDate.slice(0, 4)), Number(serviceDate.slice(4, 6)) - 1, Number(serviceDate.slice(6, 8))) / 1000 + 43200;
  const localNoon = utcNoon - tzOffsetSeconds(utcNoon - tzOffsetSeconds(utcNoon, tz), tz);
  return localNoon - 43200;
}

/** Service date + service-day seconds → epoch seconds. */
export function serviceTimeToEpoch(serviceDate: string, seconds: number, tz: string): number {
  return serviceDayStartEpoch(serviceDate, tz) + seconds;
}

/** "HH:MM:SS" (H may exceed 23) → seconds; null for empty/invalid. */
export function parseGtfsTime(value: string | undefined | null): number | null {
  if (!value) return null;
  const m = /^\s*(\d{1,3}):(\d{2}):(\d{2})\s*$/.exec(value);
  if (!m) return null;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** Seconds → "HH:MM" (hours may exceed 23, as in GTFS). */
export function formatServiceSeconds(seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** A walking duration in whole minutes; a non-zero walk that rounds to 0 reads "under 1 min", never "0 min". */
export const walkMinutes = (seconds: number): string => (seconds > 0 && seconds < 30 ? "under 1 min" : `${Math.round(seconds / 60)} min`);

/** YYYYMMDD naming a real calendar day (no month 13, no 30 February); never normalized into another date. */
export function isCalendarDate(d: string): boolean {
  if (!/^\d{8}$/.test(d)) return false;
  const [y, m, day] = [Number(d.slice(0, 4)), Number(d.slice(4, 6)), Number(d.slice(6, 8))];
  const t = new Date(Date.UTC(y, m - 1, day));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === day;
}

/** A service date as GTFS writes it (YYYYMMDD); anything else (missing, malformed) is not one. */
export const isServiceDate = (d: unknown): d is string => typeof d === "string" && /^\d{8}$/.test(d);

/** YYYYMMDD ± n days. */
export function addDays(serviceDate: string, n: number): string {
  const d = new Date(
    Date.UTC(Number(serviceDate.slice(0, 4)), Number(serviceDate.slice(4, 6)) - 1, Number(serviceDate.slice(6, 8)) + n),
  );
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
}

/** 0 = Monday … 6 = Sunday for a YYYYMMDD date. */
export function weekdayIndex(serviceDate: string): number {
  const d = new Date(
    Date.UTC(Number(serviceDate.slice(0, 4)), Number(serviceDate.slice(4, 6)) - 1, Number(serviceDate.slice(6, 8))),
  );
  return (d.getUTCDay() + 6) % 7;
}

export function isoFromEpoch(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString();
}
