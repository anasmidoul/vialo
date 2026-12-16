/**
 * The Madrid fixture store: the REAL Renfe Cercanías Madrid slice (CC BY 4.0, test/fixtures/gtfs-slice/renfe-cercanias-madrid)
 * plus SYNTHETIC feeds in the CRTM and EMT GTFS formats (test/fixtures/region-madrid: invented ids, names and times; no
 * CRTM or EMT row is copied), ingested with the real Madrid region config, offline. Built once per test process.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { madrid } from "../../src/regions/madrid.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";

const FIXTURES = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures");
export const MADRID_FIXTURE_DIR = join(FIXTURES, "region-madrid");

/** Feed id → fixture folder (every static feed of the Madrid config). */
export const MADRID_FEED_OVERRIDES: Record<string, string> = {
  "renfe-cercanias-madrid": join(FIXTURES, "gtfs-slice", "renfe-cercanias-madrid"),
  "crtm-interurbanos": join(MADRID_FIXTURE_DIR, "interurbanos"),
  "crtm-urbanos": join(MADRID_FIXTURE_DIR, "urbanos"),
  "crtm-metro-ligero": join(MADRID_FIXTURE_DIR, "metro-ligero"),
  emt: join(MADRID_FIXTURE_DIR, "emt"),
};

/** Service date of the Renfe slice and of the recorded Renfe snapshots (Friday). */
export const MADRID_DATE = "20261211";

export interface MadridFixture {
  store: SqliteStore;
  dir: string;
  ingest: IngestResult;
}

let cached: Promise<MadridFixture> | null = null;

export function buildMadridFixtureStore(): Promise<MadridFixture> {
  cached ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "transit-mcp-fixture-madrid-"));
    const overrides = Object.fromEntries(madrid.staticFeeds.map((f) => [f.id, MADRID_FEED_OVERRIDES[f.id]!]));
    const ingest = await ingestRegion({ region: madrid, dataDir: dir, offline: true, feedOverrides: overrides });
    return { store: openCurrentStore(madrid.id, dir), dir, ingest };
  })();
  return cached;
}
