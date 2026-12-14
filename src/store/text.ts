/**
 * Pure helpers shared by ingestion and queries: stop-name normalization for search and geodesic
 * distance. Language-specific search vocabulary comes from the region
 * (RegionConfig.stopNameVocabulary), never from here.
 */
import type { StopNameVocabulary } from "../config/types.js";

/** A region's stop-name vocabulary, ready for lookups. */
export interface CompiledVocabulary {
  readonly folds: ReadonlyMap<string, string>;
  readonly generic: ReadonlySet<string>;
}

/** No folding, no generic tokens: the default for a region without `stopNameVocabulary`. */
export const EMPTY_VOCABULARY: CompiledVocabulary = { folds: new Map(), generic: new Set() };

export function compileVocabulary(v: StopNameVocabulary | null | undefined): CompiledVocabulary {
  if (!v) return EMPTY_VOCABULARY;
  return { folds: new Map(Object.entries(v.folds)), generic: new Set(v.genericTokens) };
}

/**
 * Lower-case, strip accents and punctuation (a middle dot inside a word, as in "l·l", is dropped
 * rather than splitting it), then apply the vocabulary's folds. Returns tokens.
 */
export function nameTokens(name: string, vocab: CompiledVocabulary = EMPTY_VOCABULARY): string[] {
  const base = name
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/(\p{L})\u00b7(?=\p{L})/gu, "$1")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!base) return [];
  return base.split(" ").map((t) => vocab.folds.get(t) ?? t);
}

export function normalizeName(name: string, vocab: CompiledVocabulary = EMPTY_VOCABULARY): string {
  return nameTokens(name, vocab).join(" ");
}

export function isGenericToken(t: string, vocab: CompiledVocabulary = EMPTY_VOCABULARY): boolean {
  return vocab.generic.has(t);
}

const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance in metres. */
export function haversineM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const toRad = Math.PI / 180;
  const dLat = (lat2 - lat1) * toRad;
  const dLon = (lon2 - lon1) * toRad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Bounding box (degrees) containing every point within radiusM of (lat, lon). */
export function boundingBox(lat: number, lon: number, radiusM: number): { minLat: number; maxLat: number; minLon: number; maxLon: number } {
  const dLat = (radiusM / EARTH_RADIUS_M) * (180 / Math.PI);
  const cos = Math.max(0.01, Math.cos((lat * Math.PI) / 180));
  const dLon = dLat / cos;
  return { minLat: lat - dLat, maxLat: lat + dLat, minLon: lon - dLon, maxLon: lon + dLon };
}
