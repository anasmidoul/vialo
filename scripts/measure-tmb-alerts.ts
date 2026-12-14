/**
 * Measure TMB alert resolution per feed (metro, bus) over the redacted captures that `npm run
 * verify:tmb` saved under <dataDir>/verify/tmb/, against the current static store. Offline: the
 * captures are replayed through the real RealtimeService (fake fetch, fake keys); nothing is fetched.
 * Prints, per capture and feed, the selector resolution, the coverage the gate assigns, and the
 * unresolved stop codes, so a promotion to live can be justified (or refused) from evidence.
 *
 *   npx tsx scripts/measure-tmb-alerts.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RealtimeService } from "../src/realtime/service.js";
import { DEFAULT_REGION_ID, getRegion } from "../src/regions/index.js";
import { openCurrentStore } from "../src/store/index.js";

const region = getRegion(process.env.TRANSIT_MCP_REGION ?? DEFAULT_REGION_ID);
const dataDir = process.env.TRANSIT_MCP_DATA_DIR ?? "data";
const dir = join(dataDir, "verify", "tmb");
let files: string[];
try {
  files = readdirSync(dir).filter((f) => /-alerts-(metro|bus)\.json$/.test(f)).sort();
} catch {
  console.error(`No captures in ${dir}: run \`npm run verify:tmb\` first.`);
  process.exit(2);
}
// Capture file name: <ISO time with ':' and '.' removed>-alerts-<network>.json
const stamp = (f: string) => f.slice(0, 17);
const when = (f: string) => Date.parse(`${f.slice(0, 13)}:${f.slice(13, 15)}:${f.slice(15, 17)}.${f.slice(17, 20)}Z`);
const store = openCurrentStore(region.id, dataDir, { stopNameVocabulary: region.stopNameVocabulary ?? null });
for (const t of [...new Set(files.map(stamp))]) {
  for (const [network, feedId] of [["metro", "tmb-alerts-metro"], ["bus", "tmb-alerts-bus"]] as const) {
    const f = files.find((x) => stamp(x) === t && x.endsWith(`-alerts-${network}.json`));
    if (!f) continue;
    const raw = JSON.parse(readFileSync(join(dir, f), "utf8")) as { body?: unknown };
    const body = raw.body ?? raw; // verify:tmb wraps the redacted response with its metadata
    const now = when(f) + 5_000;
    const svc = new RealtimeService(region, store, {
      fetch: (() => Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }))) as typeof fetch,
      env: { TMB_APP_ID: "measure", TMB_APP_KEY: "measure" },
      now: () => now,
      offline: false,
    });
    const s = await svc.alerts("tmb", feedId);
    const r = s.resolution;
    const ents = s.items.flatMap((a) => a.informedEntities);
    const unresolved = [...new Set(ents.filter((e) => e.rtStopId !== null && e.stopId === null).map((e) => e.rtStopId))];
    console.log(
      `${f.slice(0, 20)} ${feedId.padEnd(17)} alerts=${s.items.length} selectors ${r?.informedEntitiesResolved ?? 0}/${r?.informedEntitiesTotal ?? 0}` +
        ` (${r?.informedEntityResolutionRate !== null && r ? (r.informedEntityResolutionRate * 100).toFixed(1) : "-"}%)` +
        ` via-shared-registry=${ents.filter((e) => e.stopId?.startsWith("AMB_")).length} coverage=${s.coverage}${s.note.reason ? ` (${s.note.reason})` : ""}` +
        (unresolved.length ? `\n    unresolved stop codes: ${unresolved.join(", ")}` : ""),
    );
  }
}
store.close();
