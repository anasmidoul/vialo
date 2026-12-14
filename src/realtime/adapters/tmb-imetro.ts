/**
 * TMB metro arrivals — i-Metro (keyed REST, api.tmb.cat). VERIFIED AGAINST A REAL TMB RESPONSE
 * (2026-12-12, station 122, operator's key; that capture is maintainer-only; public tests use
 * invented payloads in the same format)
 * and the official i-Metro spec (developer.tmb.cat/assets/api-docs/v1/imetro/swagger.json).
 *
 *  GET {base}/itransit/metro/estacions?estacions={codi_estacio}&app_id&app_key
 *  → {timestamp: <epoch ms, query time>, linies: [{codi_linia, nom_linia ("L1"), nom_familia, codi_familia,
 *       color_linia, estacions: [{codi_via (track 1|2), id_sentit (1|2), codi_estacio, linies_trajectes: [{
 *         codi_linia, nom_linia, color_linia, codi_trajecte, desti_trajecte,
 *         propers_trens: [{codi_servei, temps_arribada: <absolute epoch ms>}]}]}]}]}
 *
 * codi_estacio is the static stop_code of ONE line's platforms (Espanya L1 = 122, L3 = 321), so
 * only the station entries with the requested code are read. Direction = id_sentit plus the
 * published destination. Anything unrecognized → no-data "unrecognized-response"; nothing guessed.
 */
import type { RealtimeFeedConfig } from "../../config/types.js";
import { isEpochMs, isObj, iso, num, sameCode, str, tmbGet, tmbPreflight } from "./tmb-common.js";
import type { AdapterContext, AdapterOutcome, RawStopArrival, RealtimeAdapter } from "./types.js";

export const TMB_METRO_VERIFIED_QUALIFIER = "verified against a real TMB response (2026-12-12, station 122)";

export interface ParsedImetro {
  arrivals: RawStopArrival[];
  timestamp: number | null;
}

/** Official i-Metro shape; reads only stations whose codi_estacio equals `stationCode`. Null if not this shape. */
export function parseImetroShape(body: unknown, stationCode: string): ParsedImetro | null {
  if (!isObj(body) || !Array.isArray(body.linies)) return null;
  const tsMs = num(body.timestamp);
  if (body.timestamp !== undefined && !isEpochMs(tsMs)) return null;
  const arrivals: RawStopArrival[] = [];
  for (const l of body.linies) {
    if (!isObj(l) || !Array.isArray(l.estacions)) return null;
    const lineName = str(l.nom_linia);
    for (const e of l.estacions) {
      if (!isObj(e) || !Array.isArray(e.linies_trajectes)) return null;
      if (!sameCode(str(e.codi_estacio), stationCode)) continue;
      const sentit = num(e.id_sentit);
      const directionId = sentit !== null && Number.isInteger(sentit) ? sentit : null;
      for (const lt of e.linies_trajectes) {
        if (!isObj(lt) || !Array.isArray(lt.propers_trens)) return null;
        const line = str(lt.nom_linia) ?? lineName;
        if (line === null) return null;
        for (const t of lt.propers_trens) {
          if (!isObj(t)) return null;
          const ms = num(t.temps_arribada);
          if (!isEpochMs(ms)) return null;
          arrivals.push({ routeShortName: line, destination: str(lt.desti_trajecte), secondsToArrival: null, absoluteArrival: Math.round(ms / 1000), directionId });
        }
      }
    }
  }
  return { arrivals, timestamp: tsMs !== null ? Math.floor(tsMs / 1000) : null };
}

async function fetchImetro(feed: RealtimeFeedConfig, ctx: AdapterContext, stationCode: string | undefined): Promise<AdapterOutcome> {
  const pre = tmbPreflight(feed, ctx, "metro arrivals");
  if (!pre.ok) return { ...pre, sourceUrl: null };
  if (!stationCode || !/^\d{1,6}$/.test(stationCode)) {
    return { ok: false, reason: "invalid-stop-code", detail: "TMB metro station codes are 1–6 digits (static stop_code of the platform).", sourceUrl: null };
  }
  const r = await tmbGet(ctx, pre.auth, `${pre.base}/itransit/metro/estacions?estacions=${stationCode}`);
  if (!r.ok) return { ok: false, reason: r.reason, detail: r.detail, sourceUrl: r.sourceUrl };
  const parsed = parseImetroShape(r.body, stationCode);
  if (parsed === null) {
    return {
      ok: false,
      reason: "unrecognized-response",
      detail: "TMB i-Metro answered, but in a shape this adapter does not recognize; no arrival times are reported rather than guessed.",
      sourceUrl: r.sourceUrl,
    };
  }
  return {
    ok: true,
    kind: "stop-arrivals",
    arrivals: parsed.arrivals,
    // TMB's `timestamp` is its query time (see tmb-ibus): reported, never used as the data's timestamp.
    feedTimestamp: null,
    fetchedAtMs: r.fetchedAtMs,
    sourceUrl: r.sourceUrl,
    shape: "imetro-estacions",
    sourceQualifier: `${TMB_METRO_VERIFIED_QUALIFIER}; ${parsed.timestamp !== null ? `TMB response time ${iso(parsed.timestamp)} (query time, not a data timestamp)` : "no TMB timestamp"}`,
    verifiedLive: true,
  };
}

export const tmbImetroAdapter: RealtimeAdapter = {
  name: "tmb-imetro",
  unverified: false,
  fetch: (feed, ctx, req) => fetchImetro(feed, ctx, req.stopCode),
};
