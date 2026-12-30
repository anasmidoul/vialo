/**
 * Plan + fare comparison: plans alternatives with the CSA planner, prices each one with the fare
 * engine (on the itinerary's transit legs: stop ids, route ids, effective epochs) and recommends
 * one, explaining why in natural language. Results are plain JSON-serializable data.
 *
 * Ranking: among alternatives arriving within TIME_TOLERANCE_SECONDS of the earliest arrival, the
 * one with the lowest fare under the reference title wins (unknown fares rank last), then fewer
 * transfers, then earlier arrival, then less walking. The reference title is the per-journey title
 * (multi-trip, else single) priced in every transit alternative, so fares compare like for like.
 * An unknown fare is never priced, treated as zero or compared: an alternative with one is
 * recommended only when no priced alternative arrives within the tolerance (or none is priced),
 * and the explanation then says its fare is unknown and names the best priced option, never
 * calling one fare cheaper than an unknown one.
 */
import type { FareEngine, FareQuote, JourneyTitleCost } from "../fares/index.js";
import type { StaticStore } from "../store/types.js";
import { formatCents } from "../fares/index.js";
import { describeExpired, expiredLabel, isoDay, relevantExpired, type ExpiredTimetable } from "../store/horizon.js";
import { reportsTimetableGaps, timetableGapsAt } from "../store/gaps.js";
import { operatorsWithoutTimetable } from "../store/horizon.js";
import { operatorOf } from "../regions/operator-of.js";
import { stopFamily, thinServiceNotes } from "../stops/util.js";
import { serviceDayStartEpoch, walkMinutes } from "../core/time.js";
import { boardPhrases } from "../stops/phrases.js";
import { CsaPlanner, type CsaRegion, type FetchConnections } from "./csa.js";
import type { Itinerary, LegConfidence, PlanNote, PlanRequest, TransitLeg } from "./types.js";

export const TIME_TOLERANCE_SECONDS = 5 * 60;
/** Lines within this distance of a place given by coordinates are "at" that end of the journey. */
const END_RADIUS_M = 500;
/** Fare reason when the region configures no fare data (fares: null). */
export const NO_FARE_DATA_REASON = "region has no fare data";

/** How generated walking times are labelled wherever they are shown. */
export const WALK_ESTIMATE_LABEL = "estimated from straight-line distance, not street-routed";

export interface AlternativeFare {
  status: FareQuote["status"] | "no-fare-needed";
  /** Why the fare is (partly) unknown; null when complete. */
  reason: string | null;
  /** Cost of this journey under the reference title, null if not priced. */
  reference: { title: string; cents: number; display: string; description: string } | null;
  /** Every title's cost for this journey (from the fare engine). */
  titles: JourneyTitleCost[];
  /** Effective fare legs (after joins): stops and zone count. */
  fareLegs: Array<{ legIndexes: number[]; fromStopId: string; toStopId: string; zoneCount: number | null; status: string }>;
  transferVerdicts: string[];
  notes: string[];
}

export interface ComparedAlternative {
  rank: number;
  itinerary: Itinerary;
  durationSeconds: number;
  transfers: number;
  walkSeconds: number;
  legConfidence: LegConfidence[];
  fare: AlternativeFare;
  /** Transit legs of more than one operator: cross-operator stitching is EXPERIMENTAL. */
  experimental: boolean;
  /** Short natural-language line describing this alternative. */
  summary: string;
}

export interface ComparedPlan {
  alternatives: ComparedAlternative[];
  /** Index into `alternatives` of the recommended one; null when there are none. */
  recommended: number | null;
  referenceTitle: string | null;
  explanation: string;
  /** Why the recommended alternative won (time / fare / transfers), one sentence. */
  recommendationReason: string | null;
  /** Eligibility not asked → discounted titles withheld; the question to ask. */
  eligibilityNote: string | null;
  notes: PlanNote[];
  realtimeApplied: boolean;
}

