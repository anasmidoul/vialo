import { describe, expect, it } from "vitest";
import { remindersToIcs } from "../../src/reminders/ics.js";
import { localToEpoch, nextOccurrence, scheduleError, type Schedule } from "../../src/reminders/schedule.js";
import type { Reminder } from "../../src/reminders/store.js";

const TZ = "Europe/Madrid";
const at = (iso: string) => Date.parse(iso) / 1000;
const iso = (epoch: number | null) => (epoch === null ? null : new Date(epoch * 1000).toISOString());

describe("reminder schedules (Europe/Madrid wall-clock times)", () => {
  it("before_date counts days back from the date and keeps the local time", () => {
    const s: Schedule = { type: "before_date", date: "2027-01-18", daysBefore: 3, time: "09:00" };
    expect(iso(nextOccurrence(s, at("2027-01-01T00:00:00Z"), TZ))).toBe("2027-01-15T08:00:00.000Z"); // CET = UTC+1
    expect(nextOccurrence(s, at("2027-01-15T08:00:00Z"), TZ)).toBeNull(); // fired: never again
  });

  it("09:00 stays 09:00 across the spring DST change", () => {
    const daily: Schedule = { type: "recurring", repeat: "daily", time: "09:00" };
    expect(iso(nextOccurrence(daily, at("2027-03-27T09:00:00Z"), TZ))).toBe("2027-03-28T07:00:00.000Z"); // CEST = UTC+2
    expect(iso(nextOccurrence(daily, at("2027-03-26T12:00:00Z"), TZ))).toBe("2027-03-27T08:00:00.000Z");
  });

  it("a monthly day 31 falls on the last day of shorter months", () => {
    const s: Schedule = { type: "recurring", repeat: "monthly", dayOfMonth: 31, time: "08:30" };
    expect(iso(nextOccurrence(s, at("2027-02-01T00:00:00Z"), TZ))).toBe("2027-02-28T07:30:00.000Z");
    expect(iso(nextOccurrence(s, at("2027-02-28T08:00:00Z"), TZ))).toBe("2027-03-31T06:30:00.000Z");
  });

  it("weekly picks the next matching weekday (1 = Monday)", () => {
    const s: Schedule = { type: "recurring", repeat: "weekly", weekday: 1, time: "07:00" };
    // Wed 2027-01-06 → Mon 2027-01-11
    expect(iso(nextOccurrence(s, at("2027-01-06T10:00:00Z"), TZ))).toBe("2027-01-11T06:00:00.000Z");
  });

  it("a once reminder in the past never fires", () => {
    expect(nextOccurrence({ type: "once", date: "2026-12-01", time: "09:00" }, at("2026-12-16T00:00:00Z"), TZ)).toBeNull();
  });

  it("refuses incomplete or impossible schedules", () => {
    expect(scheduleError({ type: "once", date: "2027-02-30", time: "09:00" })).toMatch(/real day/);
    expect(scheduleError({ type: "once", date: "2027-02-01", time: "25:00" })).toMatch(/HH:MM/);
    expect(scheduleError({ type: "recurring", repeat: "weekly", time: "09:00" })).toMatch(/weekday/);
    expect(scheduleError({ type: "before_date", date: "2027-01-18", daysBefore: 91, time: "09:00" })).toMatch(/0 to 90/);
    expect(scheduleError({ type: "before_date", date: "2027-01-18", daysBefore: 3, time: "09:00" })).toBeNull();
  });

  it("localToEpoch is exact on both sides of the autumn change", () => {
    expect(iso(localToEpoch("20271030", 600, TZ))).toBe("2027-10-30T08:00:00.000Z");
    expect(iso(localToEpoch("20271031", 600, TZ))).toBe("2027-10-31T09:00:00.000Z");
  });
});

describe("calendar file", () => {
  const base: Omit<Reminder, "id" | "schedule" | "title"> = {
    passName: "T-usual",
    timezone: TZ,
    dateSource: "user-provided",
    channels: ["calendar"],
    status: "active",
    createdAt: 0,
    updatedAt: 0,
    cursor: 0,
    calendarExportedAt: null,
    finishedAt: null,
    subject: null,
    source: null,
  };
  const now = at("2027-01-01T00:00:00Z");

  it("a one-off event at its exact UTC instant, with an alarm, CRLF lines of at most 75 octets", () => {
    const r: Reminder = { ...base, id: "a1", title: "Renovar la T-usual, ¡ojo! con acentos y una descripción bastante larga para plegar", schedule: { type: "before_date", date: "2027-01-18", daysBefore: 3, time: "09:00" } };
    const { ics, included } = remindersToIcs([r], now);
    expect(included).toEqual(["a1"]);
    expect(ics).toContain("DTSTART:20270115T080000Z"); // 09:00 in Madrid
    expect(ics).toContain("BEGIN:VALARM");
    expect(ics).toContain("Renovar la T-usual\\, ¡ojo!");
    expect(ics).toContain("not checked against your transport-card account");
    expect(ics.endsWith("\r\n")).toBe(true);
    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
  });

  it("repeats in floating local time with an RRULE whose monthly day 29–31 clamps like the reminder", () => {
    const r: Reminder = { ...base, id: "m31", title: "Recargar", schedule: { type: "recurring", repeat: "monthly", dayOfMonth: 31, time: "08:30" } };
    const { ics } = remindersToIcs([r], now);
    expect(ics).toContain("RRULE:FREQ=MONTHLY;BYMONTHDAY=28,29,30,31;BYSETPOS=-1");
    expect(ics).toContain("DTSTART:20270131T083000\r\n");
  });

  it("leaves out reminders that never fire again", () => {
    const r: Reminder = { ...base, id: "old", title: "x", schedule: { type: "once", date: "2026-12-01", time: "09:00" } };
    expect(remindersToIcs([r], now).included).toEqual([]);
  });
});
