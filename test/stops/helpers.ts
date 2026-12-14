import type { RegionConfig } from "../../src/config/types.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import type { StopsDeps } from "../../src/stops/index.js";
import type { StaticStore } from "../../src/store/types.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

/** Renfe fixture header time: 2026-12-11 21:45:03 local. */
export const NOW = RENFE_TU_TS;

/**
 * The fixture store is a PARTIAL slice, so the national Renfe snapshot only joins ~62% of its
 * Catalan trips (alerts ~22%) and the default 0.9 floor degrades it to scheduled-only (proved by
 * the "real config" test). This config-driven floor lets the live paths run on the slice.
 */
export const sliceRegion: RegionConfig = {
  ...catalonia,
  operators: catalonia.operators.map((o) => (o.resolution ? { ...o, resolution: { ...o.resolution, minResolutionRate: 0.2 } } : o)),
};

export function makeDeps(
  store: StaticStore,
  opts: { now?: number; env?: Record<string, string>; fetch?: typeof fetch; region?: RegionConfig } = {},
): StopsDeps {
  const region = opts.region ?? sliceRegion;
  const now = opts.now ?? NOW;
  const realtime = new RealtimeService(region, store, { fetch: opts.fetch ?? fakeFetch().fetch, env: opts.env ?? {}, now: () => now * 1000 });
  return { store, realtime, region };
}
