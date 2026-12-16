// Per-region defaults of a Vercel deployment; a project environment variable of the same name overrides them.
// The leading underscore keeps this file from being served as a function of its own.

/** Catalonia: FGC live data stays off until its reuse terms are resolved; AMB's are verified (docs/data-licensing.md). */
const CATALONIA = { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" };

/** Regions that include Catalonia's operators (spain composes them), so FGC's live data stays off there too. */
const WITH_CATALONIA = new Set(["catalonia", "spain"]);

/**
 * The defaults for the region this deployment serves (TRANSIT_MCP_REGION, Catalonia when unset). Another region
 * gets none: its operator ids differ, and an unknown id in TRANSIT_MCP_REALTIME_DISABLED_OPERATORS stops startup.
 */
export function deploymentDefaults(env) {
  return WITH_CATALONIA.has(env.TRANSIT_MCP_REGION || "catalonia") ? CATALONIA : {};
}
