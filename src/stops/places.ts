/**
 * Place-level help for stop resolution, from the region's station register (store.stopPlaces) and
 * name vocabulary: stations of one register code (one station published by several feeds), the
 * stations of a municipality, the operator's commercial groups, whole-query aliases, and spelling
 * suggestions. Nothing here picks a stop: it only groups and suggests.
 */
import type { RegionConfig } from "../config/types.js";
import { placeIndexOf, type PlaceIndex } from "../store/place-catalogue.js";
import type { StaticStore, StopPlaceRow } from "../store/types.js";
import { compileVocabulary, nameTokens, normalizeName } from "../store/text.js";

const fold = (s: string) => normalizeName(s);

/** The station register's index, only in a region that joins one (no store call otherwise). */
function placeIndex(region: RegionConfig, store: StaticStore): PlaceIndex | null {
  return region.placeCatalogue ? placeIndexOf(store) : null;
}

/** Other stop ids with the same register code (the same station as published by another feed). */
export function sameStationIds(region: RegionConfig, store: StaticStore, stopId: string): string[] {
  const idx = placeIndex(region, store);
  const row = idx?.byStop.get(stopId);
  if (!row) return [];
  return (idx!.byCode.get(row.catalogueCode) ?? []).filter((id) => id !== stopId);
}

export function placeOf(region: RegionConfig, store: StaticStore, stopId: string): StopPlaceRow | null {
  return placeIndex(region, store)?.byStop.get(stopId) ?? null;
}

/** Title case for register values written in capitals ("SAN SEBASTIAN" → "San Sebastian"). */
export function displayPlace(s: string | null): string | null {
  if (s === null) return null;
  if (s !== s.toUpperCase()) return s;
  const small = new Set(["de", "del", "la", "las", "los", "el", "y", "i", "d", "l", "les", "els"]);
  return s
    .toLowerCase()
    .split(/(\s+|-|\/)/)
    .map((w, i) => (i > 0 && small.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join("");
}

export interface PlaceGroup {
  municipality: string;
  province: string | null;
  /** Every station of the municipality in the register, by station (stop ids of one register code together). */
  stations: Array<{ name: string; stopIds: string[] }>;
  /** Commercial groups touching these stations, each with every member (members may be in other towns). */
  commercialGroups: Array<{ group: string; stations: Array<{ name: string; stopIds: string[]; municipality: string | null }>; meaning: string }>;
}

/** The register's municipality (or municipalities, one per province) named exactly by the query. */
export function placeGroupsFor(region: RegionConfig, store: StaticStore, query: string): PlaceGroup[] {
  const idx = placeIndex(region, store);
  if (!idx) return [];
  // The register spells towns one way (Lleida); the region's folds catch the others (Lérida).
  const entries = idx.byMunicipality.get(fold(query)) ?? idx.byMunicipality.get(normalizeName(query, compileVocabulary(region.stopNameVocabulary))) ?? [];
  const byCode = (ids: string[]) => {
    const m = new Map<string, string[]>();
    for (const id of ids) {
      const code = idx.byStop.get(id)?.catalogueCode ?? id;
      m.set(code, [...(m.get(code) ?? []), id]);
    }
    return [...m.values()];
  };
  const nameOf = (ids: string[]) => store.getStop(ids[0]!)?.name ?? ids[0]!;
  return entries.map((e) => {
    const groups = [...new Set(e.stopIds.map((id) => idx.byStop.get(id)?.commercialGroup).filter((g): g is string => !!g))];
    return {
      municipality: displayPlace(e.municipality)!,
      province: displayPlace(e.province),
      stations: byCode(e.stopIds).map((ids) => ({ name: nameOf(ids), stopIds: ids })),
      commercialGroups: groups.map((g) => ({
        group: g,
        stations: byCode(idx.byGroup.get(g) ?? []).map((ids) => ({ name: nameOf(ids), stopIds: ids, municipality: displayPlace(idx.byStop.get(ids[0]!)?.municipality ?? null) })),
        meaning: region.placeCatalogue!.groupMeaning,
      })),
    };
  });
}

export function describePlaceGroups(groups: PlaceGroup[]): string {
  return groups
    .map((g) => {
      const where = `${g.municipality}${g.province && g.province !== g.municipality ? ` (${g.province})` : ""}`;
      const st = g.stations.map((s) => `${s.name} [${s.stopIds.join(" + ")}]`).join("; ");
      const cg = g.commercialGroups
        .map((c) => ` Commercial group ${c.group}: ${c.stations.map((s) => `${s.name}${s.municipality && s.municipality !== g.municipality ? ` (${s.municipality})` : ""}`).join(", ")} — ${c.meaning}`)
        .join("");
      return `Stations in ${where}: ${st}.${cg}`;
    })
    .join(" ");
}

/** The query rewritten by the region's whole-query aliases (normalized form), or null. */
export function aliasFor(region: RegionConfig, query: string): string | null {
  const key = normalizeName(query, compileVocabulary(region.stopNameVocabulary));
  const hit = region.placeAliases?.[key] ?? region.placeAliases?.[normalizeName(query)];
  return hit && hit !== key ? hit : null;
}

/** Edit distance with an early exit above `max` (returns max + 1). */
export function boundedLevenshtein(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * The query with each unknown word replaced by the closest word of the stop-name vocabulary
 * (≤ 1 edit for words of 4–6 letters, ≤ 2 from 7), or null when no word changed or one has no close match.
 */
export function respell(region: RegionConfig, store: StaticStore, query: string): string | null {
  if (!store.nameTokenVocabulary) return null;
  const vocab = store.nameTokenVocabulary();
  const known = new Set(vocab);
  const tokens = nameTokens(query, compileVocabulary(region.stopNameVocabulary));
  let changed = false;
  const out: string[] = [];
  for (const t of tokens) {
    if (known.has(t) || t.length < 4 || /^\d+$/.test(t)) {
      out.push(t);
      continue;
    }
    const max = t.length >= 7 ? 2 : 1;
    let best: string | null = null;
    let bestD = max + 1;
    let tied = false;
    for (const v of vocab) {
      if (v.length < 3) continue;
      const d = boundedLevenshtein(t, v, Math.min(max, bestD));
      if (d < bestD) {
        best = v;
        bestD = d;
        tied = false;
      } else if (d === bestD && best !== null && v !== best) tied = true;
    }
    // Two words equally close ("gerona": girona, garona) is a guess, not a spelling: suggest nothing.
    if (best === null || bestD > max || tied) return null;
    out.push(best);
    changed = true;
  }
  return changed ? out.join(" ") : null;
}
