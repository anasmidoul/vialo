/**
 * Golden answers: call every tool of a region on a fixed question set, at a fixed clock, and write
 * the answers (text + structured content) as JSON. Run it on two code trees against stores built
 * from the SAME feed files, then compare: the migration's regression gate (docs/spain.md).
 *
 *   npx tsx scripts/golden-answers.ts --region catalonia --data-dir <dir> --queries test/golden/catalonia.json \
 *       --now 2026-12-16T17:45:00Z [--rt-dir test/fixtures/spain-rail/rt] --out answers.json
 *   npx tsx scripts/golden-answers.ts --compare base.json branch.json [--expected test/golden/catalonia-expected.json]
 *
 * --rename-args '<regex>=<text>' rewrites the query arguments before calling (e.g. REN_=ROD_, ids that a
 * merged region names differently). The expectations file is either { "<answer id>": "<reason>" } or
 *   { "renames": [{ "from": "<regex>", "to": "<text>", "reason": "…" }],   applied to the base answers first
 *     "regionWide": { "<key>": "<reason>" },   at this key, at any depth, the branch may list more: every base
 *                                              entry must still be there, unchanged and in the same order
 *     "answers": { "<answer id>": "<reason>" | { "reason": "…", "ifChanged": true } } }
 * An expectation that no longer matches a difference fails the comparison too (stale), unless it is marked
 * ifChanged: a change landing from another branch (listed before it is merged), allowed but not required.
 *
 * --rt-dir serves recorded GTFS-RT snapshots for the Renfe URLs (file name = URL basename + _<stamp>.pb);
 * every other live source answers 404, so its answers are the "unavailable" path. Without it: offline.
 * Volatile values (store version, ingest time, durations) are masked so only answers are compared.
 */
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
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
  const renameArgs = arg("rename-args")?.split("=") as [string, string] | undefined;
  const queryText = readFileSync(arg("queries")!, "utf8");
  const queries = JSON.parse(renameArgs ? queryText.replace(new RegExp(renameArgs[0], "g"), renameArgs[1]) : queryText) as Query[];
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

interface Expectations {
  renames?: Array<{ from: string; to: string; reason: string }>;
  regionWide?: Record<string, string>;
  answers?: Record<string, string | { reason: string; ifChanged?: boolean }>;
}

/** Every entry of `a` is in `b`: arrays in order (b may have more), objects key by key, anything else equal. */
function contained(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) {
    if (!Array.isArray(b)) return false;
    let j = 0;
    for (const x of a) {
      while (j < b.length && !contained(x, b[j])) j++;
      if (j++ >= b.length) return false;
    }
    return true;
  }
  if (a && typeof a === "object") {
    if (!b || typeof b !== "object" || Array.isArray(b)) return false;
    return Object.entries(a).every(([k, v]) => contained(v, (b as Record<string, unknown>)[k]));
  }
  return a === b;
}

/** Region-wide keys whose base value is contained in the branch's are blanked in both; the others are left to differ. */
function blankRegionWide(a: unknown, b: unknown, keys: Set<string>): [unknown, unknown] {
  if (Array.isArray(a) && Array.isArray(b) && a.length === b.length) {
    const pairs = a.map((x, i) => blankRegionWide(x, b[i], keys));
    return [pairs.map((p) => p[0]), pairs.map((p) => p[1])];
  }
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) && !Array.isArray(b)) {
    const oa: Record<string, unknown> = { ...a };
    const ob: Record<string, unknown> = { ...b };
    for (const k of Object.keys(oa)) {
      if (!(k in ob)) continue;
      if (keys.has(k) && contained(oa[k], ob[k])) oa[k] = ob[k] = "<region-wide>";
      else [oa[k], ob[k]] = blankRegionWide(oa[k], ob[k], keys);
    }
    return [oa, ob];
  }
  return [a, b];
}

