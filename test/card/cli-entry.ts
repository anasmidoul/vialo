import { readFileSync } from "node:fs";
import { main } from "../../src/card/cli.js";

await main(process.argv.slice(3), JSON.parse(readFileSync(process.argv[2]!, "utf8")));
