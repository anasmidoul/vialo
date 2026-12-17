/**
 * Standard GTFS-RT protobuf adapter. Transports:
 *  - gtfs-rt-url: a fixed URL;
 *  - opendatasoft-file: the current file URL is resolved through the portal's records API on EVERY
 *    fetch, because Opendatasoft hash URLs change whenever the dataset is republished.
 */
import type { RealtimeFeedConfig } from "../../config/types.js";
import { decodeFeed, FeedDecodeError } from "../gtfs-rt-decode.js";
import { carriesCredentials, fetchBytes, fetchJson, redactUrl, resolveAuth, RtFetchError, withQuery, type FetchLike } from "../http.js";
import type { AdapterContext, AdapterOutcome, RealtimeAdapter } from "./types.js";

/** Records API URL for an Opendatasoft dataset's current file. */
export function opendatasoftRecordsUrl(portal: string, dataset: string): string {
  if (!/^[A-Za-z0-9_.-]+$/.test(dataset)) throw new RtFetchError("invalid-url", "invalid dataset id");
  const base = new URL(portal);
  return `${base.origin}/api/explore/v2.1/catalog/datasets/${dataset}/records?limit=1&select=file`;
}

/**
 * Resolve the current file URL of an Opendatasoft dataset. The URL comes from untrusted JSON, so it
 * must be https on the SAME origin as the portal (no redirect to arbitrary hosts).
 */
export async function resolveOpendatasoftFileUrl(
  fetchImpl: FetchLike,
  portal: string,
  dataset: string,
  opts: { timeoutMs: number; headers?: Record<string, string> },
): Promise<string> {
  const body = await fetchJson(fetchImpl, opendatasoftRecordsUrl(portal, dataset), opts);
  const results = typeof body === "object" && body !== null ? (body as { results?: unknown }).results : undefined;
  const first = Array.isArray(results) ? (results[0] as unknown) : undefined;
  const file = typeof first === "object" && first !== null ? (first as { file?: unknown }).file : undefined;
  const url = typeof file === "object" && file !== null ? (file as { url?: unknown }).url : undefined;
  if (typeof url !== "string" || url.length === 0 || url.length > 2048) {
    throw new RtFetchError("unrecognized-response", "records API returned no file URL");
  }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new RtFetchError("unrecognized-response", "records API returned an invalid file URL");
  }
  // origin ignores user:password@, which would otherwise be fetched and echoed in error messages.
  if (u.protocol !== "https:" || u.origin !== new URL(portal).origin || u.username !== "" || u.password !== "") {
    throw new RtFetchError("unrecognized-response", "records API file URL is not on the portal origin");
  }
  return u.toString();
}

async function fetchGtfsRt(feed: RealtimeFeedConfig, ctx: AdapterContext): Promise<AdapterOutcome> {
  const auth = resolveAuth(feed.auth, ctx.env);
  if (auth.missing.length > 0) {
    return {
      ok: false,
      reason: "missing-credentials",
      detail: `Set ${auth.missing.join(", ")} to enable this feed.`,
      sourceUrl: null,
    };
  }
  let url: string;
  try {
    if (feed.transport.kind === "gtfs-rt-url") {
      url = feed.transport.url;
    } else if (feed.transport.kind === "opendatasoft-file") {
      url = await resolveOpendatasoftFileUrl(ctx.fetch, feed.transport.portal, feed.transport.dataset, {
        timeoutMs: ctx.timeoutMs,
        headers: auth.headers,
      });
    } else {
      return {
        ok: false,
        reason: "adapter-misconfigured",
        detail: `gtfs-rt adapter cannot use transport '${feed.transport.kind}'.`,
        sourceUrl: null,
      };
    }
  } catch (e) {
    const kind = e instanceof RtFetchError ? e.kind : "network";
    return {
      ok: false,
      reason: kind === "unrecognized-response" ? "file-url-unresolved" : "fetch-failed",
      detail: `Could not resolve the current feed file URL (${(e as Error).message}).`,
      sourceUrl: feed.transport.kind === "opendatasoft-file" ? redactUrl(opendatasoftRecordsUrlSafe(feed)) : null,
    };
  }
  const fullUrl = withQuery(url, auth.query);
  const sourceUrl = redactUrl(fullUrl);
  const fetchedAtMs = ctx.now();
  let bytes: Uint8Array;
  let lastModifiedMs: number | undefined;
  try {
    bytes = await fetchBytes(ctx.fetch, fullUrl, {
      timeoutMs: ctx.timeoutMs,
      maxBytes: ctx.maxBytes,
      headers: auth.headers,
      credentialed: carriesCredentials(auth),
      onResponse: (res) => {
        const lm = Date.parse(res.headers.get("last-modified") ?? "");
        if (Number.isFinite(lm)) lastModifiedMs = lm;
      },
    });
  } catch (e) {
    const status = e instanceof RtFetchError ? e.status : null;
    if (status === 401 || status === 403) {
      return { ok: false, reason: "auth-rejected", detail: `Source rejected the request (HTTP ${status}).`, sourceUrl };
    }
    return { ok: false, reason: "fetch-failed", detail: `Fetch failed: ${(e as Error).message}.`, sourceUrl };
  }
  try {
    return { ok: true, kind: "gtfs-rt", feed: decodeFeed(bytes), fetchedAtMs, sourceUrl, ...(lastModifiedMs !== undefined ? { lastModifiedMs } : {}) };
  } catch (e) {
    if (e instanceof FeedDecodeError) return { ok: false, reason: "decode-failed", detail: e.message, sourceUrl };
    throw e;
  }
}

function opendatasoftRecordsUrlSafe(feed: RealtimeFeedConfig): string {
  try {
    return feed.transport.kind === "opendatasoft-file"
      ? opendatasoftRecordsUrl(feed.transport.portal, feed.transport.dataset)
      : "";
  } catch {
    return "";
  }
}

export const gtfsRtAdapter: RealtimeAdapter = {
  name: "gtfs-rt",
  unverified: false,
  fetch: (feed, ctx) => fetchGtfsRt(feed, ctx),
};
