/**
 * Shared plumbing for the keyed TMB APIs (api.tmb.cat: iTransit bus, i-Metro, alerts). Keys come
 * only from the server environment (RealtimeFeedConfig.auth); every URL handed back is redacted.
 * Responses are untrusted: parsed defensively, size-capped by fetchJson, never executed.
 */
import type { RealtimeFeedConfig } from "../../config/types.js";
import { carriesCredentials, fetchJson, redactUrl, resolveAuth, RtFetchError, withQuery, type ResolvedAuth } from "../http.js";
import type { AdapterContext } from "./types.js";

export const TMB_REGISTRATION_URL = "https://developer.tmb.cat";

export type Obj = Record<string, unknown>;
export const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
export const str = (v: unknown, max = 200): string | null =>
  typeof v === "string" && v.trim().length > 0 ? v.trim().slice(0, max) : typeof v === "number" && Number.isFinite(v) ? String(v) : null;
export const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** Plausible epoch milliseconds (2001..2286). */
export const isEpochMs = (v: number | null): v is number => v !== null && v >= 1e12 && v <= 1e13;
export const iso = (s: number) => new Date(s * 1000).toISOString();
/** Same code? TMB codes may arrive as numbers or zero-padded strings. */
export const sameCode = (a: string | null, b: string) => a !== null && /^\d+$/.test(a) && /^\d+$/.test(b) && Number(a) === Number(b);

export type TmbCall =
  | { ok: true; body: unknown; sourceUrl: string; fetchedAtMs: number }
  | { ok: false; reason: string; detail: string; sourceUrl: string | null; retryable: boolean };

/** Credentials + transport checks shared by every TMB adapter. */
export function tmbPreflight(feed: RealtimeFeedConfig, ctx: AdapterContext, what: string): { ok: true; auth: ResolvedAuth; base: string } | { ok: false; reason: string; detail: string } {
  const auth = resolveAuth(feed.auth, ctx.env);
  if (auth.missing.length > 0) {
    return {
      ok: false,
      reason: "missing-credentials",
      // Rider-facing: no setup instructions here; coverage_report lists the missing variables (feeds[].credentialEnvVars).
      detail: `TMB ${what}: live data is not enabled on this server (no TMB developer key configured), so TMB times are scheduled.`,
    };
  }
  if (feed.transport.kind !== "rest") return { ok: false, reason: "adapter-misconfigured", detail: `${feed.adapter} needs a rest transport.` };
  return { ok: true, auth, base: feed.transport.baseUrl.replace(/\/+$/, "") };
}

/** One keyed GET. 401/403 → invalid-credentials (TMB answers text/plain; the body is never read). */
export async function tmbGet(ctx: AdapterContext, auth: ResolvedAuth, url: string): Promise<TmbCall> {
  const full = withQuery(url, auth.query);
  const sourceUrl = redactUrl(full);
  const fetchedAtMs = ctx.now();
  try {
    const body = await fetchJson(ctx.fetch, full, { timeoutMs: ctx.timeoutMs, headers: auth.headers, credentialed: carriesCredentials(auth) });
    return { ok: true, body, sourceUrl, fetchedAtMs };
  } catch (e) {
    const status = e instanceof RtFetchError ? e.status : null;
    if (status === 401 || status === 403) {
      return {
        ok: false,
        reason: "invalid-credentials",
        detail: `TMB rejected this server's developer key (HTTP ${status}), so TMB live data is unavailable and TMB times are scheduled.`,
        sourceUrl,
        retryable: false,
      };
    }
    if (status === 404 || (e instanceof RtFetchError && e.kind === "invalid-json")) {
      return { ok: false, reason: "unrecognized-response", detail: "The endpoint returned no usable payload.", sourceUrl, retryable: true };
    }
    return { ok: false, reason: "fetch-failed", detail: `Fetch failed: ${(e as Error).message}.`, sourceUrl, retryable: false };
  }
}