export interface CompareDeps {
  store: StaticStore;
  region: CsaRegion;
  /** null when the region has no fare data: fares are then reported unknown, never guessed. */
  fareEngine: FareEngine | null;
  /** null = not asked (category products withheld). */
  riderCategoryIds: string[] | null;
  /** Optional connection source (e.g. a per-call memo to avoid fetching the same window twice). */
  fetchConnections?: FetchConnections;
  /** Operators whose static timetable does not cover a service date (see store/horizon.ts). */
  expiredTimetables?: (serviceDate: string) => ExpiredTimetable[];
  /** Current time (epoch ms), to label a departure in the past. */
  now?: () => number;
}

/**
 * Notes for a departure in the past and for a date before the loaded timetable starts: a planned journey
 * then shows the timetable, not what ran, and a missing connection is not evidence of no service.
 */
function timingNotes(req: PlanRequest, deps: CompareDeps): PlanNote[] {
  const notes: PlanNote[] = [];
  let starts: string[];
  try {
    starts = (deps.store.feedServiceRanges?.() ?? []).map((r) => r.firstServiceDate).filter((d): d is string => d !== null && req.date < d);
  } catch {
    starts = [];
  }
  if (starts.length) {
    notes.push({
      code: "before-timetable",
      message: `The loaded timetable does not cover ${req.date}: it starts on ${starts.sort().at(-1)}. Missing departures or connections on that date are NOT evidence that there was no service.`,
    });
  }
  if (deps.now) {
    const depart = serviceDayStartEpoch(req.date, deps.region.timezone) + req.departSeconds;
    if (depart < deps.now() / 1000 - PAST_GRACE_SECONDS) {
      notes.push({
        code: "departure-in-past",
        message: `The requested departure (${req.date} ${hhmm(req.departSeconds)}) is in the past: this is the timetable for that time, not what actually ran.`,
      });
    }
  }
  return notes;
}

const WEEKDAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** A departure this recent still counts as now (clock skew, a rider asking at the platform). */
const PAST_GRACE_SECONDS = 120;

const hhmm = (s: number) => {
  const m = Math.floor((((s % 86400) + 86400) % 86400) / 60);
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};
const minutes = (s: number) => `${Math.round(s / 60)} min`;

function fareOf(it: Itinerary, engine: FareEngine | null, riderCategoryIds: string[] | null): { fare: AlternativeFare; quote: FareQuote | null } {
  const rides = it.legs.filter((l): l is TransitLeg => l.mode === "transit");
  if (rides.length === 0) {
    return {
      quote: null,
      fare: { status: "no-fare-needed", reason: null, reference: null, titles: [], fareLegs: [], transferVerdicts: [], notes: [] },
    };
  }
  if (!engine) {
    return {
      quote: null,
      fare: { status: "unknown", reason: NO_FARE_DATA_REASON, reference: null, titles: [], fareLegs: [], transferVerdicts: [], notes: [] },
    };
  }
  const quote = engine.legOptions(
    rides.map((l) => ({ fromStopId: l.fromStopId, toStopId: l.toStopId, routeId: l.routeId, departureEpoch: l.departureEpoch, arrivalEpoch: l.arrivalEpoch })),
    { riderCategoryIds },
  );
  return {
    quote,
    fare: {
      status: quote.status,
      reason: quote.effectiveLegs.find((e) => e.reason)?.reason ?? null,
      reference: null,
      titles: quote.titles,
      fareLegs: quote.effectiveLegs.map((e) => ({
        legIndexes: e.legIndexes,
        fromStopId: e.fromStopId,
        toStopId: e.toStopId,
        zoneCount: e.match?.zoneCount ?? null,
        status: e.status,
      })),
      transferVerdicts: quote.transfers.map((t) => `${t.verdict}: ${t.detail}`),
      notes: quote.notes,
    },
  };
}

/**
 * Pick the reference title among general-public titles: no rider category, or the feed's default
 * category (GTFS-Fares v2 is_default_fare_category=1 — a region may attach it to its standard titles).
 */
