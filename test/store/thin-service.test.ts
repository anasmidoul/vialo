/**
 * Days on which an operator's published timetable is nearly empty (store/gaps.ts recordThinService): on 2026-12-30 the
 * ATM file had no metro on Fridays from 8 January and no TMB bus on Saturdays, and answers said only "no departure".
 */
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import type { StaticFeedConfig } from "../../src/config/types.js";
import { recordThinService, thinServiceAt } from "../../src/store/gaps.js";
import { BASE_DDL } from "../../src/store/schema.js";
import type { RouteRow, StaticStore } from "../../src/store/types.js";

const DAILY = 0b1111111;
const WORKDAYS = 0b0011111;
const TODAY = 20261230; // a Wednesday
interface Svc { days: number; from: number; to: number; with?: number[]; without?: number[]; trips: number; line?: string; routeId?: string }

function store(agencies: Record<string, Svc[]>, feeds: Array<Partial<StaticFeedConfig>> = [{ id: "f" }]) {
  const db = new Database(":memory:");
  db.exec(BASE_DDL);
  const routes = new Map<string, RouteRow>();
  let service = 0;
  let trip = 0;
  for (const [agency, services] of Object.entries(agencies)) {
    for (const s of services) {
      const id = s.routeId ?? `${agency}_${s.line ?? "1"}`;
      if (!routes.has(id)) {
        db.prepare("INSERT INTO routes (route_idx, route_id, agency_id, short_name, long_name, route_type, color, feed_id) VALUES (?, ?, ?, ?, NULL, 3, NULL, 'f')").run(routes.size, id, agency, s.line ?? "1");
        routes.set(id, { routeId: id, agencyId: agency, agencyName: agency, shortName: s.line ?? "1", longName: null, routeType: 3, color: null, feedId: "f" });
      }
      db.prepare("INSERT INTO calendar (service_idx, days, start_date, end_date) VALUES (?, ?, ?, ?)").run(service, s.days, s.from, s.to);
      for (const d of s.with ?? []) db.prepare("INSERT INTO calendar_dates (service_idx, date, exception_type) VALUES (?, ?, 1)").run(service, d);
      for (const d of s.without ?? []) db.prepare("INSERT INTO calendar_dates (service_idx, date, exception_type) VALUES (?, ?, 2)").run(service, d);
      const cols = (db.pragma("table_info(trips)") as Array<{ name: string; type: string; notnull: number }>).filter((c) => c.notnull || ["trip_idx", "trip_id", "route_idx", "service_idx"].includes(c.name));
      const ins = db.prepare(`INSERT INTO trips (${cols.map((c) => c.name).join(", ")}) VALUES (${cols.map((c) => `@${c.name}`).join(", ")})`);
      for (let i = 0; i < s.trips; i++) {
        const idx = trip++;
        const base = Object.fromEntries(cols.map((c) => [c.name, c.type === "TEXT" ? `t${idx}` : 0]));
        ins.run({ ...base, trip_idx: idx, trip_id: `t${idx}`, route_idx: [...routes.keys()].indexOf(id), service_idx: service });
      }
      service++;
    }
  }
  recordThinService(db, feeds as StaticFeedConfig[], TODAY);
  const rows = db.prepare("SELECT key, last_date, dates FROM thin_service").all() as Array<{ key: string; last_date: number; dates: string }>;
  const thin: Pick<StaticStore, "thinService"> = { thinService: () => new Map(rows.map((r) => [r.key, { lastDate: r.last_date, dates: new Set(JSON.parse(r.dates) as number[]) }])) };
  return (date: string, except?: Set<string>) => thinServiceAt(thin, feeds as StaticFeedConfig[], routes.values(), date, except);
}
const year = { from: 20261201, to: 20271231 };

