/**
 * Title recommendation for a travel pattern.
 *
 * Prices come only from the GTFS-Fares v2 tables; how many journeys a title includes and how long
 * it lasts come from region ProductSemantics. Monthly cost (exact cents ratio, rounded half-up only
 * for display):
 *  - single:                       price × tripsPerMonth
 *  - multi-trip, no validity:      price × tripsPerMonth / trips            (amortized per journey)
 *  - multi-trip with validity V:   whole cards per V-day period: ceil(trips in V days / trips) × price × daysPerMonth / V
 *  - period pass (validity V):     price × daysPerMonth / V
 *  - day pass:                     price × travelDaysPerMonth (only if the pattern says how many days)
 *
 * Eligibility is never assumed: with riderCategoryIds null, only general products are ranked and an
 * eligibility question plus clearly-labelled conditional options are returned.
 */
import type { ProductSemantics } from "../config/types.js";
import type { FareEngine } from "./engine.js";
import { cmp, formatDecimal, money, ratio, sub, type CentsRatio, type MoneyAmount } from "./money.js";
import type { LegMatch, ProductOption } from "./types.js";
import { explainRecommendation } from "./explain.js";

/** Accepted journeys per month (also the MCP schema bounds). */
export const TRIPS_PER_MONTH_MIN = 1;
export const TRIPS_PER_MONTH_MAX = 400;

export interface TravelPattern {
  tripsPerMonth: number;
  /** Zones crossed; alternative to a representative O/D pair. */
  zones?: number;
  fromStopId?: string;
  toStopId?: string;
  /** null = NOT ASKED; [] = declared none. */
  riderCategoryIds: string[] | null;
  /** Days per month on which the rider travels; enables day passes. */
  travelDaysPerMonth?: number;
  persons?: 1;
}

export interface RankedTitle {
  fareProductId: string;
  title: string;
  riderCategoryId: string | null;
  kind: ProductSemantics["kind"];
  price: MoneyAmount;
  monthlyCost: MoneyAmount;
  /** How the monthly cost was computed, in words. */
  method: string;
  /** Linear per-journey cost (single / multi-trip without expiry), else null. */
  perJourney: MoneyAmount | null;
  /** Monthly saving of the recommendation versus this title (alternatives only). */
  savingVsThisTitle: MoneyAmount | null;
  networkAssumed: boolean;
  /** Several people may share the title; the cost shown is for ONE rider. */
  multipersonal: boolean;
  /** Title conditions from region config. */
  conditions: string;
  sourceUrl: string;
}

export interface BreakEven {
  flatTitle: string;
  flatProductId: string;
  perJourneyTitle: string;
  perJourneyProductId: string;
  /** Journeys/month above which the flat title is cheaper (exact: flatMonthly / perJourney). */
  tripsPerMonth: number;
  tripsPerMonthDisplay: string;
  statement: string;
}

export interface EligibilityQuestion {
  question: string;
  categories: Array<{ riderCategoryId: string; name: string; eligibilityUrl: string | null }>;
}

export interface ConditionalOption {
  label: "only if eligible — not applied";
  /** The feed's rider_category_id of the product. */
  riderCategoryId: string;
  /** ALL categories the rider must qualify for (feed category + requiresAllRiderCategories). */
  requiredRiderCategoryIds: string[];
  /** Required categories the rider has not declared (all of them when not asked). */
  missingRiderCategoryIds: string[];
  /** Names of all required categories joined with " AND ". */
  categoryName: string;
  eligibilityUrl: string | null;
  fareProductId: string;
  title: string;
  monthlyCost: MoneyAmount;
  cheaperThanRecommendation: boolean;
  /** Title conditions from region config (may state further requirements). */
  conditions: string;
  statement: string;
}

export interface Recommendation {
  status: "ok" | "unknown";
  reason: string | null;
  basis: {
    tripsPerMonth: number;
    travelDaysPerMonth: number | null;
    zones: number | null;
    fromStopId: string | null;
    toStopId: string | null;
    derivedFrom: "zones" | "od";
    riderCategoryIds: string[] | null;
    daysPerMonth: number;
  };
  recommended: RankedTitle | null;
  /** Ranked by monthly cost, recommendation excluded. */
  alternatives: RankedTitle[];
  excluded: Array<{ fareProductId: string; title: string; reason: string }>;
  breakEven: BreakEven[];
  eligibilityQuestion: EligibilityQuestion | null;
  conditionalOptions: ConditionalOption[];
  explanation: string;
  notes: string[];
  outOfScope: string[];
}

interface Costed {
  opt: ProductOption;
  sem: ProductSemantics;
  monthly: CentsRatio;
  method: string;
  perJourney: CentsRatio | null;
}

