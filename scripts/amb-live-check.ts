/**
 * AMB live-data check for a public deployment (docs/vercel.md, "Monitoring"). It asks the real MCP endpoint
 * for stop_board at busy AMB hub stops, the way a client does, and reads the answer's own provenance:
 *   1. primary:   the amb-trip-updates feed was fetched and is live (not disabled, not failed, not stale);
 *   2. secondary: at least one live AMB row at one of the hubs.
 * It stops at the first hub with live rows (one call on a normal day) and fails at once when the feed itself
 * is not live, since that is the same at every stop. Outside 07:00–21:00 Europe/Madrid it skips without calling.
 * A network error, timeout or gateway error (502/503/504) is retried once after 10 s; any answer is final.
 *
 * Usage: node --experimental-strip-types scripts/amb-live-check.ts <https://host/mcp> [hub stop ids…]
 * Exit 0 = ok or skipped, 1 = failed. VIALO_CHECK_NOW=<ISO time> overrides the clock for the hours check (tests).
 * VIALO_IGNORE_HOURS=1 checks at any hour (the workflow sets it on a manual run; at night few buses may run).
 */
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

/** Busy AMB stops served every day of the year: ≥ 10 scheduled AMB departures an hour each, 07:00–21:00, Sundays included. */
export const HUBS = ["AMB_001789", "AMB_100800", "AMB_001101"]; // Hospital de Bellvitge, Badalona Pompeu Fabra, Pl. Vila Santa Coloma
export const FEED_ID = "amb-trip-updates";
/** Same as the feed's staleAfterSeconds in src/regions/catalonia.ts: past it, the server itself stops calling AMB data live. */
export const MAX_AGE_S = 180;
export const SERVICE_HOURS = { from: 7, to: 21 }; // Europe/Madrid local hours; the window is [from, to)
const PAUSE_MS = 3000; // between calls: the production firewall allows 30 requests a minute per address
const RETRY_MS = 10_000; // one retry, only for a transient failure to reach the endpoint
const TRANSIENT_STATUS = [502, 503, 504];
const FETCH_FAILURES = ["fetch-failed", "http-status", "decode-failed", "unrecognized-response", "unexpected-payload"];

export interface Outcome {
  verdict: "ok" | "fail" | "next";
  /** Which signal failed, for the failure message. */
  signal?: string;
  message: string;
  /** "next" only: the feed was live, the hub just had no live row. */
  feedLive?: boolean;
}

interface Feed {
  feedId: string;
  coverage: string;
  reason: string | null;
  detail: string;
}
interface Board {
  status?: string;
  stop?: { name?: string } | null;
  perOperator?: Array<{ operatorId: string; feeds: Feed[]; counts: Record<string, number> }>;
  realtimeProvenance?: Array<{ feedId: string; ageSeconds: number | null; feedTimestamp: string | null; fetchedAt: string | null; fromCache: boolean | null }>;
}

export function madridHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", hour: "numeric", hourCycle: "h23" }).format(d));
}

export const inServiceHours = (d: Date): boolean => madridHour(d) >= SERVICE_HOURS.from && madridHour(d) < SERVICE_HOURS.to;

/** Verdict for one stop_board answer (its structuredContent). */
export function assessBoard(stopId: string, b: Board): Outcome {
  const where = `${stopId}${b.stop?.name ? ` (${b.stop.name})` : ""}`;
  if (b.status !== "ok") return { verdict: "next", message: `${where}: stop_board status ${b.status ?? "missing"}, hub skipped` };
  const amb = b.perOperator?.find((o) => o.operatorId === "amb");
  if (!amb) return { verdict: "next", message: `${where}: no AMB operator in the answer, hub skipped` };
  const feed = amb.feeds.find((f) => f.feedId === FEED_ID);
  if (!feed) return { verdict: "fail", signal: "AMB feed not consulted", message: `${where}: the answer names no ${FEED_ID} feed` };
  const p = b.realtimeProvenance?.find((x) => x.feedId === FEED_ID);
  const age = p?.ageSeconds ?? null;
  const prov = p ? `feed time ${p.feedTimestamp}, fetched ${p.fetchedAt}, fromCache ${p.fromCache}` : "no provenance";
  if (feed.reason === "disabled-on-server") return { verdict: "fail", signal: "AMB disabled", message: `${where}: ${feed.detail}` };
  if (feed.reason === "stale-feed" || (age !== null && age > MAX_AGE_S)) {
    return { verdict: "fail", signal: "AMB feed stale", message: `${where}: ${FEED_ID} is ${age ?? "?"} s old (limit ${MAX_AGE_S} s); ${prov}. ${feed.detail}` };
  }
  if (feed.coverage !== "live") {
    const signal = FETCH_FAILURES.includes(feed.reason ?? "") ? "AMB feed fetch failed" : "AMB feed not live";
    return { verdict: "fail", signal, message: `${where}: ${FEED_ID} ${feed.coverage} (${feed.reason}): ${feed.detail}` };
  }
  const live = Object.entries(amb.counts).reduce((n, [status, c]) => (status === "scheduled-only" || status === "no-data" ? n : n + c), 0);
  const rows = Object.entries(amb.counts).map(([s, c]) => `${s} ${c}`).join(", ") || "no rows";
  const msg = `${where}: ${FEED_ID} live, ${age ?? "?"} s old, ${prov}; AMB rows: ${rows}`;
  return live > 0 ? { verdict: "ok", message: msg } : { verdict: "next", message: msg, feedLive: true };
}

