/** Stop resolution (id → code → name) and lines serving a stop. Never picks silently among candidates. */
import { toLocal } from "../core/time.js";
import type { RegionConfig } from "../config/types.js";
import { compileVocabulary, isGenericToken, nameTokens, normalizeName } from "../store/text.js";
import type { RouteRow, StopRow } from "../store/types.js";
import type { LineAtStop, LinesAtStopResult, ResolveStopResult, StopAccess, StopCandidate, StopsDeps } from "./types.js";
import { accessOnlyOperators } from "./board.js";
import { boardPhrases } from "./phrases.js";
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
    return { stopId: s.stopId, operatorId: op?.id ?? null, operatorName: op?.name ?? agencyLabel(routes), lines: [...new Set(routes.map((r) => r.shortName ?? r.routeId))] };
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
const describe = (c: StopCandidate) =>
  `${c.name} [${ids(c)}${c.stopCode ? `, code ${c.stopCode}` : ""}] — ${c.operatorStops
    .map((o) => `${o.operatorName ?? "unknown operator"}${o.lines.length ? `: ${o.lines.join(", ")}` : ": no lines in the timetable"}`)
    .join("; ")}${c.distanceHint ? ` (${c.distanceHint})` : ""}${c.access ? accessText(c.access) : ""}`;

/** The first five candidates, numbered, each with its ids, operators and lines (also used by the region router). */
export const listCandidates = (cs: StopCandidate[]) => cs.slice(0, 5).map((c, i) => `${i + 1}. ${describe(c)}`).join("; ");

/**
 * Ranked candidates with the best one of every other operator right after the first three, so that none is hidden behind
 * another's repeated stops ("Atocha": six bus stops before the train station). Only stops that `fits`.
 */
export function mixOperators(cs: StopCandidate[], fits: (c: StopCandidate) => boolean): StopCandidate[] {
  const seen = new Set(cs.slice(0, 3).map((c) => c.operatorId));
  const others = cs.slice(3).filter((c) => c.operatorId !== null && !seen.has(c.operatorId) && fits(c) && seen.add(c.operatorId));
  return [...new Set([...cs.slice(0, 3), ...others, ...cs])];
}

