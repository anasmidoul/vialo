import type { RealtimeCoverageBaseline, RegionConfig } from "../config/types.js";
import coverageBaseline from "./catalonia.coverage-baseline.json" with { type: "json" };
import { composeRegion } from "./compose.js";
import { cataloniaNetwork } from "./networks/catalonia.js";
import { rodaliesNetwork } from "./networks/rodalies.js";

/**
 * Catalonia — the first region: Catalonia's own networks plus Rodalies (docs/spain.md). Everything
 * Catalonia-specific lives in its network modules (and in operator adapters), never in the core.
 */
export const catalonia: RegionConfig = composeRegion(
  {
    id: "catalonia",
    name: "Catalonia (ATM integrated fare system + Rodalies)",
    timezone: "Europe/Madrid",
    bbox: [0.15, 40.5, 3.35, 42.9],
    languages: ["ca", "es", "en"],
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
    // Measured M1 coverage (scripts/measure-coverage.ts --region catalonia); see docs/entity-resolution.md.
    realtimeCoverageBaseline: coverageBaseline as RealtimeCoverageBaseline,
    // The order answers have always listed these in.
    order: { staticFeeds: ["atm", "renfe-cercanias"], attribution: ["mitrams", "atm", "renfe"] },
  },
  [rodaliesNetwork, cataloniaNetwork],
);
