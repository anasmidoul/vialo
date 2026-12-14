/**
 * TMB bus arrivals (keyed REST, api.tmb.cat). VERIFIED AGAINST A REAL TMB RESPONSE (2026-12-12,
 * stop 108, operator's key; that capture is maintainer-only; public tests use invented payloads
 * in the same format) and
 * against the official iTransit spec.
 *
 *  Primary  GET {base}/itransit/bus/parades/{codi_parada}?app_id&app_key
 *           → {timestamp: <epoch ms, query time>, parades: [{codi_parada, nom_parada, linies_trajectes: [{
 *                id_operador, transit_namespace ("bus" = TMB, "amb" = other AMB operators), codi_linia
 *                (string in the spec, a number in real responses), nom_linia, id_sentit, codi_trajecte,
 *                desti_trajecte, propers_busos: [{temps_arribada: <absolute epoch ms>, id_bus?, info_bus?}]}]}]}
 *           `info_bus` ({accessibilitat:{estat_rampa}}) is NOT in the spec: seen only on TMB buses, one
 *           value observed ("SENSE_INCIDENCIA"). It is tolerated and ignored — never interpreted or shown.
 *  Fallback GET {base}/ibus/stops/{code} (legacy, deprecated; used only when the primary answers 404
 *           or something unrecognizable) → {status:"success", data:{ibus:[{routeId, line, "text-ca",
 *           "t-in-s", "t-in-min"}]}} — no destination, no timestamp. NOT verified against live data.
 *
 * Entries of another transit namespace (e.g. AMB buses listed at a shared stop) are passed on as
 * foreign and dropped by the normalizer: never labelled TMB. Anything unrecognized → no-data
 * "unrecognized-response". Values are never guessed. Auth failures are HTTP 401 text/plain.
 */
import type { RealtimeFeedConfig } from "../../config/types.js";
import { isEpochMs, isObj, iso, num, sameCode, str, tmbGet, tmbPreflight } from "./tmb-common.js";
import type { AdapterContext, AdapterOutcome, RawStopArrival, RealtimeAdapter } from "./types.js";

export { TMB_REGISTRATION_URL } from "./tmb-common.js";
export const TMB_BUS_VERIFIED_QUALIFIER = "verified against a real TMB response (2026-12-12, stop 108)";
export const TMB_LEGACY_QUALIFIER = "legacy iBus endpoint (deprecated); format not verified against live data";
/** transit_namespace of TMB's own buses in iTransit. */
const TMB_NAMESPACE = "bus";

export interface ParsedTmb {
  arrivals: RawStopArrival[];
  /** Source timestamp, epoch s; null when the shape has none. */
  timestamp: number | null;
}

/** Legacy iBus shape. Returns null if the payload is not recognizably this shape. */
export function parseIbusShape(body: unknown): ParsedTmb | null {
  if (!isObj(body) || !isObj(body.data) || !Array.isArray(body.data.ibus)) return null;
  if (body.status !== undefined && body.status !== "success") return null;
  const arrivals: RawStopArrival[] = [];
  for (const it of body.data.ibus) {
    if (!isObj(it)) return null;
    const secs = num(it["t-in-s"]);
    const line = str(it.line);
    if (line === null || secs === null || secs < 0 || secs > 6 * 3600) return null;
    // No destination in the legacy shape; a third-party "destination" is accepted if present.
    arrivals.push({ routeShortName: line, destination: str(it.destination), secondsToArrival: Math.round(secs), absoluteArrival: null });
  }
  return { arrivals, timestamp: null };
}

/**
 * Official iTransit shape. Only the parada whose codi_parada equals `stopCode` is read (when the
 * code is given). Returns null if the payload is not recognizably this shape.
 */
