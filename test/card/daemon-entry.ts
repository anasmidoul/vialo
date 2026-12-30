import { readFileSync } from "node:fs";
import { runDaemon } from "../../src/card/daemon.js";
import { isGoal } from "../../src/regions/card-sites.js";

const [file = "", card = "", goal = "", ai] = process.argv.slice(2);
await runDaemon(JSON.parse(readFileSync(file, "utf8")), card, isGoal(goal) ? goal : "see", ai === "ai");
