/**
 * Several regions in one process route a call by the stop ids it names (src/mcp/router.ts), so no id may
 * exist in two regions' stores. The build checks it after ingesting every region:
 *   node dist/src/store/region-ids.js <dataDir> <regionId> <regionId> [...]
 * and fails on any shared stop, route or trip id rather than let one region answer for another's stop.
 */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import Database from "better-sqlite3";
import { readPointer, resolvePointerDb } from "./layout.js";

export interface SharedIds {
  regions: [string, string];
  table: "stops" | "routes" | "trips";
  count: number;
  examples: string[];
}

const ID_COLUMN = { stops: "stop_id", routes: "route_id", trips: "trip_id" } as const;

/** Ids two of the regions' current stores share; [] when they are disjoint. Throws when a region has no store. */
export function sharedIds(dataDir: string, regionIds: string[]): SharedIds[] {
  const paths = regionIds.map((id) => {
    const p = readPointer(dataDir, id);
    if (!p) throw new Error(`No store built for region '${id}' under ${dataDir}`);
    return resolvePointerDb(dataDir, p);
  });
  const out: SharedIds[] = [];
  for (let i = 0; i < paths.length; i++) {
    const db = new Database(paths[i]!, { readonly: true, fileMustExist: true });
    try {
      for (let j = i + 1; j < paths.length; j++) {
        db.prepare("ATTACH DATABASE ? AS other").run(paths[j]!);
        for (const [table, col] of Object.entries(ID_COLUMN) as Array<[SharedIds["table"], string]>) {
          const rows = db.prepare(`SELECT a.${col} AS id FROM main.${table} a JOIN other.${table} b ON a.${col} = b.${col}`).pluck().all() as string[];
          if (rows.length) out.push({ regions: [regionIds[i]!, regionIds[j]!], table, count: rows.length, examples: rows.slice(0, 5) });
        }
        db.prepare("DETACH DATABASE other").run();
      }
    } finally {
      db.close();
    }
  }
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [dataDir, ...regionIds] = process.argv.slice(2);
  if (!dataDir || regionIds.length < 2) {
    console.error("usage: region-ids <dataDir> <regionId> <regionId> [...]");
    process.exit(2);
  }
  const shared = sharedIds(dataDir, regionIds);
  for (const s of shared) console.error(`${s.regions.join(" and ")} share ${s.count} ${s.table} id(s), e.g. ${s.examples.join(", ")}`);
  if (shared.length) process.exit(1);
  console.error(`region ids disjoint: ${regionIds.join(", ")}`);
}
