/**
 * When a reminder fires: a fixed day, N days before a date (e.g. a pass's expiry), or a repeating day.
 * All times are wall-clock times in the reminder's time zone, so "09:00" stays 09:00 across DST changes.
 */
import { addDays, isCalendarDate, toLocal, tzOffsetSeconds, weekdayIndex } from "../core/time.js";

export type Repeat = "daily" | "weekly" | "monthly";

export type Schedule =
  | { type: "once"; date: string; time: string }
  | { type: "before_date"; date: string; daysBefore: number; time: string }
  | { type: "recurring"; repeat: Repeat; weekday?: number; dayOfMonth?: number; time: string };

/** Where a reminder's date came from. Only an official account connection may ever set "verified-account"; none exists. */
export type DateSource = "user-provided" | "verified-account";

/** "YYYY-MM-DD" → "YYYYMMDD", or null when it is not a real calendar day. */
export function compactDate(iso: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  const d = m ? `${m[1]}${m[2]}${m[3]}` : "";
  return m && isCalendarDate(d) ? d : null;
}

/** "HH:MM" (24 h) → minutes after midnight, or null. */
export function parseTime(t: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(t);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

/** A schedule's problem in words, or null when it is complete and valid. */
export function scheduleError(s: Schedule): string | null {
  if (parseTime(s.time) === null) return `time must be HH:MM, 24-hour (got "${s.time}")`;
  if (s.type !== "recurring") {
    if (!compactDate(s.date)) return `date must be a real day as YYYY-MM-DD (got "${s.date}")`;
    if (s.type === "before_date" && !(Number.isInteger(s.daysBefore) && s.daysBefore >= 0 && s.daysBefore <= 90)) return "days_before must be a whole number from 0 to 90";
    return null;
  }
  if (s.repeat === "weekly" && !(Number.isInteger(s.weekday) && s.weekday! >= 1 && s.weekday! <= 7)) return "a weekly reminder needs weekday 1 (Monday) to 7 (Sunday)";
  if (s.repeat === "monthly" && !(Number.isInteger(s.dayOfMonth) && s.dayOfMonth! >= 1 && s.dayOfMonth! <= 31)) return "a monthly reminder needs day_of_month 1 to 31";
  return null;
}

/**
 * Local wall-clock time → epoch seconds. A time skipped by the spring DST change (02:30 on the last
 * Sunday of March in Madrid) lands an hour off, on the nearest real instant.
 */
export function localToEpoch(date: string, minutes: number, tz: string): number {
  const asUtc = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6, 8))) / 1000 + minutes * 60;
  let guess = asUtc - tzOffsetSeconds(asUtc, tz);
  guess = asUtc - tzOffsetSeconds(guess, tz);
  return guess;
}

function daysInMonth(date: string): number {
  return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)), 0)).getUTCDate();
}

function matches(s: Extract<Schedule, { type: "recurring" }>, date: string): boolean {
  if (s.repeat === "daily") return true;
  if (s.repeat === "weekly") return weekdayIndex(date) + 1 === s.weekday;
  // Day 31 in a 30-day month fires on the 30th: the last day, not never.
  return Number(date.slice(6, 8)) === Math.min(s.dayOfMonth!, daysInMonth(date));
}

/** The first time the schedule fires strictly after `afterEpoch` (seconds), or null when it never fires again. */
export function nextOccurrence(s: Schedule, afterEpoch: number, tz: string): number | null {
  const minutes = parseTime(s.time)!;
  if (s.type !== "recurring") {
    const day = s.type === "before_date" ? addDays(compactDate(s.date)!, -s.daysBefore) : compactDate(s.date)!;
    const t = localToEpoch(day, minutes, tz);
    return t > afterEpoch ? t : null;
  }
  const start = toLocal(afterEpoch, tz).date;
  for (let i = 0; i <= 62; i++) {
    const day = addDays(start, i);
    if (!matches(s, day)) continue;
    const t = localToEpoch(day, minutes, tz);
    if (t > afterEpoch) return t;
  }
  return null;
}

/** "Thu 15 Jan 2027, 09:00 (Europe/Madrid)". */
export function formatLocal(epochSeconds: number, tz: string): string {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return `${f.format(new Date(epochSeconds * 1000))} (${tz})`;
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** The schedule in words: "3 days before 2027-01-18 at 09:00". */
export function describeSchedule(s: Schedule): string {
  if (s.type === "once") return `on ${s.date} at ${s.time}`;
  if (s.type === "before_date") return s.daysBefore === 0 ? `on ${s.date} at ${s.time}` : `${s.daysBefore} day${s.daysBefore === 1 ? "" : "s"} before ${s.date} at ${s.time}`;
  if (s.repeat === "daily") return `every day at ${s.time}`;
  if (s.repeat === "weekly") return `every ${WEEKDAYS[s.weekday! - 1]} at ${s.time}`;
  return `every month on day ${s.dayOfMonth}${s.dayOfMonth! > 28 ? " (or the month's last day)" : ""} at ${s.time}`;
}
