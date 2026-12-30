import type { RegionConfig } from "../config/types.js";
import { castillaYLeon } from "./castilla-y-leon.js";
import { catalonia } from "./catalonia.js";
import { madrid } from "./madrid.js";

/** Region served when TRANSIT_MCP_REGION is unset. */
export const DEFAULT_REGION_ID = catalonia.id;

/** Registry of known regions. Adding a region = adding an entry here (configuration only). */
const REGIONS: Record<string, RegionConfig> = {
  [catalonia.id]: catalonia,
  [madrid.id]: madrid,
  [castillaYLeon.id]: castillaYLeon,
};

/**
 * Operator identity must be unambiguous. Ids are attributed by route agency (`agencyIds`) first, then
 * by the LONGEST matching `staticIdPrefixes` entry. So two operators may share an identical prefix
 * (e.g. both `""`) only if both list `agencyIds` and those are disjoint; an agency id may belong to
 * one operator only; and an operator with no prefix needs `agencyIds`. Throws a descriptive error.
 */
export function validateRegion(region: RegionConfig): void {
  const errors: string[] = [];
  const ops = region.operators;
  const agencyOwner = new Map<string, string>();
  for (const o of ops) {
    if (o.staticIdPrefixes.length === 0 && !o.agencyIds?.length) {
      errors.push(`operator '${o.id}' has no staticIdPrefixes and no agencyIds, so nothing can be attributed to it`);
    }
    for (const a of o.agencyIds ?? []) {
      const prev = agencyOwner.get(a);
      if (prev && prev !== o.id) errors.push(`agency '${a}' is listed in agencyIds of both '${prev}' and '${o.id}'`);
      agencyOwner.set(a, o.id);
    }
  }
  for (let i = 0; i < ops.length; i++) {
    for (let j = i + 1; j < ops.length; j++) {
      const a = ops[i]!;
      const b = ops[j]!;
      const shared = a.staticIdPrefixes.filter((p) => b.staticIdPrefixes.includes(p));
      if (shared.length === 0) continue;
      if (!a.agencyIds?.length || !b.agencyIds?.length) {
        errors.push(
          `operators '${a.id}' and '${b.id}' share id prefix(es) ${shared.map((p) => JSON.stringify(p)).join(", ")} but ${!a.agencyIds?.length ? `'${a.id}'` : `'${b.id}'`} has no agencyIds: every shared id would go to whichever is listed first. Give both disjoint agencyIds, or distinct prefixes.`,
        );
      }
    }
  }
  const feedIds = new Set(region.staticFeeds.map((f) => f.id));
  const opIds = new Set(ops.map((o) => o.id));
  for (const a of region.attribution ?? []) {
    if (!Array.isArray(a.staticFeedIds) || !Array.isArray(a.realtimeOperatorIds) || typeof a.text !== "string" || a.text.trim() === "") {
      errors.push(`attribution '${a.id}' needs a text, staticFeedIds and realtimeOperatorIds`);
      continue;
    }
    for (const f of a.staticFeedIds) if (!feedIds.has(f)) errors.push(`attribution '${a.id}' names unknown static feed '${f}'`);
    for (const o of a.realtimeOperatorIds) if (!opIds.has(o)) errors.push(`attribution '${a.id}' names unknown operator '${o}'`);
  }
  if (errors.length) throw new Error(`Invalid region '${region.id}': ${errors.join("; ")}.`);
}

for (const r of Object.values(REGIONS)) validateRegion(r);

export function listRegions(): RegionConfig[] {
  return Object.values(REGIONS);
}

export function getRegion(id: string): RegionConfig {
  const r = REGIONS[id];
  if (!r) throw new Error(`Unknown region '${id}'. Known: ${Object.keys(REGIONS).join(", ")}`);
  return r;
}

/** Test/extension hook: register an additional region at runtime (e.g. from a config file). */
export function registerRegion(region: RegionConfig): void {
  validateRegion(region);
  REGIONS[region.id] = region;
}