function ceilDiv(a: number, b: number): number {
  return Math.floor((a + b - 1) / b);
}

/** Monthly cost of one option for the pattern, or an exclusion reason. */
export function monthlyCost(
  opt: ProductOption,
  sem: ProductSemantics,
  tripsPerMonth: number,
  travelDaysPerMonth: number | null,
  daysPerMonth: number,
): { monthly: CentsRatio; method: string; perJourney: CentsRatio | null } | { excluded: string } {
  const p = opt.amountCents;
  const T = tripsPerMonth;
  switch (sem.kind) {
    case "single":
      return { monthly: ratio(p * T), method: `${T} × single ticket`, perJourney: ratio(p) };
    case "multi-trip": {
      if (sem.trips === null || sem.trips <= 0) return { excluded: "number of journeys per card not configured" };
      if (sem.validityDays === null) {
        return {
          monthly: ratio(p * T, sem.trips),
          method: `${T} journeys × (price ÷ ${sem.trips} journeys)`,
          perJourney: ratio(p, sem.trips),
        };
      }
      // Whole cards per validity period: journeys in V days = T × V / D.
      const V = sem.validityDays;
      const cards = ceilDiv(T * V, daysPerMonth * sem.trips);
      return {
        monthly: ratio(cards * p * daysPerMonth, V),
        method: `${cards} card(s) of ${sem.trips} journeys per ${V} days, spread over ${daysPerMonth} days`,
        perJourney: null,
      };
    }
    case "period-pass":
      if (sem.validityDays === null) {
        if (p === 0) return { monthly: ratio(0), method: "free pass", perJourney: null };
        return { excluded: "validity period not configured" };
      }
      return {
        monthly: ratio(p * daysPerMonth, sem.validityDays),
        method:
          sem.validityDays === daysPerMonth ? `one pass per ${daysPerMonth} days` : `price × ${daysPerMonth} / ${sem.validityDays} days`,
        perJourney: null,
      };
    case "day-pass":
      if (travelDaysPerMonth === null) {
        return { excluded: "day pass needs the number of travel days per month; trips per month alone do not say how journeys fall on days" };
      }
      if (sem.validityDays !== 1) return { excluded: "day pass validity other than one day is not modelled" };
      return { monthly: ratio(p * travelDaysPerMonth), method: `${travelDaysPerMonth} travel days × day pass`, perJourney: null };
  }
}