function pickReferenceTitle(fares: AlternativeFare[], isGeneral: (riderCategoryId: string | null) => boolean): string | null {
  const priced = fares.filter((f) => f.status !== "no-fare-needed");
  if (priced.length === 0) return null;
  for (const kind of ["multi-trip", "single"] as const) {
    const candidates = new Map<string, number>();
    for (const f of priced) {
      for (const t of f.titles) {
        if (t.kind === kind && t.status === "priced" && isGeneral(t.riderCategoryId) && t.cost && !candidates.has(t.title)) candidates.set(t.title, t.cost.cents);
      }
    }
    // Like for like: priced in every alternative whose fare is complete, except where the fare data
    // says the title is not valid (e.g. an airport station); those alternatives show the reason instead.
    const common = [...candidates.keys()].filter((title) =>
      priced.every(
        (f) =>
          f.status !== "complete" ||
          f.titles.some((t) => t.title === title && isGeneral(t.riderCategoryId) && (t.status === "priced" || t.status === "not-valid")),
      ),
    );
    // Prefer the title most riders hold: the cheapest common one of this kind.
    common.sort((a, b) => candidates.get(a)! - candidates.get(b)!);
    if (common[0]) return common[0];
  }
  return null;
}

/** Pure: compare already-planned itineraries on time, transfers, confidence and fare. */
export function compareItineraries(
  itineraries: Itinerary[],
  fareEngine: FareEngine | null,
  riderCategoryIds: string[] | null,
): Omit<ComparedPlan, "notes" | "realtimeApplied"> {
  const priced = itineraries.map((it) => fareOf(it, fareEngine, riderCategoryIds));
  const defaultCategories = new Set((fareEngine?.riderCategories() ?? []).filter((c) => c.isDefault).map((c) => c.riderCategoryId));
  const isGeneral = (id: string | null) => id === null || defaultCategories.has(id);
  const referenceTitle = pickReferenceTitle(priced.map((p) => p.fare), isGeneral);
  const currency = priced.flatMap((p) => p.fare.titles).find((t) => t.cost)?.cost?.currency ?? null;
  for (const p of priced) {
    const t = referenceTitle ? p.fare.titles.find((x) => x.title === referenceTitle && isGeneral(x.riderCategoryId)) : undefined;
    if (t?.status === "priced" && t.cost) p.fare.reference = { title: t.title, cents: t.cost.cents, display: t.cost.display, description: t.description };
    else if (p.fare.reason === null && p.fare.status === "complete") {
      // Unpriced although every leg matched: say which title is refused and why (e.g. an airport station).
      p.fare.reason = (t?.status === "not-valid" ? t : p.fare.titles.find((x) => x.status === "not-valid" && isGeneral(x.riderCategoryId)))?.reason ?? null;
    }
    else if (p.fare.status === "no-fare-needed")
      p.fare.reference = { title: "walk", cents: 0, display: currency ? formatCents(0, currency) : "no fare", description: "walking, no ticket needed" };
  }
  const eligibilityNote =
    riderCategoryIds === null && priced.some((p) => p.quote && p.quote.eligibility.withheldCategoryIds.length > 0)
      ? "Discounted titles (rider categories) also match but were not applied: the rider has not been asked about eligibility."
      : null;

  const alts: ComparedAlternative[] = itineraries.map((it, i) => {
    const fare = priced[i]!.fare;
    const live = it.legConfidence.filter((c) => c.status === "live").length;
    const rides = it.legs.filter((l): l is TransitLeg => l.mode === "transit");
    const estimated = rides.filter((l) => l.realtime.departureEstimate || l.realtime.arrivalEstimate).length;
    const interpolated = rides.filter((l) => l.departureInterpolated || l.arrivalInterpolated).length;
    const nominal = rides.filter((l) => l.nominalTime && l.realtimeDepartureSeconds === null).length;
    const experimental = new Set(rides.map((l) => l.operatorId ?? "?")).size > 1;
    const via = rides.length ? rides.map((l) => `${l.routeShortName ?? l.routeId}${l.busRoute ? boardPhrases(undefined).busRoute : ""}`).join(" → ") : "walk";
    const estWalk = it.legs.reduce((acc, l) => acc + (l.mode === "walk" && l.durationSource === "estimated" ? l.durationSeconds : 0), 0);
    const walkSource =
      it.walkSeconds === 0
        ? ""
        : estWalk === 0
          ? " (operator-published transfer times)"
          : estWalk === it.walkSeconds
            ? ` (${WALK_ESTIMATE_LABEL})`
            : ` (${walkMinutes(estWalk)} of it ${WALK_ESTIMATE_LABEL}; the rest operator-published transfer times)`;
    return {
      rank: 0,
      itinerary: it,
      durationSeconds: it.durationSeconds,
      transfers: it.transfers,
      walkSeconds: it.walkSeconds,
      legConfidence: it.legConfidence,
      fare,
      experimental,
      summary:
        `${hhmm(it.departureSeconds)} → ${hhmm(it.arrivalSeconds)} (${minutes(it.durationSeconds)}), ${via}, ` +
        `${it.transfers} transfer${it.transfers === 1 ? "" : "s"}, ${walkMinutes(it.walkSeconds)} walking${walkSource}, ` +
        `fare ${fare.reference ? `${fare.reference.display} (${fare.reference.title})` : `unknown${fare.reason ? `: ${fare.reason}` : ""}`}, ` +
        `${rides.length ? `${live}/${rides.length} legs with live data${estimated ? ` (${estimated} estimated, not exact)` : ""}` : "no transit"}` +
        (interpolated ? `, ${interpolated} leg${interpolated === 1 ? "" : "s"} with estimated timetable times (interpolated, not published)` : "") +
        (nominal ? `, ${nominal} leg${nominal === 1 ? "" : "s"} with approximate times (service runs by frequency)` : "") +
        (experimental ? ", cross-operator (experimental)" : ""),
    };
  });
  if (alts.length === 0) {
    return { alternatives: [], recommended: null, referenceTitle, explanation: "No alternatives to compare.", recommendationReason: null, eligibilityNote };
  }

  const earliest = Math.min(...alts.map((a) => a.itinerary.arrivalSeconds));
  const cost = (a: ComparedAlternative) => a.fare.reference?.cents ?? Number.POSITIVE_INFINITY;
  const order = [...alts].sort((a, b) => {
    const ta = a.itinerary.arrivalSeconds <= earliest + TIME_TOLERANCE_SECONDS ? 0 : 1;
    const tb = b.itinerary.arrivalSeconds <= earliest + TIME_TOLERANCE_SECONDS ? 0 : 1;
    return ta - tb || cost(a) - cost(b) || a.transfers - b.transfers || a.itinerary.arrivalSeconds - b.itinerary.arrivalSeconds || a.walkSeconds - b.walkSeconds;
  });
  order.forEach((a, i) => (a.rank = i + 1));
  const best = order[0]!;
  const fastest = [...alts].sort((a, b) => a.itinerary.arrivalSeconds - b.itinerary.arrivalSeconds || a.transfers - b.transfers)[0]!;

  const lines = [`Recommended: ${best.summary}.`];
  let reason: string;
  const withTitle = referenceTitle ? ` with ${referenceTitle}` : "";
  const anyUnknown = alts.some((a) => a.fare.reference === null);
  // Cheapest priced alternative (earliest on a tie), named by the rank the rider sees.
  const cheapestPriced = order.filter((a) => a.fare.reference !== null).sort((a, b) => cost(a) - cost(b) || a.rank - b.rank)[0];
  const later = (a: ComparedAlternative) => minutes(a.itinerary.arrivalSeconds - best.itinerary.arrivalSeconds);
  if (best === fastest) {
    if (best.fare.reference === null) {
      reason = cheapestPriced
        ? `It is the fastest, but its fare is unknown, so it is not presented as the cheaper option; option ${cheapestPriced.rank} has a known fare (${cheapestPriced.fare.reference!.display}${withTitle}) and arrives ${later(cheapestPriced)} later, beyond the ${minutes(TIME_TOLERANCE_SECONDS)} tolerance.`
        : "It is the fastest; fares could not be compared.";
    } else {
      const cheaper = cost(cheapestPriced!) < cost(best) ? cheapestPriced : undefined;
      reason = cheaper
        ? `It is the fastest; option ${cheaper.rank} is cheaper (${cheaper.fare.reference!.display}) but arrives ${later(cheaper)} later, beyond the ${minutes(TIME_TOLERANCE_SECONDS)} tolerance.`
        : `It is the fastest and no alternative${anyUnknown ? " with a known fare" : ""} is cheaper${withTitle}.`;
    }
    lines.push(reason);
  } else {
    const slower = best.itinerary.arrivalSeconds - fastest.itinerary.arrivalSeconds;
    const why =
      cost(best) < cost(fastest)
        ? fastest.fare.reference
          ? `costs ${best.fare.reference!.display} instead of ${fastest.fare.reference.display}${withTitle}`
          : `has a known fare (${best.fare.reference!.display}${withTitle}) and the fastest option's fare is unknown`
        : best.transfers < fastest.transfers
          ? `has ${best.transfers} transfer${best.transfers === 1 ? "" : "s"} instead of ${fastest.transfers}`
          : "walks less";
    reason = `It is ${minutes(slower)} slower than the fastest option but ${why}.`;
    if (best.fare.reference === null) {
      reason += cheapestPriced
        ? ` Its fare is unknown; option ${cheapestPriced.rank} has a known fare (${cheapestPriced.fare.reference!.display}${withTitle}) and arrives ${later(cheapestPriced)} later.`
        : " Fares could not be compared.";
    }
    lines.push(reason);
    const fareLegs = best.fare.fareLegs.length;
    if (fareLegs === 1 && best.itinerary.transfers > 0) lines.push("All its legs count as one integrated journey for the fare.");
  }
  const sched = best.legConfidence.filter((c) => c.status !== "live").length;
  if (sched > 0) lines.push(`Live data: none for ${sched} of its ${best.legConfidence.length} transit legs; those times are scheduled, not confirmed.`);
  const bestRides = best.itinerary.legs.filter((l): l is TransitLeg => l.mode === "transit");
  if (bestRides.some((l) => l.realtime.departureEstimate || l.realtime.arrivalEstimate)) {
    lines.push("Some live times are estimates (a delay reported at another stop or for the other side of the stop is assumed), not exact predictions.");
  }
  if (bestRides.some((l) => l.departureInterpolated || l.arrivalInterpolated)) {
    lines.push("Some timetable times are estimated timetable times interpolated between published stops, not published times.");
  }
  if (bestRides.some((l) => l.nominalTime && l.realtimeDepartureSeconds === null)) {
    lines.push("Some legs run by frequency: their timetable times are approximate, not exact departures.");
  }
  if (best.experimental) lines.push("This journey combines several operators: cross-operator stitching is experimental.");
  if (eligibilityNote) lines.push(eligibilityNote);
  return { alternatives: order, recommended: 0, referenceTitle, explanation: lines.join(" "), recommendationReason: reason, eligibilityNote };
}

