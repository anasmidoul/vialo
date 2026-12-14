/**
 * On-disk layout of built stores:
 *
 *   <dataDir>/store/<regionId>/<storeVersion>/transit.sqlite
 *   <dataDir>/store/<regionId>/current.json   ← atomically switched pointer (temp file + rename)
 *   <dataDir>/store/<regionId>/ingest.lock    ← held while an ingest runs (acquireIngestLock)
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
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

/**
 * Delete old download folders (<dataDir>/downloads/<feedId>/<UTC stamp>/), keeping the newest `keep` per
 * feed: every online ingest downloads into a new folder, so a scheduled refresh would otherwise fill the
 * disk. Only folders named like a download stamp are touched (never a zip or folder put there by hand).
 */
export function pruneDownloads(dataDir: string, feedIds: string[], keep = 1): string[] {
  const removed: string[] = [];
  for (const id of feedIds) {
    const dir = join(dataDir, "downloads", id);
    if (!existsSync(dir)) continue;
    const stamps = readdirSync(dir)
      .filter((name) => /^\d{8}T\d{6}Z$/.test(name) && statSync(join(dir, name)).isDirectory())
      .sort()
      .reverse();
    for (const name of stamps.slice(keep)) {
      rmSync(join(dir, name), { recursive: true, force: true });
      removed.push(join(id, name));
    }
  }
  return removed;
}

/** Another ingest of the same region and data dir is running. */
export class IngestBusyError extends Error {
  override name = "IngestBusyError";
}

/** Exit code of the ingest CLI when another ingest holds the lock (EX_TEMPFAIL: try again later). */
export const EXIT_INGEST_BUSY = 75;

/** A lock older than this is taken over even if its pid looks alive (a recycled pid after a restart). */
export const INGEST_LOCK_STALE_MS = 6 * 3600_000;

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Take the region's ingest lock (an O_EXCL file) or throw IngestBusyError. Two ingests of one data dir
 * would share downloads and race on current.json; this makes a manual `npm run ingest`, a container's
 * first ingest and the HTTP server's scheduled refresh exclude each other. A lock whose process is gone,
 * or older than INGEST_LOCK_STALE_MS, is stale and taken over. Returns an idempotent release function.
 */
export function acquireIngestLock(dataDir: string, regionId: string, staleMs = INGEST_LOCK_STALE_MS): () => void {
  const dir = regionStoreDir(dataDir, regionId);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, "ingest.lock");
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(path, "wx");
      try {
        writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }) + "\n");
      } finally {
        closeSync(fd);
      }
      let released = false;
      return () => {
        if (released) return;
        released = true;
        rmSync(path, { force: true });
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let holder: { pid?: unknown; startedAt?: unknown } = {};
      try {
        holder = JSON.parse(readFileSync(path, "utf8")) as typeof holder;
      } catch {
        // unreadable or half-written: treated as stale below
      }
      const age = typeof holder.startedAt === "string" ? Date.now() - Date.parse(holder.startedAt) : Infinity;
      if (typeof holder.pid === "number" && pidAlive(holder.pid) && age < staleMs) {
        throw new IngestBusyError(`another ingest of region '${regionId}' is running (pid ${holder.pid}, since ${String(holder.startedAt)})`);
      }
      rmSync(path, { force: true });
    }
  }
  throw new IngestBusyError(`could not take the ingest lock of region '${regionId}'`);
}
