/**
 * On-disk layout of built stores:
 *
 *   <dataDir>/store/<regionId>/<storeVersion>/transit.sqlite
 *   <dataDir>/store/<regionId>/current.json   ← atomically switched pointer (temp file + rename)
 */
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const DB_FILE_NAME = "transit.sqlite";

export interface StorePointer {
  regionId: string;
  storeVersion: string;
  /** Path of the SQLite file, relative to the region directory. */
  dbPath: string;
  switchedAt: string;
}

export function regionStoreDir(dataDir: string, regionId: string): string {
  return join(dataDir, "store", regionId);
}

export function pointerPath(dataDir: string, regionId: string): string {
  return join(regionStoreDir(dataDir, regionId), "current.json");
}

export function readPointer(dataDir: string, regionId: string): StorePointer | null {
  const p = pointerPath(dataDir, regionId);
  if (!existsSync(p)) return null;
  const parsed = JSON.parse(readFileSync(p, "utf8")) as Partial<StorePointer>;
  if (typeof parsed.storeVersion !== "string" || typeof parsed.dbPath !== "string") {
    throw new Error(`Malformed store pointer ${p}`);
  }
  return parsed as StorePointer;
}

/** Absolute path of the database a pointer designates. */
export function resolvePointerDb(dataDir: string, pointer: StorePointer): string {
  return isAbsolute(pointer.dbPath) ? pointer.dbPath : join(regionStoreDir(dataDir, pointer.regionId), pointer.dbPath);
}

/** Atomically switch current.json to a store version (write temp file, then rename over). */
export function writePointer(dataDir: string, regionId: string, storeVersion: string): StorePointer {
  const pointer: StorePointer = {
    regionId,
    storeVersion,
    dbPath: join(storeVersion, DB_FILE_NAME),
    switchedAt: new Date().toISOString(),
  };
  const final = pointerPath(dataDir, regionId);
  const tmp = `${final}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(pointer, null, 2) + "\n");
  renameSync(tmp, final);
  return pointer;
}

/** Remove old store versions, keeping the `keep` most recent (the current one is always kept). */
export function pruneStores(dataDir: string, regionId: string, keep = 2): string[] {
  const dir = regionStoreDir(dataDir, regionId);
  if (!existsSync(dir)) return [];
  const current = readPointer(dataDir, regionId)?.storeVersion;
  const versions = readdirSync(dir)
    .filter((name) => /^[0-9a-f]{6,}$/.test(name) && statSync(join(dir, name)).isDirectory())
    .map((name) => ({ name, mtime: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  const kept = new Set<string>();
  if (current) kept.add(current);
  for (const v of versions) {
    if (kept.size >= keep) break;
    kept.add(v.name);
  }
  const removed: string[] = [];
  for (const v of versions) {
    if (!kept.has(v.name)) {
      rmSync(join(dir, v.name), { recursive: true, force: true });
      removed.push(v.name);
    }
  }
  return removed;
}
