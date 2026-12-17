/**
 * Shared query-plan guard: EXPLAIN QUERY PLAN every hot query and list any step that SCANs a large
 * table (instead of SEARCHing it via an index / the R*Tree / FTS). Used by the main suite (fixture
 * store) and by test:perf (real store).
 */
import type Database from "better-sqlite3";
import { HOT_QUERIES } from "../../src/store/sqlite-store.js";

export const LARGE_TABLES = ["stop_times", "connections", "connection_blocks", "stop_areas", "calendar_dates", "trips", "stops", "footpaths", "stop_routes"];

export const PLAN_PARAMS: Record<keyof typeof HOT_QUERIES, unknown[]> = {
  stopById: ["x"],
  stopByIdx: [1],
  stopsByCode: ["1"],
  childStops: ["x"],
  wheelchair: ["x"],
  nearby: [41, 42, 2, 3],
  fts: ['"catalunya"*', 10],
  routeById: ["x"],
  routesServingStop: [1],
  tripById: ["x"],
  tripsByShortName: ["00190"],
  stopPlaces: [],
  tripIdByIdx: [1],
  tripStopTimes: [1],
  serviceIdx: ["x"],
  calendarOf: [1],
  calendarDateOf: [1, 20261211],
  calendarActiveRange: [20261211, 20261211],
  calendarDatesOn: [20261211],
  departures: [1, 0, 3600],
  connections: [64, 127],
  footpaths: [1],
};

/** Plan steps of one hot query that scan a large table; [] when fully index-backed. */
export function largeTableScans(db: Database.Database, name: keyof typeof HOT_QUERIES): { scans: string[]; plan: string[] } {
  const plan = (db.prepare(`EXPLAIN QUERY PLAN ${HOT_QUERIES[name]}`).all(...PLAN_PARAMS[name]) as Array<{ detail: string }>).map((p) => p.detail);
  const scans = plan.filter((d) => {
    const m = /^SCAN (\w+)/.exec(d);
    return m !== null && LARGE_TABLES.includes(m[1]!);
  });
  return { scans, plan };
}
