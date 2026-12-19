/** Stop resolution (id → code → name) and lines serving a stop. Never picks silently among candidates. */
import type { RegionConfig } from "../config/types.js";
import { toLocal } from "../core/time.js";
import { compileVocabulary, isGenericToken, nameTokens } from "../store/text.js";
import type { RouteRow, StopRow } from "../store/types.js";
import { aliasFor, describePlaceGroups, placeGroupsFor, respell } from "./places.js";
import type { LineAtStop, LinesAtStopResult, ResolveStopResult, StopAccess, StopCandidate, StopsDeps } from "./types.js";
import { clean, entranceOperator, expiredNote, haversineM, modeOf, operatorOf, samePole, shortOp, sortLines, stopFamily, stopOperatorIds } from "./util.js";

/** Departures in a row that add no new destination before a line counts as fully described. */
const SATURATED = 12;

/** Candidates within this distance of each other are one place (e.g. metro + FGC + Rodalies at Pl. Catalunya). */
export const CO_LOCATED_M = 500;
/** Beyond this the nearest candidate is not "near" the known endpoint: distance order is no evidence. */
const NEAR_HINT_MAX_M = 30_000;

/** A known point (the other end of a journey) used only to ORDER same-named candidates, never to pick one. */
export interface NearPoint {
  lat: number;
  lon: number;
  label: string;
}

/**
 * Candidates nearest to `near` first, with distance hints and a note. Exact name matches (`exact`) come
 * first: a stop merely mentioning the name (a street named after a town) must not outrank the town.
 * Stops co-located with the nearest exact match join it (e.g. "Barcelona - Plaça Catalunya"). Stable.
 */
function rankNear(cands: StopCandidate[], near: NearPoint, exact: (c: StopCandidate) => boolean = () => true): { cands: StopCandidate[]; note: string } {
  const located = (c: { lat: number; lon: number }) => Number.isFinite(c.lat) && Number.isFinite(c.lon);
  const byDist = cands
    .map((c) => ({ c, m: located(c) ? haversineM(near.lat, near.lon, c.lat, c.lon) : Infinity }))
    .sort((a, b) => (a.m === b.m ? 0 : a.m - b.m));
  for (const r of byDist) r.c.distanceHint = Number.isFinite(r.m) ? `${(r.m / 1000).toFixed(1)} km from ${near.label}` : "location not published";
  const nearest = byDist.find((r) => Number.isFinite(r.m) && exact(r.c)) ?? byDist[0];
  if (!nearest || !Number.isFinite(nearest.m)) {
    return { cands: byDist.map((r) => r.c), note: `None of them has published coordinates, so they could not be ordered by distance from ${near.label}.` };
  }
  const withNearest = (r: (typeof byDist)[number]) => Number.isFinite(r.m) && haversineM(nearest.c.lat, nearest.c.lon, r.c.lat, r.c.lon) <= CO_LOCATED_M;
  const front = byDist.filter((r) => exact(r.c) || withNearest(r));
  const ranked = [...front, ...byDist.filter((r) => !front.includes(r))];
  const partialFirst = byDist[0] !== nearest && !front.includes(byDist[0]!);
  const after = partialFirst ? " Stops whose name only mentions it (e.g. a street named after it) are listed after the exact matches." : "";
  const km = (nearest.m / 1000).toFixed(1);
  if (nearest.m > NEAR_HINT_MAX_M) {
    return { cands: ranked.map((r) => r.c), note: `Listed nearest to ${near.label} first, but even the nearest is ${km} km away, so distance does not tell which one is meant.${after}` };
  }
  const names = byDist.filter(withNearest).map((r) => `${r.c.name} [${r.c.stopId}]`).join(", ");
  const group = byDist.filter(withNearest).length;
  return {
    cands: ranked.map((r) => r.c),
    note: `Listed nearest to ${near.label} first; closest: ${names} (${km} km away${group > 1 ? ", co-located" : ""}).${after} The nearest is not necessarily the one meant: confirm with the rider.`,
  };
}

