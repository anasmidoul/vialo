/**
 * Build the static store for a region.
 *
 *   npm run ingest -- [--region catalonia] [--data-dir data] [--feed <id>=<zip|dir>]... [--offline] [--force] [--prune] [--no-switch]
 *
 * Sources per feed: --feed override, then the region config's sources (local env var, then URL).
 * With --offline or TRANSIT_MCP_OFFLINE=1 the network is never touched.
 * Prints a JSON summary (incl. peak RSS) on stdout; progress goes to stderr.
 * Built to dist/src/ingest.js, so a production image (no tsx) runs it as `node dist/src/ingest.js`;
 * the HTTP server's scheduled refresh (src/remote/refresh.ts) runs it as a child process.
 */
import { resolve } from "node:path";
import { DEFAULT_REGION_ID, getRegion } from "./regions/index.js";
import { ingestRegion } from "./store/ingest.js";
import { EXIT_INGEST_BUSY, IngestBusyError } from "./store/layout.js";

function parseArgs(argv: string[]) {
  const out = { region: process.env.TRANSIT_MCP_REGION || DEFAULT_REGION_ID, dataDir: process.env.TRANSIT_MCP_DATA_DIR || "data", feeds: {} as Record<string, string>, offline: false, force: false, prune: false, noSwitch: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === "--region") out.region = next();
    else if (a === "--data-dir") out.dataDir = next();
    else if (a === "--feed") {
      const v = next();
      const eq = v.indexOf("=");
      if (eq <= 0) throw new Error(`--feed expects <id>=<path>, got ${v}`);
      out.feeds[v.slice(0, eq)] = resolve(v.slice(eq + 1));
    } else if (a === "--offline") out.offline = true;
    else if (a === "--force") out.force = true;
    else if (a === "--prune") out.prune = true;
    else if (a === "--no-switch") out.noSwitch = true;
    else throw new Error(`Unknown argument ${a}`);
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const started = Date.now();
let result: Awaited<ReturnType<typeof ingestRegion>>;
try {
  result = await ingestRegion({
    region: getRegion(args.region),
    dataDir: resolve(args.dataDir),
    feedOverrides: args.feeds,
    offline: args.offline || process.env.TRANSIT_MCP_OFFLINE === "1",
    force: args.force,
    prune: args.prune,
    noSwitch: args.noSwitch,
    log: (m) => console.error(`${((Date.now() - started) / 1000).toFixed(1).padStart(6)}s ${m}`),
  });
} catch (e) {
  if (!(e instanceof IngestBusyError)) throw e;
  console.error(`ingest skipped: ${e.message}`);
  process.exit(EXIT_INGEST_BUSY);
}
const ru = process.resourceUsage();
// The JSON summary on stdout is this CLI's output (the HTTP server's refresh reads storeVersion from it).
// eslint-disable-next-line no-console
console.log(
  JSON.stringify(
    {
      regionId: result.regionId,
      storeVersion: result.storeVersion,
      dbPath: result.dbPath,
      reused: result.reused,
      durationMs: result.durationMs,
      // maxRSS is in kilobytes on all platforms per Node docs
      peakRssMB: Math.round(ru.maxRSS / 1024),
      totals: result.meta.totals,
      feeds: result.meta.feeds.map((f) => ({ feedId: f.feedId, version: f.version, source: f.source, durationMs: f.durationMs, counts: f.counts })),
      pruned: result.pruned,
    },
    null,
    2,
  ),
);
