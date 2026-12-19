// Per-region defaults of a Vercel deployment. A project environment variable of the same name overrides them, except
// TRANSIT_MCP_REALTIME_DISABLED_OPERATORS, which adds to the defaults (deploymentEnv): turning a default operator
// back on is a change to this file, never a side effect of setting the variable for something else.
// The leading underscore keeps this file from being served as a function of its own.

/** Catalonia: FGC live data stays off until its reuse terms are resolved; AMB's are verified (docs/data-licensing.md). */
const CATALONIA = { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" };

/**
 * The defaults for the regions this deployment serves (TRANSIT_MCP_REGIONS, else TRANSIT_MCP_REGION, Catalonia when
 * unset). Catalonia's apply whenever Catalonia is served: with several regions a bare operator id applies only to
 * the regions that have it. Without Catalonia there are none: an unknown id in TRANSIT_MCP_REALTIME_DISABLED_OPERATORS
 * stops startup.
 */
export function deploymentDefaults(env) {
  const regions = (env.TRANSIT_MCP_REGIONS || env.TRANSIT_MCP_REGION || "catalonia").split(",").map((s) => s.trim());
  return regions.includes("catalonia") ? CATALONIA : {};
}

/** The environment the handler runs with: defaults, then the project's variables; disabled operators are combined. */
export function deploymentEnv(env) {
  const defaults = deploymentDefaults(env);
  const disabled = [defaults.TRANSIT_MCP_REALTIME_DISABLED_OPERATORS, env.TRANSIT_MCP_REALTIME_DISABLED_OPERATORS].filter(Boolean).join(",");
  return { ...defaults, ...env, ...(disabled ? { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: disabled } : {}) };
}
