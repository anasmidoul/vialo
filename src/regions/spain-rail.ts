import type { RegionConfig } from "../config/types.js";
import { composeRegion } from "./compose.js";
import { renfeNetwork } from "./networks/renfe.js";

/**
 * Spain national rail alone: the national Renfe network (networks/renfe.ts) as a region of its own, for
 * development and tests. Vialo serves it inside the unified spain region (docs/spain.md), never alone.
 */
export const spainRail: RegionConfig = composeRegion(
  {
    id: "spain-rail",
    name: "Spain — national rail",
    timezone: "Europe/Madrid",
    // Peninsula and Balearics plus the French cross-border terminals (Marseille, Lyon, Toulouse).
    bbox: [-10.0, 35.5, 6.0, 46.5],
    languages: ["es", "ca", "en"],
    planner: {
      walkSpeedMps: 1.2,
      walkDetourFactor: 1.3,
      // Long-distance and Cercanías halls of one station are often 100–400 m apart (Atocha, Sants).
      footpathRadiusM: 500,
      footpathMaxNeighbours: 24,
      minTransferSeconds: 300,
      accessRadiusM: 1000,
      maxTransfers: 3,
      searchWindowSeconds: 4 * 3600,
      arrivalHorizonSeconds: 16 * 3600,
      // A local search reads only its own area's trains over the departure window (docs/spain.md, stage 5).
      areas: {
        list: [
          { id: "catalonia", bbox: [0.15, 40.5, 3.35, 42.9] },
          { id: "madrid", bbox: [-4.65, 39.55, -2.75, 41.2] },
        ],
        localMaxKm: 100,
      },
    },
  },
  [renfeNetwork],
);
