/**
 * The SYNTHETIC demo region (test/fixtures/region-demo/): a whole region as configuration only, shared by
 * the region-seam test and the geographic-coverage test. No real data.
 */
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RegionConfig } from "../../src/config/types.js";

export const DEMO_FEED_DIR = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/region-demo/feed");
export const BUS_NO_RT = "Beach Buses publishes no real-time data; all times are timetable times.";
export const RT_URL = "https://rt.example.invalid/demo/trip-updates.pb";

/** The whole region, as configuration. */
export const demoRegion: RegionConfig = {
  id: "demo-region",
  name: "Demo region (synthetic)",
  timezone: "Europe/Lisbon",
  bbox: [-9.3, 38.6, -9.0, 38.8],
  languages: ["pt", "en"],
  staticFeeds: [
    {
      id: "demo",
      description: "Synthetic demo feed (test fixture)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_DEMO_GTFS_PATH" }],
      idPrefix: null,
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: true,
      filterRationale: null,
    },
  ],
  realtimeFeeds: [
    {
      id: "demo-metro-tu",
      operatorId: "demo-metro",
      kind: "trip-updates",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: RT_URL },
      auth: { kind: "none" },
      ttlSeconds: 30,
      staleAfterSeconds: 300,
      sourceLabel: "Demo Metro GTFS-RT (synthetic)",
    },
  ],
  operators: [
    // Both operators own every id (un-prefixed feed); routes are told apart by agency_id.
    {
      id: "demo-metro",
      name: "Demo Metro",
      staticIdPrefixes: [""],
      agencyIds: ["DT"],
      realtimeFeedIds: ["demo-metro-tu"],
      resolution: { tripIdPrefix: "", stopIdPrefix: "", stopMatchByCode: false, delaySemantics: "delay-field", strategy: "identity (un-prefixed ids)" },
      purchaseChannel: { label: "Demo card", url: "https://example.invalid/demo" },
      noRealtimeReason: null,
    },
    {
      id: "demo-bus",
      name: "Beach Buses",
      staticIdPrefixes: [""],
      agencyIds: ["BB"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Demo card", url: "https://example.invalid/demo" },
      noRealtimeReason: BUS_NO_RT,
    },
  ],
  fares: {
    feedId: "demo",
    daysPerMonth: 30,
    notes: [],
    outOfScope: [],
    products: [
      { productIdPattern: "/^SINGLE_/", kind: "single", trips: 1, validityDays: null, persons: 1, personal: false, notes: "Single journey.", sourceUrl: "https://example.invalid/demo" },
      { productIdPattern: "UPGRADE", kind: "single", trips: 1, validityDays: null, persons: 1, personal: false, notes: "Zone upgrade on transfer.", sourceUrl: "https://example.invalid/demo" },
    ],
  },
  planner: {
    walkSpeedMps: 1.3,
    walkDetourFactor: 1.25,
    footpathRadiusM: 300,
    footpathMaxNeighbours: 10,
    minTransferSeconds: 60,
    accessRadiusM: 600,
    maxTransfers: 3,
    searchWindowSeconds: 2 * 3600,
  },
  // No realtimeCoverageBaseline: never measured.
};
