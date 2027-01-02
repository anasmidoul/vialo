import { PRODUCTION } from "./config.js";
import { runDaemon } from "./daemon.js";
import { isGoal } from "../regions/card-sites.js";

const [card = "", goal = "", ai] = process.argv.slice(2);
await runDaemon(PRODUCTION, card, isGoal(goal) ? goal : "see", ai === "ai");