/** Agency name(s) from the timetable for stops of operators not in the region config. */
const agencyLabel = (routes: RouteRow[]): string | null => {
  const names = [...new Set(routes.map((r) => r.agencyName).filter(Boolean))];
  return names.length ? `${names.join(" / ")} (no live data configured)` : null;
};

/** Group stops under their parent station, and one pole's records of several publishers (samePole) into one candidate, preserving first-seen order. */
function toCandidates(deps: StopsDeps, rows: StopRow[], matchedBy: StopCandidate["matchedBy"]): StopCandidate[] {
  const { store, region } = deps;
  const groups = new Map<string, { station: StopRow; matched: StopRow; poles: StopRow[] }>();
  const covered = new Set<string>();
  for (const r of rows) {
    const station = (r.parentStation ? store.getStop(r.parentStation) : undefined) ?? r;
    if (groups.has(station.stopId) || covered.has(station.stopId)) continue;
    const poles = samePole(region, store, station);
    for (const p of poles) covered.add(p.stopId);
    groups.set(station.stopId, { station, matched: r, poles });
  }
  const operatorStop = (s: StopRow) => {
    const routes = sortLines(store.routesServingStops([s.stopId, ...store.childStops(s.stopId).map((c) => c.stopId)]));
    // Route agency first (operators may share an id prefix, e.g. ""), then the stop's own prefix.
    // Last resort, only for stations listed by an access-data feed (stopAccess "expose"): the operator of their entrances.
    const viaEntrances = () => entranceOperator(region, store, s.stopId);
    const op = (routes[0] ? operatorOf(region, routes[0].routeId, store) : null) ?? operatorOf(region, s.stopId, store) ?? (routes.length === 0 ? viaEntrances() : null);
    const operatorName = op?.name ?? agencyLabel(routes);
    const lines = [...new Set(routes.map((r) => r.shortName ?? r.routeId))];
    // One station id can carry several operators' lines (national Renfe files: AV/LD/MD and Cercanías under ROD_).
    const groups = new Map<string, { operatorName: string | null; lines: Set<string> }>();
    for (const r of routes) {
      const o = operatorOf(region, r.routeId, store);
      const key = o?.id ?? "";
      if (!groups.has(key)) groups.set(key, { operatorName: o?.name ?? operatorName, lines: new Set() });
      groups.get(key)!.lines.add(r.shortName ?? r.routeId);
    }
    const lineGroups = groups.size > 1 ? [...groups.values()].map((g) => ({ operatorName: g.operatorName, lines: [...g.lines] })) : undefined;
    return { stopId: s.stopId, operatorId: op?.id ?? null, operatorName, lines, ...(lineGroups ? { lineGroups } : {}) };
  };
  const out = [...groups.values()].map(({ station, matched, poles }): StopCandidate => {
    const platformIds = stopFamily(region, store, station);
    const operatorStops = [station, ...poles].map(operatorStop);
    const own = operatorStops[0]!;
    return {
      stopId: station.stopId,
      name: station.name,
      stopCode: matched.stopCode ?? station.stopCode,
      operatorId: own.operatorId,
      operatorName: own.operatorName,
      lines: [...new Set(operatorStops.flatMap((o) => o.lines))],
      lat: station.lat,
      lon: station.lon,
      platformIds,
      operatorStops,
      matchedBy,
      distanceHint: null,
      ...accessOf(deps, station),
    };
  });
  if (out.length > 1) {
    const first = out[0]!;
    for (const c of out.slice(1)) {
      const km = haversineM(first.lat, first.lon, c.lat, c.lon) / 1000;
      c.distanceHint = `${km.toFixed(1)} km from ${first.name} (${first.operatorName ?? first.stopId})`;
    }
  }
  return out;
}

export const STOP_ACCESS_NOTE = "Static data from the timetable publisher: it does not say whether lifts or escalators are working now.";

