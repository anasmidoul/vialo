/**
 * EMT Madrid bus arrivals (MobilityLabs OpenAPI, openapi.emtmadrid.es). UNVERIFIED: written from EMT's published
 * OpenAPI document (read 2026-12-16) without any real keyed response. Every response is labelled unverified
 * (verifiedLive false), so the service never presents it as live (coverage "scheduled-only",
 * "unverified-source-shape") until `npm run verify:emt` has checked it against real responses.
 *
 *  Login     GET  {base}/v3/mobilitylabs/user/login/   headers email + password (required in the spec), or
 *                 XClientId + passKey; XApiKey optional → {code: "00" = OK, data: [{accessToken,
 *                 tokenSecExpiration (s; extended on each call), apiCounter: {...daily use and limit}}]}
 *  Arrivals  POST {base}/v2/transport/busemtmad/stops/{stopId}/arrives/{lineArrive}/   header accessToken,
 *                 JSON body cultureInfo, Text_StopRequired_YN, Text_EstimationsRequired_YN,
 *                 Text_IncidencesRequired_YN, DateTime_Referenced_Incidencies_YYYYMMDD (all required)
 *                 → {code, datetime, data: [{Arrive: [{line, stop, destination, bus, estimateArrive, DistanceBus, ...}]}]}
 *
 * Open points, each to settle with real responses (docs/emt-credentials.md):
 * - The spec's field descriptions of the arrivals response are shifted by one row; the reading used here
 *   (estimateArrive = seconds to arrival, 999999 = no estimate; line = line; destination) is the only consistent one.
 * - The spec documents code "03" as the arrivals' OK code and "00" for login; both are accepted on arrivals.
 * - lineArrive is a required path segment and no "every line" value is documented: the stop-wide request omits it
 *   (`.../arrives/`). If EMT rejects that, the adapter reports "unrecognized-response"; nothing is guessed.
 * - Whether `line` is EMT's public line name ("1") or its route_id ("001", which is the public name of another line).
 * - The apiCounter keys: `current` / `dailyUse` are read only when both are numbers; otherwise no quota check.
 *
 * Credentials come only from the environment (feed auth kind "login"); the token is kept in memory, never logged or
 * returned, and every error text is free of credentials. No credentials → no request at all.
 */
import { createHash } from "node:crypto";
import type { RealtimeFeedConfig } from "../../config/types.js";
import { toLocal } from "../../core/time.js";
import { fetchJson, resolveAuth, RtFetchError } from "../http.js";
import { isObj, num, str } from "./tmb-common.js";
import type { AdapterContext, AdapterOutcome, RawStopArrival, RealtimeAdapter } from "./types.js";

export const EMT_UNVERIFIED_QUALIFIER = "EMT MobilityLabs arrivals; response format not verified against a real keyed response";
/** estimateArrive value meaning "no estimate" (the spec: more than the prediction horizon). */
export const EMT_NO_ESTIMATE = 999999;
/** Stop calling once this share of the daily quota is used, so the server never exhausts the key. */
export const EMT_QUOTA_MARGIN = 0.05;
const LOGIN_PATH = "/v3/mobilitylabs/user/login/";
const RENEW_SKEW_MS = 60_000;
const MAX_TOKEN_LIFETIME_S = 24 * 3600;

interface Session {
  token: string;
  renewAt: number;
  quota: { used: number; limit: number } | null;
}
/** Per base URL + credential set (hashed: the cache key never holds a credential). */
const sessions = new Map<string, Session>();
const pendingLogins = new Map<string, Promise<Session | Failure>>();

type Failure = { ok: false; reason: string; detail: string; sourceUrl: string | null };

/** Test hook: forget every session. */
export function resetEmtSessions(): void {
  sessions.clear();
  pendingLogins.clear();
}

const isFailure = (x: Session | Failure): x is Failure => "ok" in x;

