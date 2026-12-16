import type { RealtimeCoverageBaseline, RegionConfig } from "../config/types.js";
import { composeRegion } from "./compose.js";
import coverageBaseline from "./madrid.coverage-baseline.json" with { type: "json" };
import { cercaniasMadridNetwork } from "./networks/cercanias-madrid.js";
import { madridNetwork } from "./networks/madrid.js";

/**
 * Comunidad de Madrid — the second region: Madrid's own networks plus Cercanías Madrid (docs/spain.md,
 * docs/madrid.md). Everything Madrid-specific lives in its network modules (and in the EMT adapter).
 */
export const madrid: RegionConfig = composeRegion(
  {
    id: "madrid",
    name: "Comunidad de Madrid (CRTM, EMT, Renfe Cercanías)",
    timezone: "Europe/Madrid",
    // From every served stop of the ingested feeds (2026-12-16: lon -4.581…-2.825, lat 39.604…41.132; CRTM
    // interurban lines reach Guadalajara, Toledo, Segovia and Ávila), padded by about 5 km.
    bbox: [-4.65, 39.55, -2.75, 41.2],
    languages: ["es", "en"],
    planner: {
      walkSpeedMps: 1.2,
      walkDetourFactor: 1.3,
      footpathRadiusM: 400,
      footpathMaxNeighbours: 24,
      minTransferSeconds: 120,
      accessRadiusM: 800,
      maxTransfers: 4,
      searchWindowSeconds: 3 * 3600,
    },
    realtimeCoverageBaseline: coverageBaseline as RealtimeCoverageBaseline,
    // The order answers have always listed the credits in.
    order: { attribution: ["crtm", "emt", "renfe"] },
  },
  [cercaniasMadridNetwork, madridNetwork],
);