function result(
  status: ResolveStopResult["status"],
  candidates: StopCandidate[],
  message: string,
  suggestions: StopCandidate[] = [],
  operatorGiven = false,
): ResolveStopResult {
  const list = listCandidates;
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

/**
 * A query that names one of the region's cities at either end ("Sol, Madrid"): the city and the rest, normalized; the
 * rest is "" when it is only the city. Null when it names none, or a street called like it ("Avenida de Madrid").
 */
export function cityInQuery(region: RegionConfig, query: string): { city: string; rest: string } | null {
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const q = normalizeName(query, vocab);
  for (const name of region.cityNames ?? []) {
    const city = normalizeName(name, vocab);
    if (q === city) return { city, rest: "" };
    const rest = q.endsWith(` ${city}`) ? q.slice(0, -city.length - 1) : q.startsWith(`${city} `) ? q.slice(city.length + 1) : "";
    // "Barrio de Salamanca" is a neighbourhood called like a city, not a place in it.
    if (/(^| )barrio( de)?$/.test(rest)) continue;
    if (rest.split(" ").some((t) => t !== "" && !isGenericToken(t, vocab))) return { city, rest };
  }
  return null;
}

/**
 * A query that says which network the rider means ("metro Sol", "estación de metro de Sol", "Sants Renfe"): the word, the
 * rest of the query (normalized, without its city) and that network's station ids. Null when no such word is at either end.
 */
export function networkInQuery(region: RegionConfig, query: string): { word: string; rest: string; stations: string[] } | null {
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const q = (cityInQuery(region, query)?.rest || normalizeName(query, vocab)).split(" ");
  const says = (t: string) => t !== "" && !isGenericToken(t, vocab);
  const [first, last] = [q.findIndex(says), q.findLastIndex(says)];
  for (const [word, stations] of Object.entries(region.networkWords ?? {})) {
    const w = normalizeName(word, vocab);
    const rest = q[first] === w ? q.slice(first + 1) : q[last] === w ? q.slice(0, last) : [];
    if (rest.some(says)) return { word, rest: rest.join(" "), stations };
  }
  return null;
}

/** The query with the names riders use replaced by the signed ones (RegionConfig.placeAliases), else unchanged. */
function signedName(region: RegionConfig, query: string): string {
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const words = (s: string) => ` ${normalizeName(s, vocab)} `;
  const alias = Object.entries(region.placeAliases ?? {}).find(([called]) => words(query).includes(words(called)));
  return alias ? words(query).replace(words(alias[0]), words(alias[1])).trim() : query;
}

/**
 * Name search. When the query names the city and no stop is called just that ("Madrid-Nuevos Ministerios" is), the city
 * says where the stop is, not what it is called: stops found without it are added, after those named "<city> …" or with
 * the whole query in their name ("Universitat de Barcelona"). A street that is merely called like the city ("Av. Madrid -
 * del Sol", in another town) is dropped.
 */
function searchPlace({ store, region }: StopsDeps, asked: string): { found: StopRow[]; searched: string } {
  const query = signedName(region, asked);
  const found = store.searchStopsByName(query, NAME_SEARCH_LIMIT);
  const named = cityInQuery(region, query);
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const q = nameTokens(query, vocab);
  const same = (s: StopRow) => {
    const n = nameTokens(s.name, vocab);
    return n.every((t) => q.includes(t)) && q.every((t) => n.includes(t) || isGenericToken(t, vocab));
  };
  if (!named?.rest || found.some(same)) return { found, searched: query };
  const without = store.searchStopsByName(named.rest, NAME_SEARCH_LIMIT);
  if (without.length === 0) return { found, searched: query };
  const kept = found.filter((s) => {
    const n = ` ${normalizeName(s.name, vocab)} `;
    return n.startsWith(` ${named.city} `) || n.includes(` ${q.join(" ")} `);
  });
  return { found: [...new Map([...kept, ...without].map((s) => [s.stopId, s])).values()].slice(0, NAME_SEARCH_LIMIT), searched: named.rest };
}

/**
 * searchPlace, also without the word that names a network ("metro Sol"): that network's stations of the name first, then
 * the stops called exactly as asked ("Metro Fondo" is a bus stop), then the rest.
 */
function searchByName(deps: StopsDeps, asked: string): ReturnType<typeof searchPlace> & { network: ReturnType<typeof networkInQuery> } {
  const own = searchPlace(deps, asked);
  const network = networkInQuery(deps.region, asked);
  if (!network) return { ...own, network };
  const without = searchPlace(deps, network.rest);
  const vocab = compileVocabulary(deps.region.stopNameVocabulary);
  const place = nameTokens(without.searched, vocab).filter((t) => !isGenericToken(t, vocab));
  const rank = (s: StopRow) => {
    const name = nameTokens(s.name, vocab);
    if (network.stations.some((p) => s.stopId.startsWith(p)) && place.every((t) => name.includes(t))) return 0;
    return name.join(" ") === normalizeName(asked, vocab) ? 1 : 2;
  };
  const all = [...new Map([...without.found, ...own.found].map((s) => [s.stopId, s])).values()];
  return { found: all.sort((a, b) => rank(a) - rank(b)).slice(0, NAME_SEARCH_LIMIT), searched: without.searched, network };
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

  // 3. Name search.
  const { found, searched, network } = searchByName(deps, query);
  const byName = found.filter(ofOp);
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
  const vocab = compileVocabulary(region.stopNameVocabulary);
  const qTokens = nameTokens(searched, vocab);
  const sig = qTokens.some((t) => !isGenericToken(t, vocab)) ? qTokens.filter((t) => !isGenericToken(t, vocab)) : qTokens;
  const hasWords = (c: StopCandidate) => sig.every((t) => nameTokens(c.name, vocab).includes(t));
  if (!args.near || all.length < 2) {
    // Ten best that are one place (a journey accepts them as such) stay those ten.
    const top = all.slice(0, 10);
    const onePlace = top.every((c) => haversineM(c.lat, c.lon, top[0]!.lat, top[0]!.lon) <= CO_LOCATED_M);
    const cands = mixOperators(onePlace ? top : all, hasWords).slice(0, 10);
    if (cands.length === 1) {
      // "metro X" is never a bus stop that only has the word in its name.
      if (network && !network.stations.some((p) => cands[0]!.stopId.startsWith(p)))
        return result("ambiguous", cands, `No '${network.word}' station matches '${query}', only the stop below; not picking it.`, [], !!op);
      return result("resolved", cands, `Name match for '${query}'.`);
    }
    const shown = cands.length < all.length ? `the ${cands.length} best are listed, best first` : "all are listed, best first";
    return result("ambiguous", cands, `'${query}' matches ${total} stops/stations; ${shown}; not picking one.`, [], !!op);
  }
  // A known point reorders ALL name matches (not just the 10 best by name), so the plausible ones come
  // first; the 3 best by name always stay listed (a distant main station must not drop out). The rider chooses.
  // "Exact": the name has every significant query word and no other (the store's own strongest match).
  const exact = (c: StopCandidate) => hasWords(c) && nameTokens(c.name, vocab).every((t) => isGenericToken(t, vocab) || sig.includes(t));
  const ranked = rankNear(all, args.near, exact);
  const keep = all.slice(0, 3).filter((c) => !ranked.cands.slice(0, 10).includes(c));
  const cands = [...ranked.cands.slice(0, 10 - keep.length), ...keep];
  return result("ambiguous", cands, `'${query}' matches ${total} stops/stations; ${cands.length} are listed. ${ranked.note} Not picking one.`, [], !!op);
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
      if (d.isLastStop || d.noBoarding || (sinceNew.get(d.routeId) ?? 0) >= SATURATED) continue;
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
  const lines: LineAtStop[] = sortLines(serving).map((r) => {
    const op = operatorOf(region, r.routeId, store) ?? operatorOf(region, stop.stopId, store);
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
  // lines[] has one entry per route; a line published as several (one per direction or variant) is one line to a rider.
  const grouped = new Map<string, { line: string; to: Set<string> }>();
  for (const l of lines) {
    const line = `${l.mode} ${l.shortName ?? l.routeId}`;
    const key = `${l.operatorName} ${line}`; // the full name: two companies can share a short one
    const g = grouped.get(key) ?? { line: `${l.operatorName ? `${shortOp(l.operatorName)} ` : ""}${line}`, to: new Set() };
    for (const d of l.directions) for (const to of d.destinations) g.to.add(to);
    grouped.set(key, g);
  }
  const names = [...grouped.values()].map(({ line, to }) => `${line}${to.size ? ` (towards e.g. ${[...to].join(", ")})` : ""}`);
  const expired = expiredNote(region, store, stopOperatorIds(region, store, stop), nowS);
  // As on the board: an operator known here only from its stations has lines, but no timetable to list them from.
  const accessOnly = accessOnlyOperators(region, store, platformIds.map((id) => store.getStop(id)!), new Set(lines.flatMap((l) => l.operatorId ?? [])));
  const noTimetable = accessOnly.length ? boardPhrases(undefined).noTimetable(accessOnly.map((o) => o.name).join(", ")) : null;
  const notes = [expired, noTimetable].filter((n) => n !== null);
  const summary = [
    expired,
    lines.length
      ? `${stop.name} is served by ${names.length} line(s): ${names.join("; ")}. Destinations are examples from the timetable, not a complete list.`
      : `No line in the timetable serves ${stop.name}.`,
    noTimetable,
  ].filter((n) => n !== null).join(" ");
  return { status: "ok", stop: { stopId: stop.stopId, name: stop.name, platformIds }, lines, destinationsAreSample: true, notes, staticProvenance, summary };
}
