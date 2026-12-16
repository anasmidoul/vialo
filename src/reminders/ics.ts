/**
 * Reminders as an iCalendar file (RFC 5545) with an alarm on each event: once the user adds it to
 * their calendar, the calendar app notifies them, whether or not Vialo is running. Vialo cannot tell
 * whether the file was imported.
 *
 * A one-off reminder is written as an exact UTC instant. A repeating one is written in "floating" local
 * time (no time zone), which calendar apps read as the device's own zone: 09:00 stays 09:00 across DST
 * changes, and for a traveller it follows the phone's clock.
 */
import { toLocal } from "../core/time.js";
import { describeSchedule, nextOccurrence, type Schedule } from "./schedule.js";
import type { Reminder } from "./store.js";

const escapeText = (s: string): string => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** Folds a content line at 75 octets without splitting a UTF-8 character. */
function fold(line: string): string {
  const out: string[] = [];
  let cur = "";
  for (const ch of line) {
    const limit = out.length === 0 ? 75 : 74; // continuation lines start with a space
    if (Buffer.byteLength(cur + ch) > limit) {
      out.push(cur);
      cur = "";
    }
    cur += ch;
  }
  out.push(cur);
  return out.join("\r\n ");
}

const BYDAY = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];

function rrule(s: Schedule): string | null {
  if (s.type !== "recurring") return null;
  if (s.repeat === "daily") return "RRULE:FREQ=DAILY";
  if (s.repeat === "weekly") return `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[s.weekday! - 1]}`;
  const d = s.dayOfMonth!;
  // Day 29–31: the month's last day when it is shorter, as the reminder itself does.
  return d <= 28 ? `RRULE:FREQ=MONTHLY;BYMONTHDAY=${d}` : `RRULE:FREQ=MONTHLY;BYMONTHDAY=${Array.from({ length: d - 27 }, (_, i) => 28 + i).join(",")};BYSETPOS=-1`;
}

const utcStamp = (epoch: number): string => new Date(epoch * 1000).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");

/** The calendar for these reminders: each one's next occurrence (and its repeats), from `now` on. Reminders that never fire again are left out. */
export function remindersToIcs(reminders: Reminder[], now: number): { ics: string; included: string[] } {
  const events: string[] = [];
  const included: string[] = [];
  for (const r of reminders) {
    const first = nextOccurrence(r.schedule, now, r.timezone);
    if (first === null) continue;
    included.push(r.id);
    const rule = rrule(r.schedule);
    const local = toLocal(first, r.timezone);
    const hhmm = `${String(Math.floor(local.seconds / 3600)).padStart(2, "0")}${String(Math.floor((local.seconds % 3600) / 60)).padStart(2, "0")}00`;
    const source = r.dateSource === "verified-account" ? "date read from your account" : "dates provided by you, not checked against your transport-card account";
    events.push(
      "BEGIN:VEVENT",
      `UID:${r.id}@vialo`,
      `DTSTAMP:${utcStamp(now)}`,
      rule ? `DTSTART:${local.date}T${hhmm}` : `DTSTART:${utcStamp(first)}`,
      "DURATION:PT15M",
      `SUMMARY:${escapeText(r.title)}`,
      `DESCRIPTION:${escapeText(`Vialo reminder${r.passName ? ` (${r.passName})` : ""}: ${describeSchedule(r.schedule)}; ${source}.`)}`,
      ...(rule ? [rule] : []),
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      "TRIGGER:PT0M",
      `DESCRIPTION:${escapeText(r.title)}`,
      "END:VALARM",
      "END:VEVENT",
    );
  }
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Vialo//Reminders//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    ...events,
    "END:VCALENDAR",
  ];
  return { ics: lines.map(fold).join("\r\n") + "\r\n", included };
}
