/**
 * LIVE SMOKE CHECK — hits the real Renfe and FGC endpoints. NOT part of the test suite (`npm test`
 * is offline and deterministic). Run with `npm run smoke:live`.
 *
 * Asserts structural health only: the current FGC file URLs resolve, every payload decodes as
 * GTFS-RT, entity counts are > 0 (TripUpdates / VehiclePositions during service hours), and the
 * header timestamp is fresh within each feed's staleAfterSeconds.
 *
 * Exit codes: 0 = healthy, or network unavailable (reported as SKIPPED with a warning);
 *             1 = structural failure (decode error, empty feed in service hours, stale header,
 *                 FGC URL not resolvable from a reachable portal).
 */
import type { RealtimeFeedConfig } from "../src/config/types.js";
import { toLocal } from "../src/core/time.js";
import { resolveOpendatasoftFileUrl } from "../src/realtime/adapters/gtfs-rt.js";
import { decodeFeed, FeedDecodeError } from "../src/realtime/gtfs-rt-decode.js";
import { fetchBytes, redactUrl, RtFetchError } from "../src/realtime/http.js";
import { getRegion } from "../src/regions/index.js";

type Status = "OK" | "WARN" | "FAIL" | "SKIPPED";
interface Result {
  feed: string;
  status: Status;
  detail: string;
}

const region = getRegion(process.env.TRANSIT_MCP_REGION ?? "catalonia");
const feeds = region.realtimeFeeds.filter((f) => f.adapter === "gtfs-rt");
const TIMEOUT_MS = 15_000;

function isNetworkError(e: unknown): boolean {
  return e instanceof RtFetchError && (e.kind === "network" || e.kind === "timeout");
}

async function check(feed: RealtimeFeedConfig): Promise<Result> {
  let url: string;
  try {
    if (feed.transport.kind === "gtfs-rt-url") url = feed.transport.url;
    else if (feed.transport.kind === "opendatasoft-file") {
      url = await resolveOpendatasoftFileUrl(fetch, feed.transport.portal, feed.transport.dataset, { timeoutMs: TIMEOUT_MS });
    } else return { feed: feed.id, status: "WARN", detail: `transport ${feed.transport.kind} not checked` };
  } catch (e) {
    if (isNetworkError(e)) return { feed: feed.id, status: "SKIPPED", detail: `network unavailable: ${(e as Error).message}` };
    return { feed: feed.id, status: "FAIL", detail: `FGC file URL resolution failed: ${(e as Error).message}` };
  }
  let bytes: Uint8Array;
  try {
    bytes = await fetchBytes(fetch, url, { timeoutMs: TIMEOUT_MS });
  } catch (e) {
    if (isNetworkError(e)) return { feed: feed.id, status: "SKIPPED", detail: `network unavailable: ${(e as Error).message}` };
    return { feed: feed.id, status: "FAIL", detail: `fetch ${redactUrl(url)}: ${(e as Error).message}` };
  }
  let decoded;
  try {
    decoded = decodeFeed(bytes);
  } catch (e) {
    return { feed: feed.id, status: "FAIL", detail: e instanceof FeedDecodeError ? e.message : String(e) };
  }
  const now = Math.floor(Date.now() / 1000);
  const age = decoded.timestamp === null ? null : now - decoded.timestamp;
  const count =
    feed.kind === "trip-updates" ? decoded.tripUpdates.length : feed.kind === "alerts" ? decoded.alerts.length : decoded.vehiclePositions.length;
  const local = toLocal(now, region.timezone).seconds;
  const serviceHours = local >= 6 * 3600 && local <= 23 * 3600;
  const summary = `v${decoded.gtfsRealtimeVersion} entities=${decoded.entityCount} ${feed.kind}=${count} bytes=${bytes.byteLength} age=${age ?? "?"}s (stale>${feed.staleAfterSeconds}s)`;
  if (age === null) return { feed: feed.id, status: "FAIL", detail: `no header timestamp; ${summary}` };
  if (age > feed.staleAfterSeconds) return { feed: feed.id, status: "FAIL", detail: `stale header; ${summary}` };
  if (count === 0 && feed.kind !== "alerts") {
    return serviceHours
      ? { feed: feed.id, status: "FAIL", detail: `empty during service hours; ${summary}` }
      : { feed: feed.id, status: "WARN", detail: `empty (outside service hours); ${summary}` };
  }
  return { feed: feed.id, status: count === 0 ? "WARN" : "OK", detail: summary };
}

console.log("== LIVE SMOKE (real network; not part of the test suite) ==");
const results: Result[] = [];
for (const f of feeds) {
  const r = await check(f);
  results.push(r);
  console.log(`${r.status.padEnd(7)} ${r.feed.padEnd(24)} ${r.detail}`);
}
const failed = results.filter((r) => r.status === "FAIL");
const skipped = results.filter((r) => r.status === "SKIPPED");
if (failed.length > 0) {
  console.error(`LIVE SMOKE: ${failed.length} structural failure(s).`);
  process.exit(1);
}
if (skipped.length > 0) console.warn(`LIVE SMOKE: ${skipped.length} feed(s) SKIPPED (network unavailable) — not a failure.`);
console.log(`LIVE SMOKE: ${results.filter((r) => r.status === "OK").length}/${results.length} OK.`);