describe("days with almost no published service", () => {
  it("a hole on one date is told, the same weekday a week later is not", () => {
    const at = store({ metro: [{ ...year, days: DAILY, without: [20270108], trips: 40 }, { from: 20270108, to: 20270108, days: DAILY, trips: 2 }] });
    expect(at("20270108")).toEqual([{ kind: "thin", lines: ["1"] }]);
    expect(at("20270115")).toEqual([]);
    expect(at("20270107")).toEqual([]);
    expect(at("20270108", new Set(["1"]))).toEqual([]); // another note already explains the line
  });

  it("an operator whose timetable ends is told from the day after", () => {
    const at = store({ town: [{ days: DAILY, from: 20261201, to: 20261231, trips: 40 }] });
    expect(at("20261231")).toEqual([]);
    expect(at("20270102")).toEqual([{ kind: "thin", lines: ["1"] }]);
  });

  it("nothing is told of a line that never runs on that weekday, runs less at weekends, is tiny, or is out of season", () => {
    const at = store({
      workdays: [{ ...year, days: WORKDAYS, trips: 40 }],
      weekends: [{ ...year, days: WORKDAYS, trips: 40, line: "2" }, { ...year, days: DAILY ^ WORKDAYS, trips: 6, line: "2" }],
      tiny: [{ days: DAILY, from: 20261201, to: 20261231, trips: 3, line: "3" }],
      summer: [{ days: DAILY, from: 20260701, to: 20260831, trips: 40, line: "4" }],
    });
    for (const d of ["20270102", "20270103", "20270104"]) expect(at(d)).toEqual([]);
  });

  it("a line of Sundays and holidays that also runs on a holiday Wednesday has no hole on the other Wednesdays", () => {
    const at = store({ op: [{ ...year, days: 0b1000000, with: [20270106, 20271208], trips: 40 }] });
    for (const d of ["20261230", "20270102", "20270113"]) expect(at(d)).toEqual([]);
  });

  it("the one weekday an every-day operator has only on holidays is a hole in the file", () => {
    const at = store({ metro: [{ ...year, days: DAILY ^ 0b0010000, with: [20261225, 20270101], trips: 40 }] });
    expect(at("20270108")).toEqual([{ kind: "thin", lines: ["1"] }]);
    expect(at("20270107")).toEqual([]);
  });

  it("two towns' lines of the same name do not hide each other's hole", () => {
    const towns: Svc[] = [{ ...year, days: DAILY, trips: 90, routeId: "9__1__001_" }, { ...year, days: DAILY, without: [20270107], trips: 20, routeId: "9__1__002_" }];
    expect(store({ op: towns }, [{ id: "f", reportTimetableGaps: true }])("20270107")).toEqual([]);
    expect(store({ op: towns }, [{ id: "f", reportTimetableGaps: true, townInRouteId: "__(\\d{3})_$" }])("20270107")).toEqual([{ kind: "thin", lines: ["1"] }]);
  });

  it("feeds that report gaps are looked at line by line, the others operator by operator", () => {
    const lines: Svc[] = [{ ...year, days: DAILY, trips: 90, line: "A" }, { ...year, days: DAILY, without: [20270107], trips: 20, line: "B" }];
    expect(store({ op: lines })("20270107")).toEqual([]);
    expect(store({ op: lines }, [{ id: "f", reportTimetableGaps: true }])("20270107")).toEqual([{ kind: "thin", lines: ["B"] }]);
  });

  it("a public holiday the feed does not know is told on that date only", () => {
    const at = store({ op: [{ ...year, days: DAILY, trips: 40 }] }, [{ id: "f", holidaysNotInTimetable: { dates: ["20270106"] } }]);
    expect(at("20270106")).toEqual([{ kind: "holiday", lines: ["1"] }]);
    expect(at("20270107")).toEqual([]);
    const some = store({ a: [{ ...year, days: DAILY, trips: 40, line: "A" }], b: [{ ...year, days: DAILY, trips: 40, line: "B" }] }, [{ id: "f", holidaysNotInTimetable: { dates: ["20270106"], agencyIds: ["b"] } }]);
    expect(some("20270106")).toEqual([{ kind: "holiday", lines: ["B"] }]);
  });

  it("stores built before the table say nothing", () => {
    expect(thinServiceAt({}, undefined, [], "20270106")).toEqual([]);
  });
});