/** The documented login answer → session, or null when the shape is not recognized. */
export function parseLogin(body: unknown, nowMs: number): Session | null {
  if (!isObj(body) || str(body.code) !== "00" || !Array.isArray(body.data) || !isObj(body.data[0])) return null;
  const d = body.data[0];
  const token = str(d.accessToken, 200);
  const exp = num(d.tokenSecExpiration);
  if (token === null || exp === null || exp <= 0) return null;
  const lifeMs = Math.min(exp, MAX_TOKEN_LIFETIME_S) * 1000;
  const c = isObj(d.apiCounter) ? d.apiCounter : null;
  const used = c ? num(c.current) : null;
  const limit = c ? num(c.dailyUse) : null;
  return {
    token,
    renewAt: nowMs + lifeMs - Math.min(RENEW_SKEW_MS, lifeMs / 2),
    quota: used !== null && limit !== null && limit > 0 ? { used, limit } : null,
  };
}

/** The arrivals answer → raw arrivals, or null when the shape is not recognized. */
export function parseArrivals(body: unknown, stopCode: string): { arrivals: RawStopArrival[]; noEstimate: number; otherStop: number } | null {
  if (!isObj(body) || !Array.isArray(body.data)) return null;
  const code = str(body.code);
  if (code !== "00" && code !== "03") return null;
  const arrivals: RawStopArrival[] = [];
  let noEstimate = 0;
  let otherStop = 0;
  for (const d of body.data) {
    if (!isObj(d)) return null;
    if (d.Arrive === undefined) continue;
    if (!Array.isArray(d.Arrive)) return null;
    for (const a of d.Arrive) {
      if (!isObj(a)) return null;
      const line = str(a.line);
      const secs = num(a.estimateArrive);
      if (line === null || secs === null || secs < 0) return null;
      const stop = str(a.stop);
      if (stop !== null && stop !== stopCode) {
        otherStop++;
        continue;
      }
      if (secs >= EMT_NO_ESTIMATE) {
        noEstimate++;
        continue;
      }
      if (secs > 6 * 3600) return null;
      arrivals.push({ routeShortName: line, destination: str(a.destination), secondsToArrival: Math.round(secs), absoluteArrival: null });
    }
  }
  return { arrivals, noEstimate, otherStop };
}

function credentialKey(base: string, login: Record<string, string>): string {
  const h = createHash("sha256");
  h.update(base);
  for (const k of Object.keys(login).sort()) h.update(`\0${k}\0${login[k]}`);
  return h.digest("hex");
}

async function login(base: string, creds: Record<string, string>, ctx: AdapterContext): Promise<Session | Failure> {
  const url = `${base}${LOGIN_PATH}`;
  try {
    const body = await fetchJson(ctx.fetch, url, { timeoutMs: ctx.timeoutMs, headers: { ...creds, accept: "application/json" }, credentialed: true, maxBytes: 64 * 1024 });
    const s = parseLogin(body, ctx.now());
    if (s) return s;
    return { ok: false, reason: "invalid-credentials", detail: "EMT did not accept this server's MobilityLabs login, so EMT live arrivals are unavailable and EMT times are scheduled.", sourceUrl: url };
  } catch (e) {
    const status = e instanceof RtFetchError ? e.status : null;
    if (status === 401 || status === 403) {
      return { ok: false, reason: "invalid-credentials", detail: `EMT rejected this server's MobilityLabs login (HTTP ${status}), so EMT times are scheduled.`, sourceUrl: url };
    }
    return { ok: false, reason: "fetch-failed", detail: `EMT login failed: ${(e as Error).message}.`, sourceUrl: url };
  }
}

async function session(base: string, creds: Record<string, string>, ctx: AdapterContext): Promise<Session | Failure> {
  const key = credentialKey(base, creds);
  const s = sessions.get(key);
  if (s && ctx.now() < s.renewAt) return s;
  let p = pendingLogins.get(key);
  if (!p) {
    p = login(base, creds, ctx).then((r) => {
      if (!isFailure(r)) sessions.set(key, r);
      return r;
    });
    p.finally(() => pendingLogins.delete(key)).catch(() => undefined);
    pendingLogins.set(key, p);
  }
  return p;
}

