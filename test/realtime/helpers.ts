import { copyFileSync, existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RESTRICTED_FIXTURES } from "../helpers/restricted.js";
import { fileURLToPath } from "node:url";

export const FIXTURE_DIR = fileURLToPath(new URL("../fixtures/rt/", import.meta.url));

export const FX = {
  renfeTu: "renfe_trip_updates_20261211T204513Z.pb",
  renfeTu2: "renfe_trip_updates_20261211T204558Z.pb",
  renfeAlerts: "renfe_alerts_20261211T204513Z.pb",
  renfeVp: "renfe_vehicle_positions_20261211T204513Z.pb",
  fgcTu: "fgc_tripupdates_20261211T204518Z.pb",
  fgcTu2: "fgc_tripupdates_20261211T204607Z.pb",
  fgcAlerts: "fgc_alerts_20261211T204519Z.pb",
  fgcVp: "fgc_vehicleposition_20261211T204518Z.pb",
  // SYNTHETIC AMB GTFS-RT (21 trip updates, 6 alerts): public static references and GTFS-RT enums
  // kept, every prediction, period, id and text invented. Maintainer-only: see docs/data-licensing.md §5.
  ambTu: "amb_synthetic_trip_updates.pb",
  ambAlerts: "amb_synthetic_alerts.pb",
} as const;

/** FeedHeader.timestamp of renfe_trip_updates_20261211T204513Z.pb (2026-12-11T20:45:03Z). */
export const RENFE_TU_TS = 1797021903;
/** FeedHeader.timestamp of fgc_tripupdates_20261211T204518Z.pb. */
export const FGC_TU_TS = 1797021782;

/** FGC snapshots and the synthetic AMB feeds are maintainer-only (test/helpers/restricted.ts). */
export function fixture(name: string): Uint8Array {
  const dir = /^(fgc_|amb_synthetic_)/.test(name) ? join(RESTRICTED_FIXTURES, "rt") + "/" : FIXTURE_DIR;
  return new Uint8Array(readFileSync(dir + name));
}

const FGC_PORTAL = "https://dadesobertes.fgc.cat";

export interface FakeFetch {
  fetch: typeof fetch;
  calls: string[];
}

/**
 * A fetch that serves recorded fixtures for the Renfe URLs and the FGC Opendatasoft records API
 * + file URLs. `files` overrides which fixture each feed returns. Unknown URLs → 404.
 */
export function fakeFetch(
  files: Partial<Record<"renfeTu" | "renfeAlerts" | "renfeVp" | "fgcTu" | "fgcAlerts" | "fgcVp" | "ambTu" | "ambAlerts", string>> = {},
  opts: { fgcFileOrigin?: string; fgcHash?: string } = {},
): FakeFetch {
  const f = {
    renfeTu: FX.renfeTu,
    renfeAlerts: FX.renfeAlerts,
    renfeVp: FX.renfeVp,
    fgcTu: FX.fgcTu,
    fgcAlerts: FX.fgcAlerts,
    fgcVp: FX.fgcVp,
    ...files,
  };
  const hash = opts.fgcHash ?? "a1b2c3";
  const origin = opts.fgcFileOrigin ?? FGC_PORTAL;
  const datasets: Record<string, string> = {
    "trip-updates-gtfs_realtime": f.fgcTu,
    "alerts-gtfs_realtime": f.fgcAlerts,
    "vehicle-positions-gtfs_realtime": f.fgcVp,
  };
  const calls: string[] = [];
  const impl = (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const bin = (name: string) =>
      new Response(fixture(name), { status: 200, headers: { "content-type": "application/octet-stream" } });
    if (url === "https://gtfsrt.renfe.com/trip_updates.pb") return Promise.resolve(bin(f.renfeTu));
    if (url === "https://gtfsrt.renfe.com/alerts.pb") return Promise.resolve(bin(f.renfeAlerts));
    if (url === "https://gtfsrt.renfe.com/vehicle_positions.pb") return Promise.resolve(bin(f.renfeVp));
    // AMB is served only when asked for (its fixtures are from another day than Renfe/FGC's).
    if (url === "https://www.ambmobilitat.cat/transit/trips-updates/trips.bin" && files.ambTu) return Promise.resolve(bin(files.ambTu));
    if (url === "https://www.ambmobilitat.cat/transit/alerts/alerts.bin" && files.ambAlerts) return Promise.resolve(bin(files.ambAlerts));
    const rec = /^https:\/\/dadesobertes\.fgc\.cat\/api\/explore\/v2\.1\/catalog\/datasets\/([^/]+)\/records\?limit=1&select=file$/.exec(url);
    if (rec && datasets[rec[1]!]) {
      const body = { total_count: 1, results: [{ file: { url: `${origin}/api/explore/v2.1/catalog/datasets/${rec[1]}/files/${hash}` } }] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    }
    const file = /^https:\/\/dadesobertes\.fgc\.cat\/api\/explore\/v2\.1\/catalog\/datasets\/([^/]+)\/files\/([^/?]+)$/.exec(url);
    if (file && datasets[file[1]!] && file[2] === hash) return Promise.resolve(bin(datasets[file[1]!]!));
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
  return { fetch: impl as typeof fetch, calls };
}

/** A temporary directory with every recorded snapshot: public Renfe, plus maintainer-only FGC/AMB when present. */
export function replayDir(): string {
  const out = mkdtempSync(join(tmpdir(), "transit-mcp-replay-"));
  for (const d of [FIXTURE_DIR, join(RESTRICTED_FIXTURES, "rt") + "/"]) {
    if (!existsSync(d)) continue;
    for (const f of readdirSync(d)) if (f.endsWith(".pb")) copyFileSync(d + f, join(out, f));
  }
  return out;
}
