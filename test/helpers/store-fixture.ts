/**
 * buildFixtureStore(): the maintainer fixture store, real ATM rows (maintainer-only) + the Renfe slice,
 * with the real Catalonia region config, offline, into a temp dir. buildRenfeFixtureStore(): the
 * public one, Renfe only. Each is built once per test process and cached.
 */
import { RESTRICTED_FIXTURES } from "./restricted.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { catalonia } from "../../src/regions/catalonia.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import type { StaticStore } from "../../src/store/types.js";

export const SLICE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/gtfs-slice");
/** Service date the slice was cut for (Friday). */
export const SLICE_DATE = "20261211";

export interface FixtureStore {
  store: StaticStore;
  /** Same object, with SqliteStore-specific extras (activeServices, database, meta). */
  sqlite: SqliteStore;
  /** Data dir the store was built under (<dir>/store/catalonia/...). */
  dir: string;
  ingest: IngestResult;
}

let cached: Promise<FixtureStore> | null = null;
let renfeCached: Promise<FixtureStore> | null = null;

/** The public fixture store: only the Renfe Cercanías slice (CC BY 4.0), with the real Catalonia config otherwise. */
export function buildRenfeFixtureStore(): Promise<FixtureStore> {
  renfeCached ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "transit-mcp-fixture-renfe-"));
    const ingest = await ingestRegion({
      region: { ...catalonia, staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "renfe-cercanias") },
      dataDir: dir,
      offline: true,
      feedOverrides: { "renfe-cercanias": join(SLICE_DIR, "renfe-cercanias") },
    });
    const sqlite = openCurrentStore(catalonia.id, dir);
    return { store: sqlite, sqlite, dir, ingest };
  })();
  return renfeCached;
}

export function buildFixtureStore(): Promise<FixtureStore> {
  cached ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "transit-mcp-fixture-"));
    const ingest = await ingestRegion({
      region: catalonia,
      dataDir: dir,
      offline: true,
      feedOverrides: { atm: join(RESTRICTED_FIXTURES, "gtfs-slice", "atm"), "renfe-cercanias": join(SLICE_DIR, "renfe-cercanias") },
    });
    const sqlite = openCurrentStore(catalonia.id, dir);
    return { store: sqlite, sqlite, dir, ingest };
  })();
  return cached;
}
