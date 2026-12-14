/**
 * A fully SYNTHETIC GTFS-Fares v2 network at the scale of a real metropolitan fare system
 * (80 areas in 6 zone rings, 800 stops, ~25 000 fare_leg_rules), generated in code: no row comes
 * from any operator's data. Used by the public fare performance guards.
 */
import type { FareRegionConfig } from "../../src/config/types.js";
import type { FareTables } from "../../src/store/types.js";

const AREAS = 80;
const STOPS_PER_AREA = 10;
const RINGS = 6;
const ring = (a: number) => 1 + Math.floor((a * RINGS) / AREAS);
const areaId = (a: number) => `A${String(a).padStart(3, "0")}`;
export const synthStop = (a: number, i: number) => `SYN_${areaId(a)}_${i}`;
export const SYNTH_ROUTE = "SYN_R1";

let cached: FareTables | null = null;

export function syntheticFareTables(): FareTables {
  if (cached) return cached;
  const zonesBetween = (a: number, b: number) => Math.abs(ring(a) - ring(b)) + 1;
  const products: FareTables["fareProducts"] = [];
  for (let z = 1; z <= RINGS; z++) {
    products.push(
      { fareProductId: `SINGLE_${z}Z`, fareProductName: "Single", riderCategoryId: null, fareMediaId: "CARD", amountCents: 150 + 60 * z, currency: "EUR" },
      { fareProductId: `TEN_${z}Z`, fareProductName: "Ten trips", riderCategoryId: null, fareMediaId: "CARD", amountCents: 1000 + 500 * z, currency: "EUR" },
      { fareProductId: `MONTH_${z}Z`, fareProductName: "Monthly", riderCategoryId: "adult", fareMediaId: "CARD", amountCents: 3000 + 1500 * z, currency: "EUR" },
      { fareProductId: `YOUTH_${z}Z`, fareProductName: "Youth 90 days", riderCategoryId: "youth", fareMediaId: "CARD", amountCents: 4000 + 1000 * z, currency: "EUR" },
    );
  }
  const fareLegRules: FareTables["fareLegRules"] = [];
  for (let a = 0; a < AREAS; a++) {
    for (let b = 0; b < AREAS; b++) {
      const z = zonesBetween(a, b);
      for (const p of ["SINGLE", "TEN", "MONTH", "YOUTH"]) {
        fareLegRules.push({ legGroupId: `Z${z}_ALL`, networkId: "NET", fromAreaId: areaId(a), toAreaId: areaId(b), fromTimeframeGroupId: null, toTimeframeGroupId: null, fareProductId: `${p}_${z}Z`, rulePriority: null });
      }
    }
  }
  const stopAreas: FareTables["stopAreas"] = [];
  for (let a = 0; a < AREAS; a++) for (let i = 0; i < STOPS_PER_AREA; i++) stopAreas.push({ areaId: areaId(a), stopId: synthStop(a, i) });
  cached = {
    areas: Array.from({ length: AREAS }, (_, a) => ({ areaId: areaId(a), areaName: `Area ${a}` })),
    stopAreas,
    networks: [{ networkId: "NET", networkName: "Synthetic network" }],
    routeNetworks: [{ networkId: "NET", routeId: SYNTH_ROUTE }],
    fareMedia: [{ fareMediaId: "CARD", fareMediaName: "Card", fareMediaType: 2 }],
    riderCategories: [
      { riderCategoryId: "adult", riderCategoryName: "Adult", isDefault: true, eligibilityUrl: null },
      { riderCategoryId: "youth", riderCategoryName: "Under 30", isDefault: false, eligibilityUrl: "https://example.invalid/youth" },
    ],
    fareProducts: products,
    fareLegRules,
    fareLegJoinRules: [],
    fareTransferRules: Array.from({ length: RINGS }, (_, i) => ({
      fromLegGroupId: `Z${i + 1}_ALL`,
      toLegGroupId: `Z${i + 1}_ALL`,
      transferCount: 2,
      durationLimit: 3600 + 900 * i,
      durationLimitType: 1,
      fareTransferType: 0,
      fareProductId: null,
    })),
  };
  return cached;
}

const SRC = "https://example.invalid/synthetic-fares";
export const syntheticFares: FareRegionConfig = {
  feedId: "synthetic",
  daysPerMonth: 30,
  notes: [],
  outOfScope: [],
  products: [
    { productIdPattern: "/^SINGLE_/", kind: "single", trips: 1, validityDays: null, persons: 1, personal: false, notes: "Single.", sourceUrl: SRC },
    { productIdPattern: "/^TEN_/", kind: "multi-trip", trips: 10, validityDays: null, persons: 1, personal: false, notes: "Ten trips.", sourceUrl: SRC },
    { productIdPattern: "/^MONTH_/", kind: "period-pass", trips: null, validityDays: 30, persons: 1, personal: true, notes: "Monthly.", sourceUrl: SRC },
    { productIdPattern: "/^YOUTH_/", kind: "period-pass", trips: null, validityDays: 90, persons: 1, personal: true, notes: "Youth.", sourceUrl: SRC },
  ],
  matching: { emptyFieldSemantics: "wildcard", legGroupZonesPattern: "^Z(\\d+)_" },
};