/** The same blanking for a JSON detail line of the text. */
function blankTextLines(a: string, b: string, keys: Set<string>): [string, string] {
  const al = a.split("\n");
  const bl = b.split("\n");
  if (al.length !== bl.length) return [a, b];
  for (let i = 0; i < al.length; i++) {
    if (!al[i]!.startsWith("{") || !bl[i]!.startsWith("{")) continue;
    try {
      const [x, y] = blankRegionWide(JSON.parse(al[i]!), JSON.parse(bl[i]!), keys);
      al[i] = JSON.stringify(x);
      bl[i] = JSON.stringify(y);
    } catch {
      // not JSON: compared as text
    }
  }
  return [al.join("\n"), bl.join("\n")];
}

/**
 * Compare two answer files. Every differing answer is listed; one is "expected" only when the
 * expectations file names its id with the reason (an intentional coverage change), never silently.
 */
export function compare(baseFile: string, branchFile: string, expectedFile?: string): number {
  const raw = expectedFile ? (JSON.parse(readFileSync(expectedFile, "utf8")) as Expectations | Record<string, string>) : {};
  const exp: Expectations = "answers" in raw || "renames" in raw || "regionWide" in raw ? (raw as Expectations) : { answers: raw as Record<string, string> };
  let baseText = readFileSync(baseFile, "utf8");
  for (const r of exp.renames ?? []) baseText = baseText.replace(new RegExp(r.from, "g"), r.to);
  const base = new Map((JSON.parse(baseText) as Answer[]).map((x) => [x.id, x]));
  const branch = new Map((JSON.parse(readFileSync(branchFile, "utf8")) as Answer[]).map((x) => [x.id, x]));
  const expected = exp.answers ?? {};
  const keys = new Set(Object.keys(exp.regionWide ?? {}));
  let regressions = 0;
  let explained = 0;
  for (const [id, b] of base) {
    const n = branch.get(id);
    const [bt, nt] = n ? blankTextLines(b.text, n.text, keys) : [b.text, ""];
    const [bs, ns] = n ? blankRegionWide(b.structured, n.structured, keys) : [b.structured, null];
    const same = !!n && n.isError === b.isError && bt === nt && JSON.stringify(bs) === JSON.stringify(ns);
    const entry = expected[id];
    const why = typeof entry === "string" ? entry : entry?.reason;
    if (same) {
      if (why && !(typeof entry === "object" && entry.ifChanged)) {
        regressions++;
        console.log(`STALE    ${id} (${b.tool}) is listed as changed but is identical: remove it from the expectations`);
      }
      continue;
    }
    if (why) explained++;
    console.log(`${why ? "EXPECTED" : "DIFF    "} ${id} (${b.tool})${why ? ` — ${why}` : ""}`);
    if (!why) {
      regressions++;
      if (!n) console.log("  missing in branch");
      else if (nt !== bt) printTextDiff(bt, nt);
      else if (n.isError !== b.isError) console.log(`  isError ${b.isError} → ${n.isError}`);
      else console.log(`  text identical; structured content differs: ${firstDiff(bs, ns)}`);
    }
  }
  for (const id of Object.keys(expected)) {
    if (!base.has(id)) {
      regressions++;
      console.log(`STALE    ${id} is listed in the expectations but is not a question of the base run`);
    }
  }
  console.log(`${base.size} answers compared, ${explained} listed change(s), ${regressions} unexplained difference(s).`);
  return regressions;
}

/** Path and values of the first difference (for the report). */
function firstDiff(a: unknown, b: unknown, path = ""): string {
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
      const x = (a as Record<string, unknown>)[k];
      const y = (b as Record<string, unknown>)[k];
      if (JSON.stringify(x) !== JSON.stringify(y)) return firstDiff(x, y, `${path}.${k}`);
    }
  }
  return `${path}: ${JSON.stringify(a)?.slice(0, 160)} → ${JSON.stringify(b)?.slice(0, 160)}`;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes("--compare")) {
    const i = process.argv.indexOf("--compare");
    process.exitCode = compare(process.argv[i + 1]!, process.argv[i + 2]!, arg("expected")) ? 1 : 0;
  } else {
    await run();
  }
}
