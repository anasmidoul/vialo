// Vercel Function for /mcp and /health (vercel.json); the logic is in src/vercel.ts, built by `npm run build`.
import process from "node:process";
import { createVercelHandler } from "../dist/src/vercel.js";

// This deployment's defaults; a project environment variable of the same name overrides them.
// FGC live data stays off until its reuse terms are resolved; AMB's are verified (docs/data-licensing.md).
const DEFAULTS = { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" };

export default createVercelHandler({ ...DEFAULTS, ...process.env });