async function fetchEmt(feed: RealtimeFeedConfig, ctx: AdapterContext, stopCode: string | undefined): Promise<AdapterOutcome> {
  const auth = resolveAuth(feed.auth, ctx.env);
  if (!auth.login) {
    // Rider-facing; coverage_report lists the variables (feeds[].credentialEnvVars).
    return { ok: false, reason: "missing-credentials", detail: "EMT bus arrivals: live data is not enabled on this server (no EMT MobilityLabs credentials), so EMT times are scheduled.", sourceUrl: null };
  }
  if (feed.transport.kind !== "rest") return { ok: false, reason: "adapter-misconfigured", detail: `${feed.adapter} needs a rest transport.`, sourceUrl: null };
  if (!stopCode || !/^\d{1,6}$/.test(stopCode)) {
    return { ok: false, reason: "invalid-stop-code", detail: "EMT stop codes are 1–6 digits (static stop_code).", sourceUrl: null };
  }
  const base = feed.transport.baseUrl.replace(/\/+$/, "");
  const s = await session(base, auth.login, ctx);
  if (isFailure(s)) return s;
  if (s.quota && s.quota.used + 1 > s.quota.limit * (1 - EMT_QUOTA_MARGIN)) {
    return {
      ok: false,
      reason: "daily-quota",
      detail: `EMT live arrivals are paused for today: this server's MobilityLabs daily quota is nearly used (${s.quota.used} of ${s.quota.limit}), so EMT times are scheduled.`,
      sourceUrl: null,
    };
  }
  const url = `${base}/v2/transport/busemtmad/stops/${stopCode}/arrives/`;
  const fetchedAtMs = ctx.now();
  const body = JSON.stringify({
    cultureInfo: "ES",
    Text_StopRequired_YN: "N",
    Text_EstimationsRequired_YN: "Y",
    Text_IncidencesRequired_YN: "N",
    DateTime_Referenced_Incidencies_YYYYMMDD: toLocal(Math.floor(fetchedAtMs / 1000), "Europe/Madrid").date,
  });
  let json: unknown;
  try {
    if (s.quota) s.quota.used++;
    json = await fetchJson(ctx.fetch, url, {
      method: "POST",
      body,
      timeoutMs: ctx.timeoutMs,
      maxBytes: ctx.maxBytes,
      headers: { accessToken: s.token, "content-type": "application/json", accept: "application/json" },
      credentialed: true,
    });
  } catch (e) {
    const status = e instanceof RtFetchError ? e.status : null;
    if (status === 401 || status === 403) {
      sessions.delete(credentialKey(base, auth.login));
      return { ok: false, reason: "invalid-credentials", detail: `EMT rejected this server's session (HTTP ${status}), so EMT times are scheduled.`, sourceUrl: url };
    }
    if (status === 404 || status === 422 || (e instanceof RtFetchError && e.kind === "invalid-json")) {
      return { ok: false, reason: "unrecognized-response", detail: "EMT returned no usable arrivals payload; no arrival times are reported rather than guessed.", sourceUrl: url };
    }
    return { ok: false, reason: "fetch-failed", detail: `Fetch failed: ${(e as Error).message}.`, sourceUrl: url };
  }
  const parsed = parseArrivals(json, stopCode);
  if (parsed === null) {
    return { ok: false, reason: "unrecognized-response", detail: "EMT answered in a shape this adapter does not recognize; no arrival times are reported rather than guessed.", sourceUrl: url };
  }
  const left = [
    parsed.noEstimate ? `${parsed.noEstimate} bus(es) without an estimate (${EMT_NO_ESTIMATE}) left out` : "",
    parsed.otherStop ? `${parsed.otherStop} entr(ies) for another stop left out` : "",
  ].filter(Boolean);
  return {
    ok: true,
    kind: "stop-arrivals",
    arrivals: parsed.arrivals,
    // EMT's `datetime` is the time it answered, not when the estimates were made: never used as the data's age.
    feedTimestamp: null,
    fetchedAtMs,
    sourceUrl: url,
    shape: "emt-arrives-v2",
    sourceQualifier: [EMT_UNVERIFIED_QUALIFIER, ...left].join("; "),
    verifiedLive: false,
  };
}

export const emtArrivalsAdapter: RealtimeAdapter = {
  name: "emt-arrivals",
  unverified: true,
  fetch: (feed, ctx, req) => fetchEmt(feed, ctx, req.stopCode),
};