/** Operators no journey can use because they have no timetable (store/horizon.ts), one note each; [] elsewhere. */
export function excludedOperatorNotes(store: CompareDeps["store"], region: CsaRegion): PlanNote[] {
  return operatorsWithoutTimetable(store, region).map((op) => {
    const name = op.name ?? op.id;
    return {
      code: "operator-excluded",
      message: `${name} is not included: there is no valid timetable for it, so these journeys never use it; a journey by ${name} may be faster or more direct.`,
    };
  });
}

/** Plan with the CSA planner, then compare. */
export async function planAndCompare(req: PlanRequest, deps: CompareDeps): Promise<ComparedPlan> {
  const plan = await new CsaPlanner(deps.store, deps.region, deps.fetchConnections).plan(req);
  const cmp = compareItineraries(plan.itineraries, deps.fareEngine, deps.riderCategoryIds);
  const notes = [...plan.notes];
  const timing = timingNotes(req, deps);
  notes.push(...timing);
  const noConn = notes.findIndex((n) => n.code === "no-connection");
  if (noConn >= 0 && timing.some((n) => n.code === "before-timetable")) {
    notes[noConn] = {
      code: "no-connection-before-timetable",
      message: `No connection could be planned, but ${req.date} is before the loaded timetable starts. This is NOT evidence that there was no service.`,
    };
  }
  const legs = plan.itineraries.flatMap((it) => it.legs.filter((l): l is TransitLeg => l.mode === "transit"));
  // Lines at either end whose published service on this weekday ended (store/gaps.ts): a missing or slower
  // journey may come from a gap in the published timetable, which is not evidence of no service.
  const endStops = [req.from, req.to].flatMap((p) => {
    if (p.kind === "coord") return deps.store.nearbyStops(p.lat, p.lon, END_RADIUS_M, 50).map((s) => s.stopId);
    const stop = deps.store.getStop(p.stopId);
    return stop ? stopFamily(deps.region, deps.store, stop) : [];
  });
  const endRoutes = endStops.length ? deps.store.routesServingStops([...new Set(endStops)]) : [];
  const gapRoutes = new Set([...endRoutes, ...legs].map((r) => r.routeId));
  const gapNotes: PlanNote[] = [];
  const gaps = reportsTimetableGaps(deps.region) ? timetableGapsAt(deps.store, gapRoutes, req.date) : [];
  for (const g of gaps) {
    gapNotes.push({
      code: "timetable-gap",
      message:
        `${g.lines.length > 1 ? "Lines" : "Line"} ${g.lines.join(", ")} at the origin or destination: the published timetable has no ${WEEKDAY_NAMES[g.weekdays[0]!]} service after ${g.lastDate}, while other days continue. ` +
        "This is a gap in the published data, not evidence that there is no service; the journey cannot use those lines on this date.",
    });
  }
  const expired = relevantExpired(
    deps.expiredTimetables?.(req.date) ?? [],
    legs,
    [
      ...endRoutes.map((r) => ({ operatorId: operatorOf(deps.region, r.routeId, deps.store)?.id ?? null, routeShortName: r.shortName, routeId: r.routeId })),
      ...endStops.map((id) => ({ operatorId: operatorOf(deps.region, id, deps.store)?.id ?? null, routeShortName: null, routeId: "" })),
    ],
  );
  for (const n of thinServiceNotes(deps.region, deps.store, endRoutes, req.date, expired, gaps)) {
    const lines = `${n.lines.length > 1 ? "lines" : "line"} ${n.lines.slice(0, 8).join(", ")}${n.lines.length > 8 ? ", …" : ""} at the origin or destination`;
    gapNotes.push({
      code: "timetable-thin",
      message:
        n.kind === "thin"
          ? `The published timetable of ${lines} has little or no service on ${isoDay(req.date)}, unlike other weeks. It can be a holiday or a hole in the published data, so a slower or missing journey is not evidence that there is no service: check with the operator.`
          : `${isoDay(req.date)} is a public holiday, and the published timetable of ${lines} may be a normal day's: check with the operator.`,
    });
  }
  for (const s of deps.region.stopNotes ?? []) if (s.stopIds.some((id) => endStops.includes(id))) gapNotes.push({ code: "stop-note", message: s.note });
  notes.push(...gapNotes);
  const excluded = excludedOperatorNotes(deps.store, deps.region);
  notes.push(...excluded);
  const expiredSentence = describeExpired(expired, req.date);
  if (expiredSentence) {
    notes.push({ code: "timetable-expired", message: expiredSentence });
    // "No connection" with an expired timetable at either end is NOT evidence of no service.
    const i = notes.findIndex((n) => n.code === "no-connection");
    if (i >= 0) {
      notes[i] = {
        code: "no-connection-timetable-expired",
        message:
          `No connection could be planned, but the loaded timetable for ${expired.map(expiredLabel).join(", ")} ` +
          `does not cover ${isoDay(req.date)}: the timetable has expired. This is NOT evidence that there is no service.`,
      };
    }
  }
  const explanation =
    plan.itineraries.length === 0
      ? notes.map((n) => n.message).join(" ") || cmp.explanation
      : [cmp.explanation, ...timing.map((n) => n.message), ...(expiredSentence ? [expiredSentence] : []), ...gapNotes.map((n) => n.message), ...excluded.map((n) => n.message)].join(" ");
  return { ...cmp, explanation, notes, realtimeApplied: plan.realtimeApplied };
}
