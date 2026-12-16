/**
 * Station register (RegionConfig.placeCatalogue): a small delimited file (e.g. an operator's station
 * list) joined to the static stops at ingest. Each matched stop gets its municipality, province and
 * the operator's commercial station group. Untrusted input: size-capped, decoded as UTF-8 when valid
 * and as Windows-1252 otherwise (registers exported from spreadsheets often are), columns by name.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import type Database from "better-sqlite3";
import type { PlaceCatalogueConfig } from "../config/types.js";
import { normalizeName } from "./text.js";
import type { StaticStore, StopPlaceRow } from "./types.js";

/** A station register is a few hundred KB; anything far larger is not one. */
export const MAX_CATALOGUE_BYTES = 16 * 1024 ** 2;

export interface LoadedCatalogue {
  bytes: Buffer;
  description: string;
  hash: string;
}

export interface CatalogueReport {
  catalogueId: string;
  source: string | null;
  rows: number;
  matchedStops: number;
  unmatchedCodes: number;
  groups: number;
  skipped: string | null;
}

/** First usable source: local-env path, then url (unauthenticated, or with header/query credentials present). */
export async function loadCatalogue(
  cfg: PlaceCatalogueConfig,
  opts: { offline: boolean; overridePath?: string; fetchImpl?: typeof fetch },
): Promise<LoadedCatalogue> {
  const tried: string[] = [];
  const done = (bytes: Buffer, description: string): LoadedCatalogue => {
    if (bytes.length > MAX_CATALOGUE_BYTES) throw new Error(`${cfg.id}: catalogue larger than ${MAX_CATALOGUE_BYTES} bytes`);
    return { bytes, description, hash: createHash("sha256").update(bytes).digest("hex") };
  };
  if (opts.overridePath) return done(readFileSync(opts.overridePath), `override ${opts.overridePath}`);
  for (const src of cfg.sources) {
    if (src.kind === "local-env") {
      const p = process.env[src.envVar];
      if (p && existsSync(p)) return done(readFileSync(p), `local ${src.envVar}=${p}`);
      tried.push(`${src.envVar} unset or missing`);
      continue;
    }
    if (opts.offline) {
      tried.push(`${src.url} skipped (offline)`);
      continue;
    }
    if (src.auth.kind !== "none") {
      tried.push(`${src.url} skipped (credentialed catalogue sources are not supported)`);
      continue;
    }
    try {
      const res = await (opts.fetchImpl ?? fetch)(src.url, { signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const len = Number(res.headers.get("content-length") ?? 0);
      if (len > MAX_CATALOGUE_BYTES) throw new Error(`declared size ${len} exceeds ${MAX_CATALOGUE_BYTES}`);
      return done(Buffer.from(await res.arrayBuffer()), `url ${src.url}`);
    } catch (err) {
      tried.push(`${src.url} failed: ${(err as Error).message}`);
    }
  }
  throw new Error(`No usable source for place catalogue '${cfg.id}': ${tried.join("; ")}`);
}

/** UTF-8 when the bytes are valid UTF-8, otherwise Windows-1252. */
export function decodeCatalogue(bytes: Buffer): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .replace(/�/g, "")
    .trim()
    .toLowerCase();

export interface CatalogueRow {
  code: string;
  name: string | null;
  municipality: string | null;
  province: string | null;
  group: string | null;
}

/** Parse the register into rows keyed by (padded) code. Header names are matched accent- and case-insensitively. */
export function parseCatalogue(cfg: PlaceCatalogueConfig, text: string): CatalogueRow[] {
  const records = parse(text, {
    delimiter: cfg.delimiter,
    bom: true,
    relax_column_count: true,
    relax_quotes: true,
    skip_empty_lines: true,
    trim: true,
  }) as string[][];
  const header = (records[0] ?? []).map(fold);
  const col = (name: string | null): number => (name === null ? -1 : header.indexOf(fold(name)));
  const idx = {
    code: col(cfg.columns.code),
    name: col(cfg.columns.name),
    municipality: col(cfg.columns.municipality),
    province: col(cfg.columns.province),
    group: col(cfg.columns.group),
  };
  if (idx.code < 0) throw new Error(`${cfg.id}: column '${cfg.columns.code}' not found in the header`);
  const val = (rec: string[], i: number): string | null => (i < 0 ? null : (rec[i] ?? "").trim() || null);
  const out: CatalogueRow[] = [];
  for (const rec of records.slice(1)) {
    const raw = val(rec, idx.code);
    if (!raw) continue;
    out.push({
      code: cfg.codeWidth > 0 && /^\d+$/.test(raw) ? raw.padStart(cfg.codeWidth, "0") : raw,
      name: val(rec, idx.name),
      municipality: val(rec, idx.municipality),
      province: val(rec, idx.province),
      group: val(rec, idx.group),
    });
  }
  return out;
}

/** Insert one stop_places row per existing stop P+code (P in stopIdPrefixes). */
export function joinCatalogue(db: Database.Database, cfg: PlaceCatalogueConfig, rows: CatalogueRow[], source: string): CatalogueReport {
  const exists = db.prepare("SELECT 1 FROM stops WHERE stop_id = ?");
  const ins = db.prepare(
    "INSERT OR REPLACE INTO stop_places (stop_id, catalogue_code, catalogue_name, municipality, province, commercial_group) VALUES (?, ?, ?, ?, ?, ?)",
  );
  let matched = 0;
  let unmatched = 0;
  const groups = new Set<string>();
  db.transaction(() => {
    for (const r of rows) {
      let hit = false;
      for (const p of cfg.stopIdPrefixes) {
        const id = p + r.code;
        if (!exists.get(id)) continue;
        ins.run(id, r.code, r.name, r.municipality, r.province, r.group);
        matched++;
        hit = true;
      }
      if (!hit) unmatched++;
      if (r.group) groups.add(r.group);
    }
  })();
  return { catalogueId: cfg.id, source, rows: rows.length, matchedStops: matched, unmatchedCodes: unmatched, groups: groups.size, skipped: null };
}

/** A store's station register, indexed for place lookups (stop, register code, municipality, commercial group). */
export interface PlaceIndex {
  byStop: Map<string, StopPlaceRow>;
  byCode: Map<string, string[]>;
  byMunicipality: Map<string, { municipality: string; province: string | null; stopIds: string[] }[]>;
  byGroup: Map<string, string[]>;
}

// Derived from the immutable store alone (never from a request); dropped with the store.
const indexes = new WeakMap<object, PlaceIndex>();

/** The store's register index, built once per store; null when the store has no register table. */
export function placeIndexOf(store: StaticStore): PlaceIndex | null {
  if (!store.stopPlaces) return null;
  const cached = indexes.get(store);
  if (cached) return cached;
  const fold = (s: string) => normalizeName(s);
  const idx: PlaceIndex = { byStop: new Map(), byCode: new Map(), byMunicipality: new Map(), byGroup: new Map() };
  for (const r of store.stopPlaces()) {
    idx.byStop.set(r.stopId, r);
    idx.byCode.set(r.catalogueCode, [...(idx.byCode.get(r.catalogueCode) ?? []), r.stopId]);
    if (r.commercialGroup) idx.byGroup.set(r.commercialGroup, [...(idx.byGroup.get(r.commercialGroup) ?? []), r.stopId]);
    if (r.municipality) {
      // "ALICANTE/ALACANT" answers to either name.
      for (const name of [r.municipality, ...r.municipality.split("/")]) {
        const key = fold(name);
        if (!key) continue;
        const list = idx.byMunicipality.get(key) ?? [];
        let entry = list.find((e) => e.municipality === r.municipality && e.province === r.province);
        if (!entry) list.push((entry = { municipality: r.municipality, province: r.province, stopIds: [] }));
        if (!entry.stopIds.includes(r.stopId)) entry.stopIds.push(r.stopId);
        idx.byMunicipality.set(key, list);
      }
    }
  }
  indexes.set(store, idx);
  return idx;
}
