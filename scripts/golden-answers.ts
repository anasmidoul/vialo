/**
 * Golden answers: call every tool of a region on a fixed question set, at a fixed clock, and write
 * the answers (text + structured content) as JSON. Run it on two code trees against stores built
 * from the SAME feed files, then compare: the migration's regression gate (docs/spain.md).
 *
 *   npx tsx scripts/golden-answers.ts --region catalonia --data-dir <dir> --queries test/golden/catalonia.json \
 *       --now 2026-12-16T17:45:00Z [--rt-dir test/fixtures/spain-rail/rt] --out answers.json
 *   npx tsx scripts/golden-answers.ts --compare base.json branch.json [--expected test/golden/catalonia-expected.json]
 *
 * --rt-dir serves recorded GTFS-RT snapshots for the Renfe URLs (file name = URL basename + _<stamp>.pb);
 * every other live source answers 404, so its answers are the "unavailable" path. Without it: offline.
 * Volatile values (store version, ingest time, durations) are masked so only answers are compared.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../src/mcp/context.js";
import { createServer } from "../src/mcp/server.js";
import { getRegion } from "../src/regions/index.js";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
};

interface Query {
  id: string;
  tool: string;
  args: Record<string, unknown>;
}
interface Answer {
  id: string;
  tool: string;
  args: Record<string, unknown>;
  isError: boolean;
  text: string;
  structured: unknown;
}

const VOLATILE_KEYS = new Set(["storeVersion", "ingestedAt", "sourceLastModified", "durationMs", "elapsedMs", "cpuMs", "switchedAt", "builtAt"]);
function mask(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(mask);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, VOLATILE_KEYS.has(k) ? "<masked>" : mask(x)]));
  }
  return typeof v === "string" ? maskText(v) : v;
}
const maskText = (s: string) => s.replace(/\b[0-9a-f]{12}\b/g, "<store>").replace(/ingested \d{4}-\d\d-\d\dT[\d:.]+Z/g, "ingested <time>");

async function run(): Promise<void> {
  const region = getRegion(arg("region") ?? "catalonia");
  const queries = JSON.parse(readFileSync(arg("queries")!, "utf8")) as Query[];
  const nowMs = Date.parse(arg("now") ?? "2026-12-16T17:45:00Z");
  const rtDir = arg("rt-dir");
  const files = rtDir ? readdirSync(rtDir) : [];
  const fetchImpl = async (input: string | URL | Request): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const base = url.split("?")[0]!.split("/").pop()!.replace(/\.pb$/, "");
    const hit = url.startsWith("https://gtfsrt.renfe.com/") ? files.find((f) => f.replace(/_\d{8}T\d{6}Z\.pb$/, "") === base) : undefined;
    return hit ? new Response(readFileSync(join(rtDir!, hit)), { status: 200 }) : new Response("not recorded", { status: 404 });
  };
  const ctx = new AppContext({
    region,
    dataDir: arg("data-dir") ?? "data",
    now: () => nowMs,
    realtime: rtDir ? { fetch: fetchImpl as typeof fetch, env: {}, now: () => nowMs } : { offline: true, env: {} },
  });
  const server = createServer(ctx);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "golden", version: "1" });
  await client.connect(b);
  const out: Answer[] = [];
  for (const q of queries) {
    const r = await client.callTool({ name: q.tool, arguments: q.args });
    const text = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
    // A text line that is JSON (the detail after the summary) is masked like the structured content.
    const masked = text
      .split("\n")
      .map((l) => {
        if (!l.startsWith("{")) return maskText(l);
        try {
          return JSON.stringify(mask(JSON.parse(l)));
        } catch {
          return maskText(l);
        }
      })
      .join("\n");
    out.push({ id: q.id, tool: q.tool, args: q.args, isError: !!r.isError, text: masked, structured: mask(r.structuredContent ?? null) });
  }
  await client.close();
  writeFileSync(arg("out")!, JSON.stringify(out, null, 1));
  console.error(`${out.length} answers → ${arg("out")}`);
}

/**
 * Compare two answer files. Every differing answer is listed; one is "expected" only when the
 * expectations file names its id with the reason (an intentional coverage change), never silently.
 */
function compare(baseFile: string, branchFile: string, expectedFile?: string): number {
  const base = new Map((JSON.parse(readFileSync(baseFile, "utf8")) as Answer[]).map((x) => [x.id, x]));
  const branch = new Map((JSON.parse(readFileSync(branchFile, "utf8")) as Answer[]).map((x) => [x.id, x]));
  const expected = expectedFile ? (JSON.parse(readFileSync(expectedFile, "utf8")) as Record<string, string>) : {};
  let regressions = 0;
  for (const [id, b] of base) {
    const n = branch.get(id);
    const same = n && n.text === b.text && JSON.stringify(n.structured) === JSON.stringify(b.structured) && n.isError === b.isError;
    if (same) continue;
    const why = expected[id];
    console.log(`${why ? "EXPECTED" : "DIFF    "} ${id} (${b.tool})${why ? ` — ${why}` : ""}`);
    if (!why) {
      regressions++;
      if (!n) console.log("  missing in branch");
      else if (n.text !== b.text) printTextDiff(b.text, n.text);
      else console.log("  text identical; structured content differs");
    }
  }
  console.log(`${base.size} answers compared, ${regressions} unexplained difference(s).`);
  return regressions;
}

function printTextDiff(a: string, b: string): void {
  const al = a.split("\n");
  const bl = b.split("\n");
  for (let i = 0; i < Math.max(al.length, bl.length); i++) {
    if (al[i] === bl[i]) continue;
    if (al[i] !== undefined) console.log(`  - ${al[i]!.slice(0, 240)}`);
    if (bl[i] !== undefined) console.log(`  + ${bl[i]!.slice(0, 240)}`);
  }
}

if (process.argv.includes("--compare")) {
  const i = process.argv.indexOf("--compare");
  process.exitCode = compare(process.argv[i + 1]!, process.argv[i + 2]!, arg("expected")) ? 1 : 0;
} else {
  await run();
}
