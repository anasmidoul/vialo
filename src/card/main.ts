#!/usr/bin/env node
import { main } from "./cli.js";
import { PRODUCTION } from "./config.js";

await main(process.argv.slice(2), PRODUCTION);
