/** Review cycle 1 (#6, #8, #9): untrusted-feed guards and the static service horizon. */
import { appendFileSync, cpSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { ingestRegion, MAX_FREQUENCY_TRIPS_PER_TEMPLATE, type IngestResult } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";

const DEMO = resolve(import.meta.dirname, "../fixtures/region-demo/feed");

const region: RegionConfig = {
  id: "untrusted-test",
  name: "untrusted",
  timezone: "Europe/Lisbon",
  bbox: [-9.3, 38.6, -9.0, 38.8],
  staticFeeds: [
    {
      id: "demo",
      description: "synthetic",
      sources: [],
      idPrefix: "D_",
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: true,
      filterRationale: null,
    },
  ],
  realtimeFeeds: [],
  operators: [],
  fares: null,
  planner: {
    walkSpeedMps: 1.3, walkDetourFactor: 1.25, footpathRadiusM: 300, footpathMaxNeighbours: 10,
    minTransferSeconds: 60, accessRadiusM: 600, maxTransfers: 3, searchWindowSeconds: 7200,
  },
};

let result: IngestResult;
let store: SqliteStore;

beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), "tmcp-untrusted-"));
  const feed = join(dir, "feed");
  cpSync(DEMO, feed, { recursive: true });
  // 1-second headway over 2 h → 7200 expansions of one template trip
  writeFileSync(join(feed, "frequencies.txt"), "trip_id,start_time,end_time,headway_secs\nM1-0800,08:00:00,10:00:00,1\n");
  // a product with no currency, and one with a bogus currency
  appendFileSync(join(feed, "fare_products.txt"), "NOCUR,No currency,,CARD,1.00,\nBADCUR,Bad currency,,CARD,1.00,euro\n");
  // Review cycle 2: minor units per currency, negative and over-precise amounts, a Fares v1 file.
  appendFileSync(
    join(feed, "fare_products.txt"),
    "YEN,Yen ticket,,CARD,210,JPY\nDINAR,Dinar ticket,,CARD,0.725,KWD\nDINAR4,Dinar 4dp,,CARD,0.7255,KWD\n" +
      "YENFRAC,Yen with cents,,CARD,210.5,JPY\nNEG,Negative,,CARD,-2.00,GBP\nEUR3,Euro 3dp,,CARD,1.005,EUR\nEURZ,Euro trailing zero,,CARD,1.650,EUR\n",
  );
  writeFileSync(join(feed, "fare_attributes.txt"), "fare_id,price,currency_type,payment_method,transfers\nF1,1.50,EUR,0,0\n");
  result = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { demo: feed } });
  store = openCurrentStore(region.id, dir);
});