export function recommendTitle(engine: FareEngine, pattern: TravelPattern): Recommendation {
  const cfg = engine.config;
  const D = cfg.daysPerMonth;
  const notes: string[] = [];
  const travelDays = pattern.travelDaysPerMonth ?? null;
  const declared = pattern.riderCategoryIds;
  const hasOd = pattern.fromStopId !== undefined && pattern.toStopId !== undefined;
  const basis: Recommendation["basis"] = {
    tripsPerMonth: pattern.tripsPerMonth,
    travelDaysPerMonth: travelDays,
    zones: pattern.zones ?? null,
    fromStopId: pattern.fromStopId ?? null,
    toStopId: pattern.toStopId ?? null,
    derivedFrom: hasOd ? "od" : "zones",
    riderCategoryIds: declared,
    daysPerMonth: D,
  };
  const empty = (reason: string): Recommendation => {
    const r: Recommendation = {
      status: "unknown",
      reason,
      basis,
      recommended: null,
      alternatives: [],
      excluded: [],
      breakEven: [],
      eligibilityQuestion: null,
      conditionalOptions: [],
      explanation: "",
      notes,
      outOfScope: [...cfg.outOfScope],
    };
    r.explanation = explainRecommendation(r);
    return r;
  };

  if (
    !Number.isInteger(pattern.tripsPerMonth) ||
    pattern.tripsPerMonth < TRIPS_PER_MONTH_MIN ||
    pattern.tripsPerMonth > TRIPS_PER_MONTH_MAX
  ) {
    return empty(`tripsPerMonth must be an integer between ${TRIPS_PER_MONTH_MIN} and ${TRIPS_PER_MONTH_MAX}.`);
  }
  if (travelDays !== null && (!Number.isInteger(travelDays) || travelDays < 1 || travelDays > 31)) {
    return empty("travelDaysPerMonth must be an integer between 1 and 31.");
  }
  if (pattern.persons !== undefined && pattern.persons !== 1) return empty("Only single-rider recommendations are supported.");

  const badCats = engine.unknownRiderCategoryNote(declared);
  if (badCats) notes.push(badCats);
  let match: LegMatch | null;
  if (hasOd) {
    const q = engine.fareBetweenStops(pattern.fromStopId!, pattern.toStopId!, null, { riderCategoryIds: declared });
    const leg = q.effectiveLegs[0]!;
    if (!leg.match) return empty(leg.reason ?? "Fare unknown for this O/D.");
    match = leg.match;
    basis.zones = match.zoneCount;
    if (pattern.zones !== undefined && match.zoneCount !== null && pattern.zones !== match.zoneCount) {
      notes.push(`The O/D pair is a ${match.zoneCount}-zone journey per the fare tables; the stated ${pattern.zones} zones were ignored.`);
    }
    notes.push(...match.notes);
  } else if (pattern.zones !== undefined) {
    if (!Number.isInteger(pattern.zones) || pattern.zones < 1) return empty("zones must be a positive integer.");
    match = engine.matchZoneCount(pattern.zones, declared);
    if (!match) {
      const known = engine.knownZoneCounts();
      return empty(
        known.length
          ? `No fare rules for ${pattern.zones} zones in the fare tables (known: ${known.join(", ")}).`
          : "Zone counts are not derivable for this region; give a representative O/D pair instead.",
      );
    }
    notes.push("Computed from the zone count alone: products restricted to a network are assumed valid for the journey.");
    notes.push(...match.notes.filter((n) => !/route was not given/.test(n)));
  } else {
    return empty("Give either zones or a representative O/D pair (fromStopId and toStopId).");
  }

  // Cost every option; keep the cheapest product per (title, category).
  const excluded: Recommendation["excluded"] = [];
  for (const b of match.notValidAtStations ?? []) {
    if (b.withheld || excluded.some((e) => e.fareProductId === b.fareProductId)) continue;
    excluded.push({ fareProductId: b.fareProductId, title: b.name ?? b.fareProductId, reason: `not valid to enter or exit ${b.stations.join(" and ")}` });
  }
  const cost = (opts: ProductOption[]): Costed[] => {
    const best = new Map<string, Costed>();
    for (const opt of opts) {
      const title = opt.name ?? opt.fareProductId;
      const sem = opt.semantics;
      if (!sem) {
        excluded.push({ fareProductId: opt.fareProductId, title, reason: "usage terms (journeys/validity) not configured for this product" });
        continue;
      }
      if (sem.persons !== 1) {
        excluded.push({ fareProductId: opt.fareProductId, title, reason: `title covers ${sem.persons} people` });
        continue;
      }
      const c = monthlyCost(opt, sem, pattern.tripsPerMonth, travelDays, D);
      if ("excluded" in c) {
        if (!excluded.some((e) => e.fareProductId === opt.fareProductId)) excluded.push({ fareProductId: opt.fareProductId, title, reason: c.excluded });
        continue;
      }
      const k = `${title}|${opt.riderCategoryId}`;
      const prev = best.get(k);
      if (!prev || cmp(c.monthly, prev.monthly) < 0) best.set(k, { opt, sem, ...c });
    }
    return [...best.values()].sort(
      (a, b) => cmp(a.monthly, b.monthly) || a.opt.fareProductId.localeCompare(b.opt.fareProductId),
    );
  };

  const ranked = cost(match.options);
  const toRanked = (c: Costed, rec: Costed | null): RankedTitle => ({
    fareProductId: c.opt.fareProductId,
    title: c.opt.name ?? c.opt.fareProductId,
    riderCategoryId: c.opt.riderCategoryId,
    kind: c.sem.kind,
    price: money(ratio(c.opt.amountCents), c.opt.currency),
    monthlyCost: money(c.monthly, c.opt.currency),
    method: c.method,
    perJourney: c.perJourney ? money(c.perJourney, c.opt.currency) : null,
    savingVsThisTitle: rec ? money(sub(c.monthly, rec.monthly), c.opt.currency) : null,
    networkAssumed: c.opt.networkAssumed,
    multipersonal: c.sem.multipersonal === true,
    conditions: c.sem.notes,
    sourceUrl: c.sem.sourceUrl,
  });

  const rec = ranked[0] ?? null;
  if (ranked.some((c) => c.sem.multipersonal)) {
    notes.push("Multipersonal titles (shareable by several people) are priced for one rider travelling alone.");
  }
  const recommended = rec ? toRanked(rec, null) : null;
  const alternatives = ranked.slice(1).map((c) => toRanked(c, rec));

  // Break-even between flat-priced titles and per-journey titles (recommended vs each alternative).
  const breakEven: BreakEven[] = [];
  if (rec) {
    for (const other of ranked.slice(1)) {
      const pair: [Costed, Costed] | null =
        rec.perJourney === null && other.perJourney !== null && rec.sem.kind === "period-pass"
          ? [rec, other]
          : other.perJourney === null && rec.perJourney !== null && other.sem.kind === "period-pass"
            ? [other, rec]
            : null;
      if (!pair) continue;
      const [flat, lin] = pair;
      // T* = flatMonthly / perJourney  (both exact ratios)
      const num = flat.monthly.num * lin.perJourney!.den;
      const den = flat.monthly.den * lin.perJourney!.num;
      if (den === 0) continue;
      const disp = formatDecimal(num, den, 2);
      const flatName = `${flat.opt.name ?? flat.opt.fareProductId} (${flat.opt.fareProductId})`;
      const linName = `${lin.opt.name ?? lin.opt.fareProductId} (${lin.opt.fareProductId})`;
      breakEven.push({
        flatTitle: flat.opt.name ?? flat.opt.fareProductId,
        flatProductId: flat.opt.fareProductId,
        perJourneyTitle: lin.opt.name ?? lin.opt.fareProductId,
        perJourneyProductId: lin.opt.fareProductId,
        tripsPerMonth: num / den,
        tripsPerMonthDisplay: disp,
        statement: `${flatName} pays off above ${money(flat.monthly, flat.opt.currency).display}/month ÷ ${money(lin.perJourney!, lin.opt.currency).display} per journey = ${disp} journeys/month versus ${linName}.`,
      });
    }
  }

  // Eligibility: ask, never assume.
  let eligibilityQuestion: EligibilityQuestion | null = null;
  const conditionalOptions: ConditionalOption[] = [];
  const cats = engine.riderCategories().filter((c) => !c.isDefault);
  if (declared === null && cats.length) {
    eligibilityQuestion = {
      question: `Do any of these apply to you? ${cats.map((c) => `"${c.riderCategoryName}"${c.eligibilityUrl ? ` (conditions: ${c.eligibilityUrl})` : ""}`).join("; ")}. Discounted titles are only recommended once you confirm.`,
      categories: cats.map((c) => ({ riderCategoryId: c.riderCategoryId, name: c.riderCategoryName, eligibilityUrl: c.eligibilityUrl })),
    };
  }
  // Conditional options: when not asked, every withheld category product; when declared, only
  // products for which the rider declared SOME but not ALL required categories ([] = none → nothing).
  const condCandidates = match.withheldOptions.filter(
    (o) => declared === null || o.requiredRiderCategoryIds.some((id) => declared.includes(id)),
  );
  const seenReq = new Set<string>();
  for (const c of cost(condCandidates)) {
    const catId = c.opt.riderCategoryId;
    const required = c.opt.requiredRiderCategoryIds;
    const reqKey = [...required].sort().join("+");
    if (catId === null || seenReq.has(reqKey)) continue;
    seenReq.add(reqKey);
    const missing = declared === null ? [...required] : required.filter((id) => !declared.includes(id));
    const named = required.map((id) => cats.find((x) => x.riderCategoryId === id)?.riderCategoryName ?? id);
    const categoryName = named.map((n) => `"${n}"`).join(" AND ");
    const m = money(c.monthly, c.opt.currency);
    const title = c.opt.name ?? c.opt.fareProductId;
    const missingNote =
      declared !== null && missing.length
        ? ` (also requires ${missing.map((id) => `"${cats.find((x) => x.riderCategoryId === id)?.riderCategoryName ?? id}"`).join(" AND ")}, not declared)`
        : "";
    conditionalOptions.push({
      label: "only if eligible — not applied",
      riderCategoryId: catId,
      requiredRiderCategoryIds: [...required],
      missingRiderCategoryIds: missing,
      categoryName,
      eligibilityUrl: cats.find((x) => x.riderCategoryId === catId)?.eligibilityUrl ?? null,
      fareProductId: c.opt.fareProductId,
      title,
      monthlyCost: m,
      cheaperThanRecommendation: rec ? cmp(c.monthly, rec.monthly) < 0 : true,
      conditions: c.sem.notes,
      statement: `Only if eligible — not applied: if you qualify as ${categoryName}${missingNote}, ${title} (${c.opt.fareProductId}) would cost ${m.display}/month.`,
    });
  }

  if (ranked.some((c) => c.opt.priceVariesByMedium)) notes.push("Some prices differ by fare medium; the cheapest medium is used.");
  const r: Recommendation = {
    status: rec ? "ok" : "unknown",
    reason: rec ? null : "No general-category title with configured usage terms matches this journey.",
    basis,
    recommended,
    alternatives,
    excluded,
    breakEven,
    eligibilityQuestion,
    conditionalOptions,
    explanation: "",
    notes,
    outOfScope: [...cfg.outOfScope],
  };
  r.explanation = explainRecommendation(r);
  return r;
}