/** Entrances and wheelchair_boarding of a station, from feeds whose config exposes them; {} otherwise (no field). */
function accessOf(deps: StopsDeps, station: StopRow): { access?: StopAccess } {
  const { store, region } = deps;
  const exposing = new Set((region.staticFeeds ?? []).filter((f) => f.stopAccess === "expose").map((f) => f.id));
  if (exposing.size === 0 || !store.wheelchairBoarding) return {};
  const entrances = store.childStops(station.stopId).filter((c) => c.locationType === 2 && exposing.has(c.feedId));
  const stationExposed = exposing.has(station.feedId);
  if (!stationExposed && entrances.length === 0) return {};
  const wb = store.wheelchairBoarding([station.stopId, ...entrances.map((e) => e.stopId)]);
  return {
    access: {
      stationWheelchairBoarding: stationExposed ? (wb.get(station.stopId) ?? null) : null,
      entrances: entrances.map((e) => ({ stopId: e.stopId, name: e.name, lat: e.lat, lon: e.lon, wheelchairBoarding: wb.get(e.stopId) ?? null })),
      feedIds: [...new Set([...(stationExposed ? [station.feedId] : []), ...entrances.map((e) => e.feedId)])].sort(),
      note: STOP_ACCESS_NOTE,
    },
  };
}

const accessText = (a: StopAccess) => {
  const stepFree = a.entrances.filter((e) => e.wheelchairBoarding === 1).length;
  const unknown = a.entrances.filter((e) => e.wheelchairBoarding !== 1 && e.wheelchairBoarding !== 2).length;
  const station = a.stationWheelchairBoarding === 1 ? "station listed as accessible; " : a.stationWheelchairBoarding === 2 ? "station listed as not accessible; " : "";
  const ent = a.entrances.length ? `${a.entrances.length} entrance(s), ${stepFree} listed as step-free${unknown ? `, ${unknown} without information` : ""}` : "no entrances listed";
  return ` (access: ${station}${ent}. ${a.note})`;
};

const ids = (c: StopCandidate) => c.operatorStops.map((o) => o.stopId).join(" + ");
const opLines = (name: string | null, lines: string[]) => `${name ?? "unknown operator"}${lines.length ? `: ${lines.join(", ")}` : ": no lines in the timetable"}`;
const describe = (c: StopCandidate) => {
  // A copy without lines and without an operator (e.g. ATM's AVE_ station once its trains are read from Renfe's file) says nothing.
  const shown = c.operatorStops.filter((o, _, all) => o.lines.length || o.operatorName || !all.some((x) => x.lines.length));
  const parts = shown.flatMap((o) => (o.lineGroups ?? [o]).map((g) => opLines(g.operatorName, g.lines)));
  return `${c.name} [${ids(c)}${c.stopCode ? `, code ${c.stopCode}` : ""}] — ${parts.join("; ")}${c.access ? accessText(c.access) : ""}`;
};

function result(
  status: ResolveStopResult["status"],
  candidates: StopCandidate[],
  message: string,
  suggestions: StopCandidate[] = [],
  operatorGiven = false,
): ResolveStopResult {
  const list = (cs: StopCandidate[]) => cs.slice(0, 5).map((c, i) => `${i + 1}. ${describe(c)}`).join("; ");
  const summary =
    status === "resolved"
      ? `Resolved to ${describe(candidates[0]!)}.`
      : status === "ambiguous"
        ? `${message} Candidates: ${list(candidates)}. Ask the rider which one${operatorGiven ? "" : ", or call resolve_stop again with operator_id"}.`
        : `${message}${suggestions.length ? ` Did you mean: ${list(suggestions)}?` : ""}`;
  return { status, candidates, suggestions, message, summary };
}

const NAME_SEARCH_LIMIT = 30;

/**
 * Stops whose code equals `code` up to leading zeros ("370", "0370", "000370"): codes from different
 * registries can differ only by padding and still be different places, so every variant is a candidate
 * and the caller asks when they are not one stop. Non-numeric codes match exactly.
 */
