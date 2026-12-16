/**
 * Per-feed ingest options and multi-feed id collisions (generic; synthetic feeds derived from the demo fixture):
 * frequencies "ignore", shared stops.txt between two feeds, colliding route/service/trip ids, wheelchair_boarding.
 */
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { RegionConfig, StaticFeedConfig } from "../../src/config/types.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore } from "../../src/store/sqlite-store.js";

const DEMO = resolve(import.meta.dirname, "../fixtures/region-demo/feed");

const feedCfg = (id: string, extra: Partial<StaticFeedConfig> = {}): StaticFeedConfig => ({
  id,
  description: "synthetic",
  sources: [],
  idPrefix: null,
  trimFields: true,
  includeRouteIdPattern: null,
  excludeAgencyIds: [],
  hasFares: false,
  filterRationale: null,
  ...extra,
});

const regionOf = (feeds: StaticFeedConfig[]): RegionConfig => ({
  id: `feedopts-${Math.random().toString(36).slice(2, 8)}`,
  name: "feed options",
  timezone: "Europe/Lisbon",
  bbox: [-9.3, 38.6, -9.0, 38.8],
  staticFeeds: feeds,
  realtimeFeeds: [],
  operators: [],
  fares: null,
  planner: {
    walkSpeedMps: 1.3, walkDetourFactor: 1.25, footpathRadiusM: 300, footpathMaxNeighbours: 10,
    minTransferSeconds: 60, accessRadiusM: 600, maxTransfers: 3, searchWindowSeconds: 7200,
  },
});

/** A copy of the demo feed with textual replacements applied to the named files. */
function variant(dir: string, name: string, edits: Record<string, Array<[RegExp, string]>> = {}): string {
  const out = join(dir, name);
  cpSync(DEMO, out, { recursive: true });
  for (const [file, subs] of Object.entries(edits)) {
    let text = readFileSync(join(out, file), "utf8");
    for (const [re, to] of subs) text = text.replace(re, to);
    writeFileSync(join(out, file), text);
  }
  return out;
}

const renameRoutes: Array<[RegExp, string]> = [[/^M1,/gm, "M1X,"], [/^B2,/gm, "B2X,"]];

describe("frequencies: ignore", () => {
  it("keeps each trip's own stop_times, expands nothing, counts and reports the ignored rows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-freqignore-"));
    const feed = variant(dir, "f");
    // Every trip also listed in an overlapping headway band (as some operators publish).
    writeFileSync(join(feed, "frequencies.txt"), "trip_id,start_time,end_time,headway_secs\nM1-0800,08:00:00,09:00:00,900\nM1-0815,08:00:00,09:00:00,900\n");
    const tripsInFile = readFileSync(join(feed, "trips.txt"), "utf8").trim().split("\n").length - 1;
    const region = regionOf([feedCfg("f", { frequencies: "ignore", filterRationale: "Bands only describe headways." })]);
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { f: feed } });
    const f = r.meta.feeds[0]!;
    expect(f.counts.frequencyRowsIgnored).toBe(2);
    expect(f.counts.frequencyTemplates).toBe(0);
    expect(f.counts.frequencyTripsExpanded).toBe(0);
    expect(f.warnings.some((w) => w.includes("2 row(s) not expanded") && w.includes("Bands only describe headways."))).toBe(true);
    expect(r.meta.totals.trips).toBe(tripsInFile);
    const s = openCurrentStore(region.id, dir);
    expect(s.database.prepare("SELECT count(*) AS n FROM trips WHERE trip_id LIKE '%#%'").get()).toEqual({ n: 0 });
    s.close();
  });

  it("default (expand) is unchanged: the same feed expands its templates", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-freqexpand-"));
    const feed = variant(dir, "f");
    writeFileSync(join(feed, "frequencies.txt"), "trip_id,start_time,end_time,headway_secs\nM1-0800,08:00:00,09:00:00,900\n");
    const r = await ingestRegion({ region: regionOf([feedCfg("f")]), dataDir: dir, offline: true, feedOverrides: { f: feed } });
    const f = r.meta.feeds[0]!;
    expect(f.counts.frequencyRowsIgnored).toBe(0);
    expect(f.counts.frequencyTripsExpanded).toBe(4);
    expect(f.warnings.some((w) => w.includes("not expanded"))).toBe(false);
  });
});