export function parseItransitShape(body: unknown, stopCode?: string): ParsedTmb | null {
  if (!isObj(body) || !Array.isArray(body.parades)) return null;
  const tsMs = num(body.timestamp);
  if (body.timestamp !== undefined && !isEpochMs(tsMs)) return null;
  const arrivals: RawStopArrival[] = [];
  for (const p of body.parades) {
    if (!isObj(p) || !Array.isArray(p.linies_trajectes)) return null;
    const code = str(p.codi_parada);
    if (stopCode !== undefined && code !== null && !sameCode(code, stopCode)) continue;
    for (const lt of p.linies_trajectes) {
      if (!isObj(lt) || !Array.isArray(lt.propers_busos)) return null;
      const line = str(lt.nom_linia) ?? str(lt.codi_linia);
      if (line === null) return null;
      const ns = str(lt.transit_namespace);
      // Missing namespace: cannot confirm the bus is TMB's, so it is treated as foreign.
      const foreignNamespace = ns === TMB_NAMESPACE ? null : (ns ?? "unspecified");
      for (const b of lt.propers_busos) {
        // Extra keys (e.g. the undocumented info_bus) are ignored.
        if (!isObj(b)) return null;
        const ms = num(b.temps_arribada);
        if (!isEpochMs(ms)) return null;
        arrivals.push({
          routeShortName: line,
          destination: str(lt.desti_trajecte),
          secondsToArrival: null,
          absoluteArrival: Math.round(ms / 1000),
          foreignNamespace,
        });
      }
    }
  }
  return { arrivals, timestamp: tsMs !== null ? Math.floor(tsMs / 1000) : null };
}

async function fetchTmb(feed: RealtimeFeedConfig, ctx: AdapterContext, stopCode: string | undefined): Promise<AdapterOutcome> {
  const pre = tmbPreflight(feed, ctx, "bus arrivals");
  if (!pre.ok) return { ...pre, sourceUrl: null };
  if (!stopCode || !/^\d{1,6}$/.test(stopCode)) {
    return { ok: false, reason: "invalid-stop-code", detail: "TMB stop codes are 1–6 digits (static stop_code).", sourceUrl: null };
  }
  const candidates: Array<{ path: string; shape: string; parse: (b: unknown) => ParsedTmb | null; verified: boolean }> = [
    { path: `/itransit/bus/parades/${stopCode}`, shape: "itransit-parades", parse: (b) => parseItransitShape(b, stopCode), verified: true },
    { path: `/ibus/stops/${stopCode}`, shape: "ibus-stops-legacy", parse: parseIbusShape, verified: false },
  ];
  let lastUrl: string | null = null;
  let lastFailure: { reason: string; detail: string } | null = null;
  for (const c of candidates) {
    const r = await tmbGet(ctx, pre.auth, `${pre.base}${c.path}`);
    lastUrl = r.sourceUrl;
    if (!r.ok) {
      if (!r.retryable) return { ok: false, reason: r.reason, detail: r.detail, sourceUrl: r.sourceUrl };
      lastFailure = { reason: r.reason, detail: `Endpoint ${c.shape}: ${r.detail}` };
      continue;
    }
    const parsed = c.parse(r.body);
    if (parsed !== null) {
      // TMB's `timestamp` is the time it answered the query (it equals the request time in every real
      // capture), not when the predictions were produced: it is reported as such and never used as the
      // data's timestamp or age.
      const stamp = parsed.timestamp !== null ? `TMB response time ${iso(parsed.timestamp)} (query time, not a data timestamp)` : "no TMB timestamp (legacy endpoint)";
      return {
        ok: true,
        kind: "stop-arrivals",
        arrivals: parsed.arrivals,
        feedTimestamp: null,
        fetchedAtMs: r.fetchedAtMs,
        sourceUrl: r.sourceUrl,
        shape: c.shape,
        sourceQualifier: `${c.verified ? TMB_BUS_VERIFIED_QUALIFIER : TMB_LEGACY_QUALIFIER}; ${stamp}`,
        verifiedLive: c.verified,
      };
    }
    lastFailure = {
      reason: "unrecognized-response",
      detail: "TMB answered, but in a shape this adapter does not recognize; no arrival times are reported rather than guessed.",
    };
  }
  return {
    ok: false,
    reason: lastFailure?.reason ?? "unrecognized-response",
    detail: lastFailure?.detail ?? "Unrecognized response.",
    sourceUrl: lastUrl,
  };
}

export const tmbIbusAdapter: RealtimeAdapter = {
  name: "tmb-ibus",
  // The primary (iTransit) shape is verified against a real keyed response; the legacy fallback is
  // labelled per response (verifiedLive=false).
  unverified: false,
  fetch: (feed, ctx, req) => fetchTmb(feed, ctx, req.stopCode),
};
