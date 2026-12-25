/**
 * StaticFeedConfig.duplicateTrips on SYNTHETIC files shaped like the real ones (no NAP rows: the NAP licence asks that
 * redistributed data keep its licence): a regional consortium feed loaded first, with CRTM's habits (one agency, bare
 * line numbers, its own stop ids), then a national coach feed with ALSA's (route_short_name "ALSA - 712", 16-digit
 * stop ids a few dozen metres from the consortium's, one service per trip, first stop set-down none, last stop
 * pick-up none). Only a verified copy of the same bus is left out; every other coach trip loads whole.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { beforeAll, describe, expect, it } from "vitest";
import type { OperatorConfig, RegionConfig, StaticFeedConfig } from "../../src/config/types.js";
import { ingestRegion, lineLabelKey, type IngestResult } from "../../src/store/ingest.js";

const TZ = "Europe/Madrid";
const NOW = Date.parse("2026-12-17T09:00:00+01:00");

function write(dir: string, files: Record<string, string[]>): string {
  mkdirSync(dir, { recursive: true });
  for (const [f, rows] of Object.entries(files)) writeFileSync(join(dir, f), rows.join("\n") + "\n");
  return dir;
}

// Regional stops on a north-south road; the coach file's stops lie ~40 m east of them.
const LAT = [40.5, 40.55, 40.6];
const REG_STOPS = LAT.map((lat, i) => `par_${i + 1},PARADA ${i + 1},${lat},-3.7`);
const coachStop = (id: string, name: string, lat: number, lon: number) => `${id},,${name},,${lat.toFixed(8)},${lon.toFixed(8)},,,0,,Europe/Madrid`;
const C = ["0000100000000001", "0000100100000001", "0000100200000001"];
const C2_ONLY_DUPLICATE = "0000100100000002"; // next to PARADA 2, used only by the duplicate trip
const EXTRA = "0000100300000001"; // a stop only the coach serves, 1 km off the road
const FAR = ["0000200000000001", "0000200100000001"]; // a coach line far from any regional feed

type Trip = { id: string; route: string; service: string; stops: Array<[string, string]>; noPickup?: string };
const regional: Trip[] = [
  { id: "R712_0800", route: "712", service: "DAILY", stops: [["par_1", "08:00"], ["par_2", "08:10"], ["par_3", "08:24"]] },
  { id: "R712_1000", route: "712", service: "DAILY", stops: [["par_1", "10:00"], ["par_2", "10:10"], ["par_3", "10:24"]] },
  { id: "R712_1100", route: "712", service: "WEEKDAYS", stops: [["par_1", "11:00"], ["par_2", "11:10"], ["par_3", "11:24"]] },
  { id: "R712_1200", route: "712", service: "DAILY", stops: [["par_1", "12:00"], ["par_2", "12:10"], ["par_3", "12:24"]] },
  { id: "R712_1300", route: "712", service: "DAILY", stops: [["par_1", "13:00"], ["par_2", "13:10"], ["par_3", "13:24"]], noPickup: "par_2" },
];
// One service per trip, as ALSA publishes them.
const coach: Trip[] = [
  // the same bus as R712_0800: same line, same first departure, every stop within 50 m, ALSA's running times 6 min longer
  { id: "000000100000071200000001", route: "C712", service: "DAILY", stops: [[C[0]!, "08:00"], [C2_ONLY_DUPLICATE, "08:12"], [C[2]!, "08:30"]] },
  // same line, a departure the regional feed does not publish
  { id: "000000100000071200000002", route: "C712", service: "DAILY", stops: [[C[0]!, "09:00"], [C[1]!, "09:10"], [C[2]!, "09:24"]] },
  // same stops and time as R712_0800 but another line: another bus
  { id: "000000100000099900000001", route: "C999", service: "DAILY", stops: [[C[0]!, "08:00"], [C[1]!, "08:10"], [C[2]!, "08:24"]] },
  // R712_1000 plus a stop only the coach serves
  { id: "000000100000071200000003", route: "C712", service: "DAILY", stops: [[C[0]!, "10:00"], [C[1]!, "10:10"], [EXTRA, "10:15"], [C[2]!, "10:24"]] },
  // R712_1100 runs on weekdays only; the coach daily
  { id: "000000100000071200000004", route: "C712", service: "DAILY", stops: [[C[0]!, "11:00"], [C[1]!, "11:10"], [C[2]!, "11:24"]] },
  // R712_1200 with times 21 min apart at the last stop: not shown to be the same bus
  { id: "000000100000071200000005", route: "C712", service: "DAILY", stops: [[C[0]!, "12:00"], [C[1]!, "12:10"], [C[2]!, "12:45"]] },
  // R712_1300 does not pick up at the second stop; the coach does
  { id: "000000100000071200000006", route: "C712", service: "DAILY", stops: [[C[0]!, "13:00"], [C[1]!, "13:10"], [C[2]!, "13:24"]] },
  // a line far from any regional feed
  { id: "000000200000050000000001", route: "C500", service: "DAILY", stops: [[FAR[0]!, "08:00"], [FAR[1]!, "09:30"]] },
  // "ALSA - 92712", mapped to the regional "712" by labelAliases: the same bus as R712_1200
  { id: "000000100009271200000001", route: "C92712", service: "DAILY", stops: [[C[0]!, "12:00"], [C[1]!, "12:10"], [C[2]!, "12:24"]] },
  // mapped, but R712_1000 with the last stop 12 min later: not shown to be the same bus
  { id: "000000100009271200000002", route: "C92712", service: "DAILY", stops: [[C[0]!, "10:00"], [C[1]!, "10:10"], [C[2]!, "10:36"]] },
  // mapped, but R712_1000 by another road (a stop the regional line does not serve)
  { id: "000000100009271200000003", route: "C92712", service: "DAILY", stops: [[C[0]!, "10:00"], [EXTRA, "10:15"], [C[2]!, "10:24"]] },
  // "ALSA - 92999", not mapped: R712_1200's timetable under a label the regional feed does not use
  { id: "000000100009299900000001", route: "C92999", service: "DAILY", stops: [[C[0]!, "12:00"], [C[1]!, "12:10"], [C[2]!, "12:24"]] },
];
const DROPPED = [coach[0]!.id, coach[8]!.id];

function regionalFeed(dir: string): string {
  return write(dir, {
    "agency.txt": ["agency_id,agency_name,agency_url,agency_timezone", `REG,Regional Consortium,https://example.org,${TZ}`],
    "stops.txt": ["stop_id,stop_name,stop_lat,stop_lon", ...REG_STOPS],
    "routes.txt": ["route_id,agency_id,route_short_name,route_long_name,route_type", "8__712___,REG,712,NORTH - SOUTH,3"],
    "calendar.txt": [
      "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date",
      "DAILY,1,1,1,1,1,1,1,20261201,20280105",
      "WEEKDAYS,1,1,1,1,1,0,0,20261201,20280105",
    ],
    "trips.txt": ["route_id,service_id,trip_id", ...regional.map((t) => `8__712___,${t.service},${t.id}`)],
    "stop_times.txt": [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,pickup_type,drop_off_type",
      ...regional.flatMap((t) => t.stops.map(([s, hm], i) => `${t.id},${hm}:00,${hm}:00,${s},${i + 1},${t.noPickup === s ? 1 : 0},0`)),
    ],
  });
}

function coachFeed(dir: string): string {
  const east = 0.00047; // ~40 m
  return write(dir, {
    "agency.txt": ["agency_id,agency_name,agency_url,agency_timezone,agency_lang,agency_phone,agency_fare_url", `300,Synthetic Coach,http://example.invalid,${TZ},es,,`],
    "stops.txt": [
      "stop_id,stop_code,stop_name,stop_desc,stop_lat,stop_lon,zone_id,stop_url,location_type,parent_station,stop_timezone",
      ...C.map((id, i) => coachStop(id, `Road - Stop ${i + 1}`, LAT[i]!, -3.7 + east)),
      coachStop(C2_ONLY_DUPLICATE, "Road - Stop 2 (bis)", LAT[1]!, -3.7 - east),
      coachStop(EXTRA, "Village", 40.57, -3.688),
      coachStop(FAR[0]!, "Far North", 42.5, -5.5),
      coachStop(FAR[1]!, "Far South", 42.0, -5.6),
    ],
    "routes.txt": [
      "route_id,agency_id,route_short_name,route_long_name,route_desc,route_type,route_url,route_color,route_text_color",
      "C712,300,ALSA - 712,North - South,,3,,,",
      "C999,300,ALSA - 999,North - South Express,,3,,,",
      "C500,300,ALSA - Far-Sth,Far North-Far South,,3,,,",
      "C92712,300,ALSA - 92712,L712 North - South,,3,,,",
      "C92999,300,ALSA - 92999,L999 North - South,,3,,,",
    ],
    "trips.txt": ["route_id,service_id,trip_id,trip_headsign,trip_short_name,direction_id,block_id,shape_id", ...coach.map((t) => `${t.route},${t.id},${t.id},South,,0,,`)],
    "stop_times.txt": [
      "trip_id,arrival_time,departure_time,stop_id,stop_sequence,stop_headsign,pickup_type,drop_off_type,shape_dist_traveled",
      ...coach.flatMap((t) => t.stops.map(([s, hm], i) => `${t.id},${hm}:00,${hm}:00,${s},${i + 1},,${i === t.stops.length - 1 ? 1 : 0},${i === 0 ? 1 : 0},`)),
    ],
    "calendar.txt": ["service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date", ...coach.map((t) => `${t.id},1,1,1,1,1,1,1,20260101,20280101`)],
    // A day in the past that the regional feed does not cover changes nothing (days are compared from yesterday on).
    "calendar_dates.txt": ["service_id,date,exception_type", `${coach[0]!.id},20250601,1`],
  });
}

const cfg = (id: string, idPrefix: string, extra: Partial<StaticFeedConfig> = {}): StaticFeedConfig => ({
  id, description: "synthetic", sources: [], idPrefix, trimFields: true, includeRouteIdPattern: null, excludeAgencyIds: [],
  hasFares: false, filterRationale: null, ...extra,
});
const op = (id: string, prefix: string): OperatorConfig => ({
  id, name: id, staticIdPrefixes: [prefix], realtimeFeedIds: [], resolution: null, purchaseChannel: null, noRealtimeReason: null,
});
const region = (dedup: boolean): RegionConfig => ({
  id: `dup-${Math.random().toString(36).slice(2, 8)}`,
  name: "duplicates",
  timezone: TZ,
  bbox: [-6, 39, -3, 43],
  staticFeeds: [cfg("reg", "REG_"), cfg("coach", "ALSA_", dedup ? { duplicateTrips: { lineLabel: "^ALSA - (.+)$", labelAliases: { "92712": "712" } } } : {})],
  realtimeFeeds: [],
  operators: [op("regop", "REG_"), op("coachop", "ALSA_")],
  fares: null,
  planner: {
    walkSpeedMps: 1.2, walkDetourFactor: 1.3, footpathRadiusM: 400, footpathMaxNeighbours: 24,
    minTransferSeconds: 120, accessRadiusM: 800, maxTransfers: 4, searchWindowSeconds: 10800,
  },
});

async function build(dedup: boolean): Promise<{ db: Database.Database; result: IngestResult }> {
  const dir = mkdtempSync(join(tmpdir(), "transit-mcp-dup-"));
  const result = await ingestRegion({
    region: region(dedup),
    dataDir: join(dir, "data"),
    offline: true,
    now: NOW,
    feedOverrides: { reg: regionalFeed(join(dir, "reg")), coach: coachFeed(join(dir, "coach")) },
  });
  return { db: new Database(result.dbPath, { readonly: true }), result };
}

let on: { db: Database.Database; result: IngestResult };
let off: { db: Database.Database; result: IngestResult };
const trips = (db: Database.Database, feed: string) =>
  (db.prepare("SELECT trip_id FROM trips WHERE feed_id = ? ORDER BY trip_id").pluck().all(feed) as string[]).map((t) => t.replace(/^(ALSA|REG)_/, ""));

beforeAll(async () => {
  on = await build(true);
  off = await build(false);
}, 60_000);

describe("duplicateTrips (ALSA-shaped coach feed after a regional feed)", () => {
  it("leaves out only the verified copy of the regional bus, and keeps the regional copy", () => {
    expect(trips(off.db, "coach")).toHaveLength(coach.length);
    const kept = trips(on.db, "coach");
    expect(kept).toEqual(coach.map((t) => t.id).filter((id) => !DROPPED.includes(id)).sort());
    expect(trips(on.db, "reg")).toEqual(trips(off.db, "reg"));
    const report = on.result.meta.feeds.find((f) => f.feedId === "coach")!;
    expect(report.counts.tripsFiltered).toBe(2);
    expect(report.counts.tripsKept).toBe(coach.length - 2);
    expect(report.counts.tripsWithoutStopTimes).toBe(0);
    expect(report.warnings.join(" ")).toMatch(/2 trip\(s\) not loaded: a feed loaded before this one publishes the same bus/);
  });

  it("does not load a coach stop that only the left-out copy used", () => {
    const stop = (db: Database.Database, id: string) => db.prepare("SELECT count(*) FROM stops WHERE stop_id = ?").pluck().get(`ALSA_${id}`);
    expect(stop(off.db, C2_ONLY_DUPLICATE)).toBe(1);
    expect(stop(on.db, C2_ONLY_DUPLICATE)).toBe(0);
    expect(stop(on.db, C[1]!)).toBe(1);
  });

  it("keeps a distinct coach service on the same road: another departure, or another line at the same time", () => {
    expect(trips(on.db, "coach")).toEqual(expect.arrayContaining([coach[1]!.id, coach[2]!.id]));
  });

  it("keeps a partial copy whole: its own stop, its own days, times too far apart, a boarding the regional copy refuses", () => {
    const kept = trips(on.db, "coach");
    for (const t of coach.slice(3, 7)) expect(kept).toContain(t.id);
    const extra = on.db
      .prepare("SELECT count(*) FROM stop_times st JOIN trips t ON t.trip_idx = st.trip_idx JOIN stops s ON s.stop_idx = st.stop_idx WHERE t.trip_id = ? AND s.stop_id = ?")
      .pluck()
      .get(`ALSA_${coach[3]!.id}`, `ALSA_${EXTRA}`);
    expect(extra).toBe(1);
    // the daily coach still runs on Sunday 2026-12-20, when the regional 11:00 does not
    const days = on.db
      .prepare("SELECT c.days FROM trips t JOIN calendar c ON c.service_idx = t.service_idx WHERE t.trip_id = ?")
      .pluck()
      .get(`ALSA_${coach[4]!.id}`);
    expect(days).toBe(127);
  });

  it("keeps a coach line no regional feed publishes", () => {
    expect(trips(on.db, "coach")).toContain(coach[7]!.id);
  });

  it("compares a mapped label (labelAliases) as the regional line: the same bus is left out, a different one kept", () => {
    const kept = trips(on.db, "coach");
    expect(kept).not.toContain(coach[8]!.id);
    expect(kept).toEqual(expect.arrayContaining([coach[9]!.id, coach[10]!.id]));
  });

  it("keeps an unmapped label whole even on the regional line's timetable", () => {
    expect(trips(on.db, "coach")).toContain(coach[11]!.id);
  });

  it("changes nothing else: connections differ by the left-out trips' two hops each only", () => {
    const n = (db: Database.Database) => db.prepare("SELECT coalesce(sum(n), 0) FROM connection_blocks").pluck().get() as number;
    expect(n(off.db) - n(on.db)).toBe(4);
  });
});

describe("lineLabelKey", () => {
  it("reads a line as both publishers write it", () => {
    expect(lineLabelKey("712")).toBe("712");
    expect(lineLabelKey("212 CanBer")).toBe("212");
    expect(lineLabelKey("L-4 TorPqC")).toBe("4");
    expect(lineLabelKey("L1")).toBe("1");
    expect(lineLabelKey("L-5b C.P.E")).toBe("5b");
    expect(lineLabelKey("5B")).toBe("5b");
    expect(lineLabelKey("Les Borg-L")).toBe("les");
    expect(lineLabelKey("N202 MaAlc")).toBe("n202");
    expect(lineLabelKey(null)).toBe("");
  });
});