describe("two feeds sharing ids", () => {
  it("identical stops.txt: one row per stop, merges counted, both feeds' routes attached to the stop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-sharedstops-"));
    const a = variant(dir, "a");
    // Same stops, distinct routes/services/trips (like two networks of one authority sharing a stop registry).
    const b = variant(dir, "b", {
      "routes.txt": renameRoutes,
      "trips.txt": [[/^M1,WD,M1-/gm, "M1X,WDX,X-"], [/^B2,WD,B2-/gm, "B2X,WDX,XB-"]],
      "stop_times.txt": [[/^M1-/gm, "X-"], [/^B2-/gm, "XB-"]],
      "calendar.txt": [[/^WD,/gm, "WDX,"]],
      "calendar_dates.txt": [[/^WD,/gm, "WDX,"]],
    });
    const region = regionOf([feedCfg("a"), feedCfg("b")]);
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { a, b } });
    const [fa, fb] = r.meta.feeds;
    expect(fa!.counts.stopsKept).toBe(6);
    expect(fb!.counts.stopsKept).toBe(0);
    expect(fb!.counts.stopsMerged).toBe(6);
    expect(fb!.counts.idCollisions).toEqual({ routes: 0, services: 0, trips: 0 });
    expect(r.meta.totals.stops).toBe(6);
    const s = openCurrentStore(region.id, dir);
    const routes = s.routesServingStops(["RIV"]).map((x) => x.routeId).sort();
    expect(routes).toEqual(["M1", "M1X"]);
    expect(s.database.prepare("SELECT n_routes FROM stops WHERE stop_id = 'RIV'").get()).toEqual({ n_routes: 2 });
    expect(s.nearbyStops(38.715, -9.145, 50, 10).filter((x) => x.stopId === "RIV")).toHaveLength(1);
    s.close();
  });

  it("colliding route ids: the earlier route is kept, the later rows are counted and warned, never silently merged", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-routecoll-"));
    const a = variant(dir, "a");
    const b = variant(dir, "b", { "trips.txt": [[/,WD,/g, ",WDX,"], [/,M1-/g, ",X-"], [/,B2-/g, ",XB-"]], "calendar.txt": [[/^WD,/gm, "WDX,"]] });
    const r = await ingestRegion({ region: regionOf([feedCfg("a"), feedCfg("b")]), dataDir: dir, offline: true, feedOverrides: { a, b } });
    const fb = r.meta.feeds[1]!;
    expect(fb.counts.idCollisions.routes).toBe(2);
    expect(fb.counts.routesKept).toBe(0);
    expect(fb.warnings.some((w) => w.includes("route row(s) dropped") && w.includes("idPrefix"))).toBe(true);
  });

  it("colliding service ids: the later feed's trips are dropped and counted; the earlier calendar is not overwritten", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-servicecoll-"));
    const a = variant(dir, "a");
    // Same service id WD, but feed b's WD would run every day of 2030: it must not replace feed a's calendar.
    const b = variant(dir, "b", {
      "routes.txt": renameRoutes,
      "trips.txt": [[/^M1,/gm, "M1X,"], [/^B2,/gm, "B2X,"], [/,M1-/g, ",X-"], [/,B2-/g, ",XB-"]],
      "stop_times.txt": [[/^M1-/gm, "X-"], [/^B2-/gm, "XB-"]],
      "calendar.txt": [[/^WD,.*$/m, "WD,1,1,1,1,1,1,1,20300101,20301231"]],
    });
    const region = regionOf([feedCfg("a"), feedCfg("b")]);
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { a, b } });
    const fb = r.meta.feeds[1]!;
    const tripsB = readFileSync(join(b, "trips.txt"), "utf8").trim().split("\n").length - 1;
    expect(fb.counts.idCollisions.services).toBe(tripsB);
    expect(fb.counts.tripsKept).toBe(0);
    expect(fb.warnings.some((w) => w.includes("service_id already belongs to an earlier feed"))).toBe(true);
    const s = openCurrentStore(region.id, dir);
    expect(s.database.prepare("SELECT c.start_date, c.end_date FROM calendar c JOIN services v USING (service_idx) WHERE v.service_id = 'WD'").get()).toEqual({
      start_date: 20270101,
      end_date: 20271231,
    });
    s.close();
  });

  it("colliding trip ids: the later trips are dropped and counted, never appended to the earlier feed's trip", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-tripcoll-"));
    const a = variant(dir, "a");
    const b = variant(dir, "b", {
      "routes.txt": renameRoutes,
      "trips.txt": [[/^M1,WD,/gm, "M1X,WDX,"], [/^B2,WD,/gm, "B2X,WDX,"]],
      "calendar.txt": [[/^WD,/gm, "WDX,"]],
      "calendar_dates.txt": [[/^WD,/gm, "WDX,"]],
    });
    const region = regionOf([feedCfg("a"), feedCfg("b")]);
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { a, b } });
    const [fa, fb] = r.meta.feeds;
    expect(fb!.counts.idCollisions.trips).toBe(fa!.counts.tripsKept);
    expect(fb!.counts.stopTimesNonContiguous).toBe(0);
    expect(fb!.warnings.some((w) => w.includes("trip_id already belongs to an earlier feed"))).toBe(true);
    const s = openCurrentStore(region.id, dir);
    // Feed a's trips keep exactly their own stop_times.
    expect(s.tripStopTimes("M1-0800").map((x) => x.stopId)).toEqual(["CEN1", "RIV", "PAR"]);
    s.close();
  });
});

