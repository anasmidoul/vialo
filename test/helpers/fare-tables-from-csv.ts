/**
 * Test helper: parse a directory of GTFS-Fares v2 CSV files (e.g. the maintainer-only ATM tables) into
 * the same `FareTables` shape the real store produces.
 *
 * - Header names are trimmed (ATM's fare_transfer_rules.txt has a trailing-space header) and a
 *   UTF-8 BOM is stripped; CRLF and LF line endings are both accepted.
 * - Values are trimmed; empty strings become null.
 * - Amounts are converted to integer minor units directly from the decimal string, never through
 *   a float (see `decimalToCents`).
 */
import { RESTRICTED_FIXTURES } from "./restricted.js";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import type { FareTables } from "../../src/store/types.js";

type Row = Record<string, string>;

/**
 * atm-fares/ holds only what differs from the gtfs-slice copy of the same ATM tables (the FULL
 * stop_areas.txt); every other Fares v2 table is read from the single copy in gtfs-slice/atm/
 * (byte-identical rows, kept once). Both are maintainer-only (RESTRICTED_FIXTURES).
 */
function readCsv(dir: string, file: string): Row[] {
  let path = join(dir, file);
  if (!existsSync(path) && dir === ATM_FARES_DIR) path = join(GTFS_SLICE_ATM_DIR, file);
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/, "");
  return parse(text, {
    columns: (header: string[]) => header.map((h) => h.trim()),
    skip_empty_lines: true,
    trim: true,
    relax_column_count: true,
  }) as Row[];
}

function str(v: string | undefined): string | null {
  if (v === undefined) return null;
  const t = v.trim();
  return t === "" ? null : t;
}

function req(v: string | undefined, what: string): string {
  const s = str(v);
  if (s === null) throw new Error(`missing required value ${what}`);
  return s;
}

function int(v: string | undefined): number | null {
  const s = str(v);
  if (s === null) return null;
  if (!/^-?\d+$/.test(s)) throw new Error(`not an integer: "${s}"`);
  return Number.parseInt(s, 10);
}

/**
 * Exact decimal-string → integer cents. "13.00" → 1300, "00.00" → 0, "2.9" → 290, "45" → 4500.
 * Rejects more than `minorDigits` decimals rather than rounding (a fare is never invented).
 */
export function decimalToCents(amount: string, minorDigits = 2): number {
  const m = /^(-?)(\d+)(?:\.(\d*))?$/.exec(amount.trim());
  if (!m) throw new Error(`invalid amount "${amount}"`);
  const [, sign, whole, frac = ""] = m;
  if (frac.length > minorDigits) throw new Error(`amount "${amount}" has more than ${minorDigits} decimals`);
  const cents = Number.parseInt(whole!, 10) * 10 ** minorDigits + Number.parseInt(frac.padEnd(minorDigits, "0") || "0", 10);
  return sign === "-" ? -cents : cents;
}

export function fareTablesFromCsvDir(dir: string): FareTables {
  // A missing directory (e.g. the maintainer-only ATM tables in a public clone) must fail, never yield empty tables.
  if (!existsSync(join(dir, "fare_products.txt")) && !(dir === ATM_FARES_DIR && existsSync(join(GTFS_SLICE_ATM_DIR, "fare_products.txt")))) {
    throw new Error(`no GTFS-Fares v2 tables in ${dir}`);
  }
  return {
    areas: readCsv(dir, "areas.txt").map((r) => ({ areaId: req(r.area_id, "area_id"), areaName: str(r.area_name) })),
    stopAreas: readCsv(dir, "stop_areas.txt").map((r) => ({
      areaId: req(r.area_id, "area_id"),
      stopId: req(r.stop_id, "stop_id"),
    })),
    networks: readCsv(dir, "networks.txt").map((r) => ({
      networkId: req(r.network_id, "network_id"),
      networkName: str(r.network_name),
    })),
    routeNetworks: readCsv(dir, "route_networks.txt").map((r) => ({
      networkId: req(r.network_id, "network_id"),
      routeId: req(r.route_id, "route_id"),
    })),
    fareMedia: readCsv(dir, "fare_media.txt").map((r) => ({
      fareMediaId: req(r.fare_media_id, "fare_media_id"),
      fareMediaName: str(r.fare_media_name),
      fareMediaType: int(r.fare_media_type),
    })),
    riderCategories: readCsv(dir, "rider_categories.txt").map((r) => ({
      riderCategoryId: req(r.rider_category_id, "rider_category_id"),
      riderCategoryName: str(r.rider_category_name) ?? req(r.rider_category_id, "rider_category_id"),
      isDefault: int(r.is_default_fare_category) === 1,
      eligibilityUrl: str(r.eligibility_url),
    })),
    fareProducts: readCsv(dir, "fare_products.txt").map((r) => ({
      fareProductId: req(r.fare_product_id, "fare_product_id"),
      fareProductName: str(r.fare_product_name),
      riderCategoryId: str(r.rider_category_id),
      fareMediaId: str(r.fare_media_id),
      amountCents: decimalToCents(req(r.amount, "amount")),
      currency: req(r.currency, "currency"),
    })),
    fareLegRules: readCsv(dir, "fare_leg_rules.txt").map((r) => ({
      legGroupId: str(r.leg_group_id),
      networkId: str(r.network_id),
      fromAreaId: str(r.from_area_id),
      toAreaId: str(r.to_area_id),
      fromTimeframeGroupId: str(r.from_timeframe_group_id),
      toTimeframeGroupId: str(r.to_timeframe_group_id),
      fareProductId: req(r.fare_product_id, "fare_product_id"),
      rulePriority: int(r.rule_priority),
    })),
    fareLegJoinRules: readCsv(dir, "fare_leg_join_rules.txt").map((r) => ({
      fromNetworkId: req(r.from_network_id, "from_network_id"),
      toNetworkId: req(r.to_network_id, "to_network_id"),
      fromStopId: str(r.from_stop_id),
      toStopId: str(r.to_stop_id),
    })),
    fareTransferRules: readCsv(dir, "fare_transfer_rules.txt").map((r) => ({
      fromLegGroupId: str(r.from_leg_group_id),
      toLegGroupId: str(r.to_leg_group_id),
      transferCount: int(r.transfer_count),
      durationLimit: int(r.duration_limit),
      durationLimitType: int(r.duration_limit_type),
      fareTransferType: int(r.fare_transfer_type) ?? 0,
      fareProductId: str(r.fare_product_id),
    })),
  };
}

export const ATM_FARES_DIR = join(RESTRICTED_FIXTURES, "atm-fares");
const GTFS_SLICE_ATM_DIR = join(RESTRICTED_FIXTURES, "gtfs-slice", "atm");