describe("untrusted feed guards", () => {
  it("caps frequencies.txt expansion per template and reports the rejections", () => {
    const f = result.meta.feeds[0]!;
    expect(f.counts.frequencyTripsExpanded).toBe(MAX_FREQUENCY_TRIPS_PER_TEMPLATE);
    expect(f.counts.frequencyTripsRejected).toBe(7200 - MAX_FREQUENCY_TRIPS_PER_TEMPLATE);
    expect(f.warnings.some((w) => w.includes("D_M1-0800") && w.includes("frequencies"))).toBe(true);
    const n = store.database.prepare("SELECT count(*) AS n FROM trips WHERE trip_id LIKE 'D_M1-0800#%'").get() as { n: number };
    expect(n.n).toBe(MAX_FREQUENCY_TRIPS_PER_TEMPLATE);
  });

  it("caps frequencies.txt expansion per FEED as well, counting every dropped trip, with one warning", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-freqfeed-"));
    const feed = join(dir, "feed");
    cpSync(DEMO, feed, { recursive: true });
    // 5 templates × 60 expansions (1 h at 60 s) = 300 trips, against a per-feed budget of 100.
    const tpl = ["M1-0800", "M1-0815", "M1-0830", "M1-0845", "M1-0900"];
    writeFileSync(join(feed, "frequencies.txt"), "trip_id,start_time,end_time,headway_secs\n" + tpl.map((t) => `${t},06:00:00,07:00:00,60\n`).join(""));
    const r = await ingestRegion({ region, dataDir: dir, offline: true, feedOverrides: { demo: feed }, limits: { frequencyTripsPerFeed: 100 } });
    const f = r.meta.feeds[0]!;
    expect(f.counts.frequencyTemplates).toBe(5);
    expect(f.counts.frequencyTripsExpanded).toBe(100);
    expect(f.counts.frequencyTripsRejected).toBe(200);
    const feedWarnings = f.warnings.filter((w) => w.includes("the feed expands to more than 100 trips"));
    expect(feedWarnings).toHaveLength(1);
    expect(f.warnings.some((w) => w.includes("per template") || w.includes("expands to more than 2000"))).toBe(false);
    const s = openCurrentStore(region.id, dir);
    const n = s.database.prepare("SELECT count(*) AS n FROM trips WHERE trip_id LIKE '%#%'").get() as { n: number };
    expect(n.n).toBe(100);
    s.close();
  });

  it("never defaults a missing/invalid currency: the row is rejected with a warning", () => {
    const f = result.meta.feeds[0]!;
    const ids = store.fareTables().fareProducts.map((p) => p.fareProductId);
    expect(ids).not.toContain("D_NOCUR");
    expect(ids).not.toContain("D_BADCUR");
    expect(ids).toContain("D_SINGLE_1Z");
    expect(store.fareTables().fareProducts.every((p) => /^[A-Z]{3}$/.test(p.currency))).toBe(true);
    expect(f.warnings.filter((w) => /currency/.test(w))).toHaveLength(2);
    expect(f.counts.fareRowsRejected).toBeGreaterThanOrEqual(2);
  });

  it("reports each feed's service-date horizon and id prefix", () => {
    expect(store.feedServiceRanges()).toEqual([
      { feedId: "demo", idPrefix: "D_", firstServiceDate: "20270101", lastServiceDate: "20271231" },
    ]);
  });

  it("parses amounts in each currency's minor units, exactly (JPY 0, KWD 3, EUR 2 decimals)", () => {
    const by = new Map(store.fareTables().fareProducts.map((p) => [p.fareProductId, p]));
    expect(by.get("D_YEN")).toMatchObject({ amountCents: 210, currency: "JPY" });
    expect(by.get("D_DINAR")).toMatchObject({ amountCents: 725, currency: "KWD" });
    expect(by.get("D_EURZ")).toMatchObject({ amountCents: 165, currency: "EUR" });
    expect(by.get("D_SINGLE_1Z")).toMatchObject({ amountCents: 165, currency: "GBP" });
  });

  it("rejects over-precise and negative amounts with a warning, never rounding", () => {
    const f = result.meta.feeds[0]!;
    const ids = store.fareTables().fareProducts.map((p) => p.fareProductId);
    for (const id of ["D_DINAR4", "D_YENFRAC", "D_NEG", "D_EUR3"]) expect(ids).not.toContain(id);
    expect(f.warnings.some((w) => w.includes("DINAR4") && /more than 3 decimal/.test(w))).toBe(true);
    expect(f.warnings.some((w) => w.includes("YENFRAC") && /more than 0 decimal/.test(w))).toBe(true);
    expect(f.warnings.some((w) => w.includes("EUR3") && /more than 2 decimal/.test(w))).toBe(true);
    expect(f.warnings.some((w) => w.includes("NEG") && /negative/.test(w))).toBe(true);
  });

  it("warns that a GTFS-Fares v1 fare_attributes.txt is not supported", () => {
    const f = result.meta.feeds[0]!;
    expect(f.warnings.some((w) => /fare_attributes\.txt \(GTFS-Fares v1\), which is not supported; only Fares v2 is evaluated/.test(w))).toBe(true);
  });
});