describe("fare_attributes.txt (GTFS-Fares v1)", () => {
  it("a header-only file is not reported as Fares v1 data", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-faresv1-"));
    const feed = variant(dir, "f");
    writeFileSync(join(feed, "fare_attributes.txt"), "fare_id,price,currency_type,payment_method,transfers\n");
    const r = await ingestRegion({ region: regionOf([feedCfg("f")]), dataDir: dir, offline: true, feedOverrides: { f: feed } });
    expect(r.meta.feeds[0]!.warnings.some((w) => w.startsWith("fares-v1-unsupported"))).toBe(false);
  });
});

describe("wheelchair_boarding", () => {
  it("is stored as published (0/1/2), NULL when absent or invalid", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-wheelchair-"));
    const feed = variant(dir, "f", {
      "stops.txt": [
        [/^stop_id,(.*)$/m, "stop_id,$1,wheelchair_boarding"],
        [/^(CEN,.*)$/m, "$1,1"],
        [/^(CEN1,.*)$/m, "$1,0"],
        [/^(RIV,.*)$/m, "$1,2"],
        [/^(PAR,.*)$/m, "$1,7"],
      ],
    });
    const region = regionOf([feedCfg("f")]);
    await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { f: feed } });
    const s = openCurrentStore(region.id, dir);
    const rows = s.database.prepare("SELECT stop_id, wheelchair_boarding AS w FROM stops ORDER BY stop_id").all();
    expect(rows).toEqual(
      expect.arrayContaining([
        { stop_id: "CEN", w: 1 },
        { stop_id: "CEN1", w: 0 },
        { stop_id: "RIV", w: 2 },
        { stop_id: "PAR", w: null },
      ]),
    );
    s.close();
  });
});

describe("times going backwards inside a trip", () => {
  it("the hop is left out of planning and counted per feed in a warning; the published row is kept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-backward-"));
    // RIV one hour before CEN1 (as a source with a wrong clock shift would publish it).
    const feed = variant(dir, "f", { "stop_times.txt": [[/^M1-0800,08:04:00,08:04:00,RIV,2$/m, "M1-0800,07:04:00,07:04:00,RIV,2"]] });
    const region = regionOf([feedCfg("f")]);
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { f: feed } });
    expect(r.meta.totals.connectionsDropped).toBe(1);
    expect(r.meta.feeds[0]!.warnings.filter((w) => w.startsWith("stop_times: 1 hop(s) in 1 trip(s) arrive at the next stop a minute or more before"))).toHaveLength(1);
    const s = openCurrentStore(region.id, dir);
    expect(s.database.prepare("SELECT count(*) AS n FROM stop_times st JOIN trips t USING (trip_idx) WHERE t.trip_id = 'M1-0800'").get()).toEqual({ n: 3 });
    s.close();
  });

  it("less than a minute backwards (sub-minute rounding): planned as a zero-duration hop, counted in its own warning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-subminute-"));
    // First stop departs 08:00:01, the next arrives 08:00:00 (as CRTM publishes many first hops).
    const feed = variant(dir, "f", {
      "stop_times.txt": [
        [/^M1-0800,08:00:00,08:00:00,CEN1,1$/m, "M1-0800,08:00:01,08:00:01,CEN1,1"],
        [/^M1-0800,08:04:00,08:04:00,RIV,2$/m, "M1-0800,08:00:00,08:00:00,RIV,2"],
      ],
    });
    const region = regionOf([feedCfg("f")]);
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { f: feed } });
    expect(r.meta.totals.connectionsDropped).toBe(0);
    const w = r.meta.feeds[0]!.warnings.filter((x) => x.startsWith("stop_times:"));
    expect(w).toHaveLength(1);
    expect(w[0]).toContain("1 hop(s) in 1 trip(s) arrive at the next stop less than a minute before");
    const s = openCurrentStore(region.id, dir);
    const hop = s.database
      .prepare("SELECT c.dep_time AS dep, c.arr_time AS arr FROM connections c JOIN trips t USING (trip_idx) WHERE t.trip_id = 'M1-0800' AND c.dep_seq = 1")
      .get();
    expect(hop).toEqual({ dep: 8 * 3600 + 1, arr: 8 * 3600 + 1 });
    s.close();
  });

  it("a clean feed gets no such warning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-forward-"));
    const region = regionOf([feedCfg("f")]);
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { f: variant(dir, "f") } });
    expect(r.meta.totals.connectionsDropped).toBe(0);
    expect(r.meta.feeds[0]!.warnings.some((w) => w.startsWith("stop_times:"))).toBe(false);
  });
});
