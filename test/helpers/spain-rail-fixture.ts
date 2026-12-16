/**
 * The spain-rail fixture (test/fixtures/spain-rail, Renfe data, CC BY 4.0): a slice of Renfe's AV/LD/MD
 * and Cercanías timetables holding every trip the recorded 2026-12-16 17:40:13Z GTFS-RT snapshots
 * mention, the matching rows of estaciones.csv, and the five snapshots unmodified.
 * buildSpainRailStore() ingests it once per test process with the real spain-rail region, offline.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spainRail } from "../../src/regions/spain-rail.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";
import { TrainService } from "../../src/trains/service.js";

export const SPAIN_RAIL_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "../fixtures/spain-rail");
/** When the five snapshots were fetched (HTTP Date header): 2026-12-16T17:40:13Z, 18:40:13 in Madrid. */
export const SPAIN_RAIL_FETCHED_AT = Date.UTC(2026, 11, 16, 17, 40, 13);
export const SPAIN_RAIL_DATE = "20261216";

export const SPAIN_RAIL_RT: Record<string, string> = {
  "https://gtfsrt.renfe.com/trip_updates_LD.pb": "trip_updates_LD_20261216T174013Z.pb",
  "https://gtfsrt.renfe.com/vehicle_positions_LD.pb": "vehicle_positions_LD_20261216T174013Z.pb",
  "https://gtfsrt.renfe.com/trip_updates.pb": "trip_updates_20261216T174013Z.pb",
  "https://gtfsrt.renfe.com/vehicle_positions.pb": "vehicle_positions_20261216T174013Z.pb",
  "https://gtfsrt.renfe.com/alerts.pb": "alerts_20261216T174013Z.pb",
};

export function spainRailSnapshot(file: string): Uint8Array {
  return new Uint8Array(readFileSync(join(SPAIN_RAIL_DIR, "rt", file)));
}

export interface SpainRailStore {
  store: SqliteStore;
  dir: string;
  ingest: IngestResult;
}

let cached: Promise<SpainRailStore> | null = null;

export function buildSpainRailStore(): Promise<SpainRailStore> {
  cached ??= (async () => {
    const dir = mkdtempSync(join(tmpdir(), "transit-mcp-spain-rail-"));
    const ingest = await ingestRegion({
      region: spainRail,
      dataDir: dir,
      offline: true,
      now: SPAIN_RAIL_FETCHED_AT,
      feedOverrides: {
        "renfe-ld": join(SPAIN_RAIL_DIR, "renfe-ld"),
        "renfe-cercanias": join(SPAIN_RAIL_DIR, "renfe-cercanias"),
        "renfe-stations": join(SPAIN_RAIL_DIR, "estaciones.csv"),
      },
    });
    return { store: openCurrentStore(spainRail.id, dir), dir, ingest };
  })();
  return cached;
}

/** A fetch serving the recorded snapshots; anything else → 404. `calls` lists the URLs asked for. */
export function snapshotFetch(files: Record<string, string> = SPAIN_RAIL_RT) {
  const calls: string[] = [];
  const impl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const f = files[url];
    return f
      ? new Response(spainRailSnapshot(f), { status: 200, headers: { "content-type": "application/octet-stream" } })
      : new Response("not found", { status: 404 });
  };
  return { fetch: impl as typeof fetch, calls };
}

/** TrainService over the fixture store and snapshots, with the clock at the fetch time (+ offsetMs). */
export async function spainRailTrains(offsetMs = 0, files?: Record<string, string>) {
  const { store } = await buildSpainRailStore();
  const now = () => SPAIN_RAIL_FETCHED_AT + offsetMs;
  const f = snapshotFetch(files);
  const realtime = new RealtimeService(spainRail, store, { fetch: f.fetch, env: {}, now });
  return { store, realtime, svc: new TrainService(spainRail, store, realtime, now), calls: f.calls };
}
