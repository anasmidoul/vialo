import { describe, expect, it } from "vitest";
import { addDays, localMidnightEpoch, parseGtfsTime, serviceTimeToEpoch, toLocal, weekdayIndex } from "../../src/core/time.js";

const TZ = "Europe/Madrid";
describe("time helpers", () => {
  it("parses GTFS times beyond 24h", () => {
    expect(parseGtfsTime("25:10:05")).toBe(25 * 3600 + 605);
    expect(parseGtfsTime("")).toBeNull();
    expect(parseGtfsTime("bad")).toBeNull();
  });
  it("round-trips local time in Europe/Madrid (CET, UTC+1 in December)", () => {
    // Renfe fixture header 1797021903 = 2026-12-11T20:45:03Z = 21:45:03 local.
    expect(toLocal(1797021903, TZ)).toEqual({ date: "20261211", seconds: 21 * 3600 + 45 * 60 + 3 });
    expect(serviceTimeToEpoch("20261211", 21 * 3600 + 45 * 60 + 3, TZ)).toBe(1797021903);
  });
  it("handles DST (CEST, UTC+2 in July)", () => {
    const mid = localMidnightEpoch("20260715", TZ);
    expect(new Date(mid * 1000).toISOString()).toBe("2026-07-14T22:00:00.000Z");
  });
  it("counts service time from noon minus 12h, so DST-change days keep wall-clock times", () => {
    const iso = (d: string, s: number) => new Date(serviceTimeToEpoch(d, s, TZ) * 1000).toISOString();
    // Spring forward 2027-03-28: 08:00 service time is 08:00 CEST (06:00Z), not 09:00.
    expect(iso("20270328", 8 * 3600)).toBe("2027-03-28T06:00:00.000Z");
    // Fall back 2027-10-31: 08:00 service time is 08:00 CET (07:00Z), not 07:00.
    expect(iso("20271031", 8 * 3600)).toBe("2027-10-31T07:00:00.000Z");
    // Past-midnight times on an ordinary day are unchanged.
    expect(iso("20261211", 25 * 3600)).toBe("2026-12-12T00:00:00.000Z");
  });
  it("adds days across month ends and gives weekday", () => {
    expect(addDays("20261231", 1)).toBe("20270101");
    expect(addDays("20261201", -1)).toBe("20261130");
    expect(weekdayIndex("20261211")).toBe(4); // Friday
  });
});
