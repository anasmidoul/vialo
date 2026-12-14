/**
 * TMB metro and bus service alerts (keyed REST, api.tmb.cat/v1/alerts, channel WEB), network-wide,
 * fetched on demand (cached by the service; no polling). VERIFIED AGAINST REAL TMB RESPONSES
 * (2026-12-12T13:23:34Z, operator's key: 14 metro alerts, 28 bus alerts) and the official
 * "Alteracions" spec (developer.tmb.cat/assets/api-docs/v1/alteracions/swagger.json).
 *
 * Metro and bus are two independent feeds (tmb-alerts-metro, tmb-alerts-bus): each has its own
 * fetch, failure, resolution gate and coverage label, so a matching problem in one never decides
 * whether the other is live. A failed feed answers no-data for its own network only.
 *
 * Classification maps ONLY what was observed; everything else is OTHER_EFFECT ("unclassified —
 * may be disruptive, read the text"). The source's own codes are kept as published (sourceCodes).
 *  Metro (effect_type INFRASTRUCTURE, status WARNING):
 *    PP7 access closed, PP8 lift out of service, PP9 escalator out of service → ACCESSIBILITY_ISSUE
 *      (station infrastructure, not a train-service disruption);
 *    PP2 interchange passage between lines closed ("Enllaç tancat") → OTHER_EFFECT: it can break a
 *      transfer at that station, so it is not filed as a mere accessibility notice.
 *  Bus (typeId): 1 stop moved, 3/4 stop cancelled with an alternative stop → STOP_MOVED;
 *    2 stop cancelled without alternative → NO_SERVICE (at the listed stops); 6/7/8 route modified
 *    with cancelled stops → DETOUR; 30 "Dispositius de mobilitat" → OTHER_EFFECT: the category does not say
 *    what changes (it can cover cancelled stops or suspended service), so it is not informational.
 *
 * Entities. Metro: line (line_name → route short name) at station (station_code → stop_code;
 * station_name confirms a code that does not join). Bus: each affected stop of each line
 * (ways[].stops = "Parades afectades pel trajecte" per the spec; stopsAffected is deprecated and
 * unused); a line with no listed stop is named at line level.
 */
import type { RealtimeFeedConfig } from "../../config/types.js";
import { isObj, iso, num, str, tmbGet, tmbPreflight, type Obj } from "./tmb-common.js";
import type { AdapterContext, AdapterOutcome, RawAlertSelector, RawStructuredAlert, RealtimeAdapter } from "./types.js";

const MAX_TEXT = 4000;

const METRO_EFFECTS: Record<string, string> = { PP7: "ACCESSIBILITY_ISSUE", PP8: "ACCESSIBILITY_ISSUE", PP9: "ACCESSIBILITY_ISSUE", PP2: "OTHER_EFFECT" };
const METRO_CAUSES: Record<string, string> = { CONSTRUCTION: "CONSTRUCTION", OTHER_CAUSE: "OTHER_CAUSE" };
const BUS_EFFECTS: Record<number, string> = { 1: "STOP_MOVED", 3: "STOP_MOVED", 4: "STOP_MOVED", 2: "NO_SERVICE", 6: "DETOUR", 7: "DETOUR", 8: "DETOUR", 30: "OTHER_EFFECT" };
/** Own keys only: an upstream code such as "constructor" must not hit Object.prototype. */
const own = <V>(m: Record<string | number, V>, k: string | number): V | undefined => (Object.hasOwn(m, k) ? m[k] : undefined);

const sec = (v: unknown): number | null => {
  const ms = num(v);
  return ms !== null && ms >= 1e12 && ms <= 1e13 ? Math.floor(ms / 1000) : null;
};
/** Published text, line breaks only: "<br>" becomes a newline; nothing else is changed. */
const text = (v: unknown): string | null => {
  const s = str(v, MAX_TEXT);
  return s === null ? null : s.replace(/<br\s*\/?>/gi, "\n").trim();
};
const texts = (o: Obj, keys: Record<string, string>): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const [lang, key] of Object.entries(keys)) {
    const t = text(o[key]);
    if (t) out[lang] = t;
  }
  return out;
};
const codes = (pairs: Record<string, unknown>): Record<string, string> =>
  Object.fromEntries(Object.entries(pairs).flatMap(([k, v]) => (str(v) !== null ? [[k, str(v)!]] : [])));