/** One stateless tools/call (no initialize needed). Throws on anything but a tool answer. */
async function stopBoard(url: string, stopId: string): Promise<Board> {
  const transient = (e: Error) => Object.assign(e, { transient: true });
  const res = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": "2025-06-18",
      "user-agent": "vialo-monitor",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "stop_board", arguments: { stop_id: stopId, window_minutes: 60, limit: 20 } } }),
    signal: AbortSignal.timeout(30_000),
  }).catch((e: Error) => Promise.reject(transient(e)));
  const text = await res.text();
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
    throw TRANSIENT_STATUS.includes(res.status) ? transient(e) : e;
  }
  // The server answers either plain JSON or one SSE "message" event whose data line is the JSON-RPC response.
  const json = (res.headers.get("content-type") ?? "").includes("text/event-stream") ? (/^data: (.*)$/m.exec(text)?.[1] ?? "") : text;
  const msg = JSON.parse(json) as { error?: { message: string }; result?: { isError?: boolean; structuredContent?: Board; content?: Array<{ text?: string }> } };
  if (msg.error) throw new Error(`JSON-RPC error: ${msg.error.message}`);
  if (msg.result?.isError || !msg.result?.structuredContent) throw new Error(`tool error: ${msg.result?.content?.[0]?.text?.slice(0, 200) ?? "no structured answer"}`);
  return msg.result.structuredContent;
}

export async function run(url: string, hubs: string[], now: Date, log: (line: string) => void, checkHours = true): Promise<Outcome> {
  if (checkHours && !inServiceHours(now)) {
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Madrid", timeStyle: "short" }).format(now);
    return { verdict: "ok", message: `skipped: outside service hours (${local} Europe/Madrid; checked ${SERVICE_HOURS.from}:00–${SERVICE_HOURS.to}:00)` };
  }
  const seen: string[] = [];
  let feedLive = false;
  for (const [i, stopId] of hubs.entries()) {
    if (i > 0) await new Promise((ok) => setTimeout(ok, PAUSE_MS));
    let board: Board | undefined;
    for (let attempt = 1; !board; attempt++) {
      try {
        board = await stopBoard(url, stopId);
      } catch (e) {
        const err = e as Error & { cause?: { code?: string }; transient?: boolean };
        const what = `${url} stop_board ${stopId}: ${err.message}${err.cause?.code ? ` (${err.cause.code})` : ""}`;
        if (attempt > 1 || !err.transient) return { verdict: "fail", signal: "endpoint", message: attempt > 1 ? `${what} (after one retry)` : what };
        log(`${what}; retrying once in ${RETRY_MS / 1000} s`);
        await new Promise((ok) => setTimeout(ok, RETRY_MS));
      }
    }
    const o = assessBoard(stopId, board);
    if (o.verdict !== "next") return o;
    log(o.message);
    seen.push(o.message);
    feedLive ||= o.feedLive === true;
  }
  return feedLive
    ? { verdict: "fail", signal: "no live rows at hubs", message: `fresh ${FEED_ID} feed but no live AMB row at ${hubs.length} hub(s) in service hours: ${seen.join(" | ")}` }
    : { verdict: "fail", signal: "no hub answered", message: `no hub returned AMB data (stop ids changed after a timetable refresh?): ${seen.join(" | ")}` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [url, ...args] = process.argv.slice(2);
  if (!url) {
    console.error("usage: amb-live-check.ts <mcp-url> [hub stop ids…]");
    process.exit(2);
  }
  const now = process.env.VIALO_CHECK_NOW ? new Date(process.env.VIALO_CHECK_NOW) : new Date();
  const o = await run(url, args.length ? args : HUBS, now, console.log, process.env.VIALO_IGNORE_HOURS !== "1");
  const line = o.verdict === "fail" ? `FAIL [${o.signal}]: ${o.message}` : o.message.startsWith("skipped") ? o.message : `OK: ${o.message}`;
  console.log(process.env.GITHUB_ACTIONS && o.verdict === "fail" ? `::error title=AMB live data: ${o.signal}::${line}` : line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### AMB live data\n\n${line}\n`);
  process.exit(o.verdict === "fail" ? 1 : 0);
}