function findByCodeVariants(store: StopsDeps["store"], code: string): StopRow[] {
  const bare = code.replace(/^0+(?=\d)/, "");
  if (!/^\d+$/.test(bare)) return store.findStopsByCode(code);
  const variants = new Set([code, ...Array.from({ length: Math.max(1, 9 - bare.length) }, (_, k) => "0".repeat(k) + bare)]);
  return [...variants].flatMap((v) => store.findStopsByCode(v));
}

export function resolveStop(deps: StopsDeps, args: { query: string; operatorId?: string; near?: NearPoint }): ResolveStopResult {
  const { store, region } = deps;
  const query = args.query.trim();
  const op = args.operatorId ? region.operators.find((o) => o.id === args.operatorId) : undefined;
  if (args.operatorId && !op) {
    return result("not-found", [], `Unknown operator '${args.operatorId}'. Known: ${region.operators.map((o) => o.id).join(", ")}.`);
  }
  if (!query) return result("not-found", [], "Empty stop query.");
  // A stop belongs to an operator if that operator runs a line there (agency-aware), prefix as fallback.
  const ofOp = (r: StopRow) => !op || stopOperatorIds(region, store, r).has(op.id);

  // 1. Exact stop id. A bare operator stop id gets the operator's prefix (e.g. "000276" = AMB_000276):
  //    with operator_id only that operator's, otherwise every configured operator's. Exact matches only.
  // Only an id-like query (no spaces, at least one digit) is tried with operator prefixes: never a name.
  const prefixes = (op ? [op] : region.operators).flatMap((o) => o.staticIdPrefixes).filter((p) => p !== "");
  const idLike = /^[\w.-]*\d[\w.-]*$/.test(query);
  const byId = [...new Map([query, ...(idLike || op ? prefixes.map((p) => p + query) : [])].map((id) => [id, store.getStop(id)] as const)).values()].filter(
    (r): r is StopRow => !!r && ofOp(r),
  );
  if (byId.length > 0) {
    const cands = toCandidates(deps, byId, "stop-id");
    if (cands.length > 1) return result("ambiguous", cands, `'${query}' is the stop id of ${cands.length} different stops; not picking one.`, [], !!op);
    const c = cands[0]!;
    // The same digits may be a stop code elsewhere: say so instead of letting a reader assume this one.
    const code = c.stopCode ?? query.replace(/^0+(?=\d)/, "");
    const elsewhere = toCandidates(deps, findByCodeVariants(store, code).filter((s) => ofOp(s) && !c.platformIds.includes(s.stopId)), "stop-code");
    const also = elsewhere.length
      ? ` Code ${code} is also used by ${elsewhere.length} other stop(s): ${elsewhere.slice(0, 3).map((e) => `${e.name} [${ids(e)}]`).join(", ")} — if the rider is not at ${c.name}, ask.`
      : "";
    const r = result("resolved", cands, `Stop id ${byId[0]!.stopId}.`);
    return { ...r, suggestions: elsewhere.slice(0, 5), summary: r.summary + also };
  }

  // 2. User-facing stop code (codes repeat across operators), with every zero-padding variant:
  //    "0370" finds code 0370 (SSI) and code 370 (AMB/TMB), different places, so it is ambiguous.
  const byCode = findByCodeVariants(store, query).filter(ofOp);
  const codeQuery = [...new Set(byCode.map((s) => s.stopCode))].join("/") || query;
  if (byCode.length > 0) {
    let cands = toCandidates(deps, byCode, "stop-code");
    if (cands.length === 1) return result("resolved", cands, `Stop code ${codeQuery}.`);
    const ops = [...new Set(cands.flatMap((c) => c.operatorStops.map((o) => o.operatorName ?? "unknown operator")))];
    const ranked = args.near ? rankNear(cands, args.near) : null;
    if (ranked) cands = ranked.cands;
    return result("ambiguous", cands, `Stop code ${codeQuery} exists at ${cands.length} different stops (${ops.join(", ")}); ${ranked ? `${ranked.note} ` : ""}not picking one.`, [], !!op);
  }
  const looksLikeCode = /^\d{1,8}$/.test(query);

  // 3. Name search (a region alias rewrites the whole query first; e.g. an old or other-language name).
  const alias = aliasFor(region, query);
  const nameQuery = alias ?? query;
  const found = store.searchStopsByName(nameQuery, NAME_SEARCH_LIMIT);
  const byName = found.filter(ofOp);
  const searchedAs: ResolveStopResult["searchedAs"] = alias ? { query: alias, reason: "alias" } : undefined;
  // Spelling: no stop name has these words; the closest words of the stop names are OFFERED, never used silently.
  if (byName.length === 0 && !looksLikeCode) {
    const respelled = respell(region, store, nameQuery);
    if (respelled) {
      const sugg = toCandidates(deps, store.searchStopsByName(respelled, NAME_SEARCH_LIMIT).filter(ofOp), "name").slice(0, 5);
      if (sugg.length) {
        const r = result("not-found", [], `No stop name matches '${query}'. Closest spelling: '${respelled}'; not assumed: confirm with the rider.`, sugg);
        return { ...r, searchedAs: { query: respelled, reason: "spelling" } };
      }
    }
  }
  const groups = placeGroupsFor(region, store, nameQuery);
  const withPlaces = (r: ResolveStopResult): ResolveStopResult => {
    if (!groups.length && !searchedAs) return r;
    const summary = [r.summary, groups.length ? describePlaceGroups(groups) : "", searchedAs ? `(Searched as '${searchedAs.query}'.)` : ""].filter(Boolean).join(" ");
    return { ...r, summary, ...(groups.length ? { placeGroups: groups } : {}), ...(searchedAs ? { searchedAs } : {}) };
  };

  // Letters + digits (e.g. "n000276") is neither an id nor a code: its digits are offered, never assumed.
  const digits = !looksLikeCode && byName.length === 0 ? /^\p{L}{1,3}[\s.\-_#:]*(\d{1,8})$/u.exec(query)?.[1] : undefined;
  if (digits) {
    const raw = prefixes.map((p) => store.getStop(p + digits)).filter((r): r is StopRow => !!r && ofOp(r));
    const sugg = toCandidates(deps, [...raw, ...findByCodeVariants(store, digits).filter(ofOp)], raw.length ? "stop-id" : "stop-code").slice(0, 5);
    if (sugg.length) {
      return result(
        "not-found",
        [],
        `'${query}' is not a stop id or code. Its digits ${digits} match the stop(s) below; not assumed: confirm with the rider (or read the code on the stop sign) before using one.`,
        sugg,
      );
    }
  }
  if (looksLikeCode || byName.length === 0) {
    const suggestions = looksLikeCode ? toCandidates(deps, byName, "name").slice(0, 5) : [];
    const scope = op ? ` for ${op.name}` : "";
    return result(
      "not-found",
      [],
      `No stop with id or code '${query}'${scope}${looksLikeCode ? "" : " and no stop name matches"}. Check the code on the stop sign (codes are operator-specific) or search by stop name.`,
      suggestions,
    );
  }
  const all = toCandidates(deps, byName, "name");
  // The search returns at most NAME_SEARCH_LIMIT stops, so a full page means "at least".
  const total = `${found.length >= NAME_SEARCH_LIMIT ? "at least " : ""}${all.length}`;
  if (!args.near || all.length < 2) {
    const cands = all.slice(0, 10);
    // A municipality with several stations is never "resolved" to the one whose name matched.
    const cityStations = groups.reduce((n, g) => n + g.stations.length, 0);
    if (cands.length === 1 && cityStations <= 1) return withPlaces(result("resolved", cands, `Name match for '${query}'.`));
    const shown = cands.length < all.length ? `the ${cands.length} best are listed, best first` : "all are listed, best first";
    return withPlaces(result("ambiguous", cands, `'${query}' matches ${total} stops/stations; ${shown}; not picking one.`, [], !!op));
  }
  // A known point reorders ALL name matches (not just the 10 best by name), so the plausible ones come
  // first; the 3 best by name always stay listed (a distant main station must not drop out). The rider chooses.
  // "Exact": the name has every significant query word and no other (the store's own strongest match).
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const qTokens = nameTokens(query, vocab);
  const sig = qTokens.some((t) => !isGenericToken(t, vocab)) ? qTokens.filter((t) => !isGenericToken(t, vocab)) : qTokens;
  const exact = (c: StopCandidate) => {
    const n = nameTokens(c.name, vocab);
    return sig.every((t) => n.includes(t)) && n.every((t) => isGenericToken(t, vocab) || sig.includes(t));
  };
  const ranked = rankNear(all, args.near, exact);
  const keep = all.slice(0, 3).filter((c) => !ranked.cands.slice(0, 10).includes(c));
  const cands = [...ranked.cands.slice(0, 10 - keep.length), ...keep];
  return withPlaces(result("ambiguous", cands, `'${query}' matches ${total} stops/stations; ${cands.length} are listed. ${ranked.note} Not picking one.`, [], !!op));
}

/**
 * One line per (operator, mode, short name) for operators whose routes are only origin–destination variants of a
 * product or line (OperatorConfig.groupLinesByShortName), at the place of its first route; every other line is unchanged.
 * A route no operator owns (`unowned`: ATM's REG_ copies of Renfe's regionals, attributed to the station's operator)
 * joins the one grouped line of the same mode and short name here; with none, or several, it stays as it is.
 */
export function groupLines(region: RegionConfig, lines: LineAtStop[], unowned: ReadonlySet<string> = new Set()): LineAtStop[] {
  const grouping = new Set(region.operators.filter((o) => o.groupLinesByShortName).map((o) => o.id));
  if (grouping.size === 0) return lines;
  const out: LineAtStop[] = [];
  const groups = new Map<string, LineAtStop>();
  const byName = new Map<string, LineAtStop[]>();
  // An unowned copy adds its route id and destinations; the line keeps its operator's name and colour.
  const absorb = (g: LineAtStop, l: LineAtStop, own = true) => {
    g.routeIds!.push(l.routeId);
    if (own && g.longName !== l.longName) g.longName = null;
    if (own && g.color !== l.color) g.color = null;
    for (const d of l.directions) {
      const same = g.directions.find((x) => x.directionId === d.directionId);
      if (!same) g.directions.push({ ...d, destinations: [...d.destinations] });
      else for (const dest of d.destinations) if (!same.destinations.includes(dest)) same.destinations.push(dest);
    }
  };
  for (const l of lines) {
    if (unowned.has(l.routeId) || l.operatorId === null || !grouping.has(l.operatorId) || l.shortName === null) {
      out.push(l);
      continue;
    }
    const key = `${l.operatorId}|${l.routeType}|${l.shortName}`;
    const g = groups.get(key);
    if (g) {
      absorb(g, l);
      continue;
    }
    const first: LineAtStop = { ...l, routeIds: [l.routeId], directions: l.directions.map((d) => ({ ...d, destinations: [...d.destinations] })) };
    groups.set(key, first);
    const name = `${l.routeType}|${l.shortName}`;
    byName.set(name, [...(byName.get(name) ?? []), first]);
    out.push(first);
  }
  if (unowned.size === 0) return out;
  return out.filter((l) => {
    const into = unowned.has(l.routeId) ? byName.get(`${l.routeType}|${l.shortName}`) : undefined;
    if (into?.length !== 1) return true;
    absorb(into[0]!, l, false);
    return false;
  });
}

export function linesAtStop(deps: StopsDeps, args: { stopId: string; now?: number }): LinesAtStopResult {
  const { store, region } = deps;
  const stop = store.getStop(args.stopId);
  const staticProvenance = store.provenance();
  if (!stop) {
    return { status: "not-found", stop: null, lines: [], destinationsAreSample: true, notes: [], staticProvenance, summary: `Unknown stop id '${args.stopId}'. Use resolve_stop first to find a valid stop id.` };
  }
  const platformIds = stopFamily(region, store, stop);
  // Destinations: from the timetable of the local service day (headsign, or the trip's last stop).
  const nowS = args.now ?? Math.floor(Date.now() / 1000);
  const { date } = toLocal(nowS, region.timezone);
  // Scan the service day in 2-hour slices and stop once every line is saturated (no new destination in
  // its last SATURATED departures, or 3 per direction): busy stations need a fraction of the day.
  const serving = store.routesServingStops(platformIds);
  const dests = new Map<string, Map<number | null, Set<string>>>();
  const sinceNew = new Map<string, number>();
  const lastStopName = new Map<string, string | null>();
  const saturated = () => serving.every((r) => (sinceNew.get(r.routeId) ?? 0) >= SATURATED);
  for (let from = 0; from < 30 * 3600 && !saturated(); from += 2 * 3600) {
    for (const d of store.departuresAtStops(platformIds, date, from, from + 2 * 3600 - 1, 1000)) {
      if (d.isLastStop || (sinceNew.get(d.routeId) ?? 0) >= SATURATED) continue;
      const byDir = dests.get(d.routeId) ?? new Map<number | null, Set<string>>();
      dests.set(d.routeId, byDir);
      const dir = store.getTrip(d.tripId)?.directionId ?? null;
      const set = byDir.get(dir) ?? new Set<string>();
      byDir.set(dir, set);
      let dest = d.headsign;
      if (!dest && set.size < 3) {
        if (!lastStopName.has(d.tripId)) {
          const st = store.tripStopTimes(d.tripId);
          lastStopName.set(d.tripId, st.length ? (store.getStop(st[st.length - 1]!.stopId)?.name ?? null) : null);
        }
        dest = lastStopName.get(d.tripId) ?? null;
      }
      if (dest && set.size < 3 && !set.has(dest)) {
        set.add(dest);
        sinceNew.set(d.routeId, 0);
      } else sinceNew.set(d.routeId, (sinceNew.get(d.routeId) ?? 0) + 1);
    }
  }
  const unowned = new Set<string>();
  const perRoute: LineAtStop[] = sortLines(serving).map((r) => {
    const own = operatorOf(region, r.routeId, store);
    if (!own) unowned.add(r.routeId);
    const op = own ?? operatorOf(region, stop.stopId, store);
    return {
      routeId: r.routeId,
      shortName: r.shortName,
      longName: clean(r.longName),
      mode: modeOf(r.routeType),
      routeType: r.routeType,
      operatorId: op?.id ?? null,
      operatorName: op?.name ?? `${r.agencyName || r.agencyId} (no live data configured)`,
      agencyName: r.agencyName,
      color: r.color,
      directions: [...(dests.get(r.routeId) ?? new Map<number | null, Set<string>>())].map(([directionId, s]) => ({
        directionId,
        destinations: [...s],
      })),
    };
  });
  const lines = groupLines(region, perRoute, unowned);
  const names = lines.map((l) => `${l.operatorName ? `${shortOp(l.operatorName)} ` : ""}${l.mode} ${l.shortName ?? l.routeId}${l.directions.length ? ` (towards e.g. ${[...new Set(l.directions.flatMap((d) => d.destinations))].join(", ")})` : ""}`);
  const expired = expiredNote(region, store, stopOperatorIds(region, store, stop), nowS);
  const notes = expired ? [expired] : [];
  const summary = `${expired ? `${expired} ` : ""}${
    lines.length
      ? `${stop.name} is served by ${lines.length} line(s): ${names.join("; ")}. Destinations are examples from the timetable, not a complete list.`
      : `No line in the timetable serves ${stop.name}.`
  }`;
  return { status: "ok", stop: { stopId: stop.stopId, name: stop.name, platformIds }, lines, destinationsAreSample: true, notes, staticProvenance, summary };
}
