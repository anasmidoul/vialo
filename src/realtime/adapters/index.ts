/** Registry of real-time adapters, keyed by RealtimeFeedConfig.adapter. */
import { emtArrivalsAdapter } from "./emt-arrivals.js";
import { gtfsRtAdapter } from "./gtfs-rt.js";
import { renfeLdAdapter } from "./renfe-ld.js";
import { tmbBusAlertsAdapter, tmbMetroAlertsAdapter } from "./tmb-alerts.js";
import { tmbIbusAdapter } from "./tmb-ibus.js";
import { tmbImetroAdapter } from "./tmb-imetro.js";
import type { RealtimeAdapter } from "./types.js";
import { unverifiedAdapter } from "./unverified.js";

const ADAPTERS = new Map<string, RealtimeAdapter>(
  [gtfsRtAdapter, renfeLdAdapter, tmbIbusAdapter, tmbImetroAdapter, tmbMetroAlertsAdapter, tmbBusAlertsAdapter, emtArrivalsAdapter, unverifiedAdapter].map((a) => [a.name, a]),
);

export function getAdapter(name: string): RealtimeAdapter | undefined {
  return ADAPTERS.get(name);
}

export function registerAdapter(adapter: RealtimeAdapter): void {
  ADAPTERS.set(adapter.name, adapter);
}

export type { AdapterContext, AdapterOutcome, AdapterRequest, RawStopArrival, RealtimeAdapter } from "./types.js";