/** Metro alerts response → structured alerts; null if not this shape. */
export function parseMetroAlerts(body: unknown): RawStructuredAlert[] | null {
  if (!isObj(body) || !isObj(body.data) || !Array.isArray(body.data.alerts)) return null;
  const out: RawStructuredAlert[] = [];
  for (const a of body.data.alerts) {
    if (!isObj(a) || !Array.isArray(a.entities)) return null;
    const id = str(a.id);
    if (id === null) return null;
    const cat = isObj(a.categories) ? a.categories : {};
    const eff = isObj(a.effect) ? a.effect : {};
    const effectType = str(cat.effect_type) ?? str(eff.type);
    const effectCode = str(cat.effect_code) ?? str(eff.code);
    const causeCode = str(cat.cause_code) ?? (isObj(a.cause) ? str(a.cause.code) : null);
    const effect = effectType === "INFRASTRUCTURE" && effectCode !== null ? (own(METRO_EFFECTS, effectCode) ?? "OTHER_EFFECT") : "OTHER_EFFECT";
    const pub = Array.isArray(a.publications) && isObj(a.publications[0]) ? a.publications[0] : {};
    const periods = (Array.isArray(a.disruption_dates) ? a.disruption_dates : [])
      .filter(isObj)
      .map((d) => ({ start: sec(d.begin_date), end: sec(d.end_date) }))
      .filter((p) => p.start !== null || p.end !== null);
    const selectors: RawAlertSelector[] = a.entities.filter(isObj).map((e) => ({
      scope: "metro",
      routeShortName: str(e.line_name),
      stopCode: str(e.station_code),
      stopName: str(e.station_name),
    }));
    out.push({
      entityId: `metro-${id}`,
      cause: causeCode !== null ? (own(METRO_CAUSES, causeCode) ?? "UNKNOWN_CAUSE") : "UNKNOWN_CAUSE",
      effect,
      sourceCodes: codes({ network: "metro", effect_type: effectType, effect_code: effectCode, effect_status: str(cat.effect_status) ?? str(eff.status), cause_code: causeCode }),
      header: texts(pub, { ca: "headerCa", es: "headerEs", en: "headerEn" }),
      description: texts(pub, { ca: "textCa", es: "textEs", en: "textEn" }),
      url: {},
      activePeriods: periods,
      selectors,
    });
  }
  return out;
}

/** Bus alerts response → structured alerts; null if not this shape. */
export function parseBusAlerts(body: unknown): { alerts: RawStructuredAlert[]; version: number | null } | null {
  if (!isObj(body) || !isObj(body.data) || !Array.isArray(body.data.alerts)) return null;
  const out: RawStructuredAlert[] = [];
  for (const a of body.data.alerts) {
    if (!isObj(a) || !Array.isArray(a.linesAffected)) return null;
    const id = str(a.id);
    if (id === null) return null;
    const ch = isObj(a.channelInfoTO) ? a.channelInfoTO : {};
    if (ch.publish === false) continue; // not marked for publication by TMB
    const typeId = num(a.typeId);
    const causeName = str(a.causeName);
    const fold = causeName?.toLowerCase();
    const cause = fold === undefined ? "UNKNOWN_CAUSE" : fold === "obres" ? "CONSTRUCTION" : fold === "acte esportiu" || fold === "acte popular" ? "OTHER_CAUSE" : "UNKNOWN_CAUSE";
    const selectors: RawAlertSelector[] = [];
    // TMB repeats the same line (and stops) in several linesAffected entries: one selector each.
    const keys = new Set<string>();
    const add = (sel: RawAlertSelector) => {
      const k = `${sel.routeShortName}|${sel.stopCode}`;
      if (!keys.has(k)) {
        keys.add(k);
        selectors.push(sel);
      }
    };
    for (const l of a.linesAffected) {
      if (!isObj(l)) return null;
      const line = str(l.commercialLineId) ?? str(l.lineId);
      const seen = new Set<string>();
      for (const w of Array.isArray(l.ways) ? l.ways : []) {
        for (const s of isObj(w) && Array.isArray(w.stops) ? w.stops : []) {
          if (!isObj(s)) continue;
          const code = str(s.stopId);
          if (code === null || seen.has(code)) continue;
          seen.add(code);
          add({ scope: "bus", routeShortName: line, stopCode: code, stopName: str(s.stopName) });
        }
      }
      if (seen.size === 0 || ch.allStops === true) add({ scope: "bus", routeShortName: line, stopCode: null, stopName: null });
    }
    out.push({
      entityId: `bus-${id}`,
      cause,
      effect: typeId !== null ? (own(BUS_EFFECTS, typeId) ?? "OTHER_EFFECT") : "OTHER_EFFECT",
      sourceCodes: codes({ network: "bus", code: a.code, typeId, typeName: a.typeName, causeId: a.causeId, causeName, term: a.term, messageType: isObj(a.categories) ? a.categories.messageType : null }),
      header: {},
      description: texts(ch, { ca: "textCa", es: "textEs", en: "textEn", de: "textDe", fr: "textFr", it: "textIt" }),
      url: {},
      activePeriods: [{ start: sec(a.begin), end: sec(a.end) }].filter((p) => p.start !== null || p.end !== null),
      selectors,
    });
  }
  return { alerts: out, version: sec(body.data.version) };
}

