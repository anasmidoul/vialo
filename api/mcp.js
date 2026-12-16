// Vercel Function for /mcp and /health (vercel.json); the logic is in src/vercel.ts, built by `npm run build`.
import process from "node:process";
import { createVercelHandler } from "../dist/src/vercel.js";
import { deploymentDefaults } from "./_defaults.js";

export default createVercelHandler({ ...deploymentDefaults(process.env), ...process.env });