type Parsed = { alerts: RawStructuredAlert[]; extra: string };

/** One TMB alerts endpoint → structured alerts. Metro and bus are separate feeds with their own gates. */
async function fetchOne(
  feed: RealtimeFeedConfig,
  ctx: AdapterContext,
  network: "metro" | "bus",
  qualifier: string,
  parse: (body: unknown) => Parsed | null,
): Promise<AdapterOutcome> {
  const pre = tmbPreflight(feed, ctx, `${network} service alerts`);
  if (!pre.ok) return { ...pre, sourceUrl: null };
  const r = await tmbGet(ctx, pre.auth, `${pre.base}/alerts/${network}/channels/WEB`);
  if (!r.ok) return { ok: false, reason: r.reason, detail: `TMB ${network} alerts: ${r.detail}`, sourceUrl: r.sourceUrl };
  const parsed = parse(r.body);
  if (parsed === null) {
    return {
      ok: false,
      reason: "unrecognized-response",
      detail: `TMB ${network} alerts answered in a shape this adapter does not recognize; no alerts are reported rather than guessed.`,
      sourceUrl: r.sourceUrl,
    };
  }
  return {
    ok: true,
    kind: "structured-alerts",
    alerts: parsed.alerts,
    feedTimestamp: null,
    fetchedAtMs: r.fetchedAtMs,
    sourceUrl: r.sourceUrl,
    shape: `tmb-alerts-${network}`,
    sourceQualifier: `${qualifier}; no TMB data timestamp (current state at fetch)${parsed.extra}`,
  };
}

export const TMB_METRO_ALERTS_VERIFIED_QUALIFIER = "verified against real TMB responses (2026-12-12; one 14-alert metro dataset, captured several times byte-identical)";
export const TMB_BUS_ALERTS_VERIFIED_QUALIFIER = "verified against real TMB responses (2026-12-12; one 28-alert bus dataset, captured several times byte-identical)";

export const tmbMetroAlertsAdapter: RealtimeAdapter = {
  name: "tmb-alerts-metro",
  unverified: false,
  fetch: (feed, ctx) =>
    fetchOne(feed, ctx, "metro", TMB_METRO_ALERTS_VERIFIED_QUALIFIER, (b) => {
      const alerts = parseMetroAlerts(b);
      return alerts === null ? null : { alerts, extra: "" };
    }),
};

export const tmbBusAlertsAdapter: RealtimeAdapter = {
  name: "tmb-alerts-bus",
  unverified: false,
  fetch: (feed, ctx) =>
    fetchOne(feed, ctx, "bus", TMB_BUS_ALERTS_VERIFIED_QUALIFIER, (b) => {
      const r = parseBusAlerts(b);
      return r === null ? null : { alerts: r.alerts, extra: r.version !== null ? `; bus alerts version ${iso(r.version)}` : "" };
    }),
};
