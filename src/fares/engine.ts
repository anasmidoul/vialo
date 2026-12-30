/**
 * GTFS-Fares v2 engine (fare_leg_rules, fare_transfer_rules, fare_leg_join_rules, rider categories).
 *
 * Region-agnostic: every region-specific interpretation is a FareMatchingConfig switch (see
 * docs/fares.md). All large tables are indexed once in the constructor; a query touches only the
 * stop's areas and the rules keyed by (from_area, to_area) — never a scan of stop_areas or
 * fare_leg_rules.
 *
 * Never fabricates: a leg whose stops have no fare area, or that matches no rule, has a null fare
 * with a reason. Category products are applied only when the category was declared.
 */
import type { FareMatchingConfig, FareRegionConfig, NonIntegratedRoute, ProductSemantics, StationTitleRestriction } from "../config/types.js";
import type { FareTables } from "../store/types.js";
import { add, mul, money, ratio, formatCents, type CentsRatio } from "./money.js";
import type {
  EffectiveFareLeg,
  FareLegInput,
  FareQuote,
  JourneyTitleCost,
  LegMatch,
  LegOptionsOpts,
  MatchedLegGroup,
  ProductOption,
  RawLegInfo,
  TransferEvaluation,
} from "./types.js";

/** Strict-spec defaults, used for every switch a region does not set. */
export const FARE_MATCHING_DEFAULTS: FareMatchingConfig = {
  emptyFieldSemantics: "auto",
  rulePriorityScope: "global",
  joinRequiresSameStop: true,
  joinsRespectTransferWindow: false,
  singleTicketsPerVehicleLeg: false,
  legGroupZonesPattern: null,
  routeNetworkFallbacks: [],
  joinedLegZoneSpan: "first-to-last",
};

const ANY = "\u0000*";

interface Rule {
  legGroupId: string | null;
  networkId: string | null;
  fromAreaId: string | null;
  toAreaId: string | null;
  hasTimeframe: boolean;
  fareProductId: string;
  rulePriority: number;
  zoneCount: number | null;
  /** Both areas are universal (system-wide): the rule says nothing about zones. */
  universal: boolean;
}

interface ProductRow {
  fareProductId: string;
  name: string | null;
  riderCategoryId: string | null;
  fareMediaId: string | null;
  amountCents: number;
  currency: string;
}

interface TransferRule {
  fromLegGroupId: string | null;
  toLegGroupId: string | null;
  transferCount: number | null;
  durationLimit: number | null;
  durationLimitType: number | null;
  fareTransferType: number;
  fareProductId: string | null;
}

export interface RiderCategoryInfo {
  riderCategoryId: string;
  riderCategoryName: string;
  isDefault: boolean;
  eligibilityUrl: string | null;
  /** true = defined in region config (extraEligibilityCategories), not in the fare feed. */
  fromConfig?: boolean;
}

/** Compile "exact" or "/regex/" patterns (the ProductSemantics convention). */
export function compilePattern(p: string): (s: string) => boolean {
  if (p.length >= 2 && p.startsWith("/") && p.endsWith("/")) {
    const re = new RegExp(p.slice(1, -1));
    return (s) => re.test(s);
  }
  return (s) => s === p;
}

function key(a: string | null, b: string | null): string {
  return `${a ?? ANY}\u0001${b ?? ANY}`;
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const arr = m.get(k);
  if (arr) arr.push(v);
  else m.set(k, [v]);
}

export class FareEngine {
  readonly config: FareRegionConfig;
  readonly matching: FareMatchingConfig;
  private readonly wildcardEmpty: boolean;

  private readonly stopAreas = new Map<string, string[]>();
  private readonly areaNames = new Map<string, string | null>();
  private readonly universalAreas: string[];
  private readonly zonedSystem: boolean;
  private readonly routeNetworks = new Map<string, string[]>();
  private readonly routeFallbacks: Array<{ test: (s: string) => boolean; networkId: string }>;
  private readonly rulesByAreas = new Map<string, Rule[]>();
  private readonly rulesByZoneCount = new Map<number, Rule[]>();
  private readonly universalRules: Rule[] = [];
  private readonly productsById = new Map<string, ProductRow[]>();
  private readonly transferRules = new Map<string, TransferRule[]>();
  private readonly joinRules: FareTables["fareLegJoinRules"];
  private readonly categories: RiderCategoryInfo[];
  private readonly semanticsMatchers: Array<{ test: (s: string) => boolean; sem: ProductSemantics }>;
  private readonly semanticsCache = new Map<string, ProductSemantics | null>();
  private readonly zoneRe: RegExp | null;
  private readonly hasAnyTimeframe: boolean;
  /** Leg groups of each zone count that have a self-transfer rule (the window of an n-zone journey). */
  private readonly windowGroupsByZone = new Map<number, Array<string | null>>();
  private readonly anySelfTransferWindow: boolean;
  private readonly stationRestrictions: Array<{ cfg: StationTitleRestriction; stationOf: Map<string, string>; valid: Array<(s: string) => boolean> }>;
  private readonly nonIntegrated: Array<{ cfg: NonIntegratedRoute; test: (s: string) => boolean }>;

  constructor(tables: FareTables, config: FareRegionConfig) {
    this.config = config;
    this.matching = { ...FARE_MATCHING_DEFAULTS, ...(config.matching ?? {}) };
    this.zoneRe = this.matching.legGroupZonesPattern ? new RegExp(this.matching.legGroupZonesPattern) : null;

    const sem = this.matching.emptyFieldSemantics;
    // Spec: when the rule_priority column exists, an empty field "does not affect the matching".
    this.wildcardEmpty = sem === "wildcard" || (sem === "auto" && tables.fareLegRules.some((r) => r.rulePriority !== null));

    for (const a of tables.areas) this.areaNames.set(a.areaId, a.areaName);
    const areaStopCount = new Map<string, number>();
    for (const sa of tables.stopAreas) {
      push(this.stopAreas, sa.stopId, sa.areaId);
      areaStopCount.set(sa.areaId, (areaStopCount.get(sa.areaId) ?? 0) + 1);
    }
    // A "universal" area contains every stop that has any fare area (e.g. a whole-system area);
    // rules between universal areas are valid for any zone count.
    const stopsWithAreas = this.stopAreas.size;
    this.universalAreas = [...areaStopCount].filter(([, n]) => n === stopsWithAreas && n > 0).map(([a]) => a);
    // With zone areas present, a stop listed only in a universal area lies in no zone: a publisher's
    // catch-all (ATM lists all its stops, French ones included, in TJOVE) does not show a title is valid there.
    this.zonedSystem = areaStopCount.size > this.universalAreas.length;
    // Dedupe a stop listed twice in the same area.
    for (const [s, as] of this.stopAreas) if (new Set(as).size !== as.length) this.stopAreas.set(s, [...new Set(as)]);

    for (const rn of tables.routeNetworks) push(this.routeNetworks, rn.routeId, rn.networkId);
    this.routeFallbacks = this.matching.routeNetworkFallbacks.map((f) => ({
      test: compilePattern(f.routeIdPattern),
      networkId: f.networkId,
    }));

    for (const p of tables.fareProducts) {
      push(this.productsById, p.fareProductId, {
        fareProductId: p.fareProductId,
        name: p.fareProductName,
        riderCategoryId: p.riderCategoryId,
        fareMediaId: p.fareMediaId,
        amountCents: p.amountCents,
        currency: p.currency,
      });
    }

    const universal = new Set(this.universalAreas);
    let anyTimeframe = false;
    for (const r of tables.fareLegRules) {
      const fromU = r.fromAreaId === null ? this.wildcardEmpty : universal.has(r.fromAreaId);
      const toU = r.toAreaId === null ? this.wildcardEmpty : universal.has(r.toAreaId);
      const rule: Rule = {
        legGroupId: r.legGroupId,
        networkId: r.networkId,
        fromAreaId: r.fromAreaId,
        toAreaId: r.toAreaId,
        hasTimeframe: r.fromTimeframeGroupId !== null || r.toTimeframeGroupId !== null,
        fareProductId: r.fareProductId,
        rulePriority: r.rulePriority ?? 0,
        zoneCount: this.zoneCountOf(r.legGroupId),
        universal: fromU && toU,
      };
      if (rule.hasTimeframe) anyTimeframe = true;
      push(this.rulesByAreas, key(r.fromAreaId, r.toAreaId), rule);
      // Universal-area rules (e.g. TJOVE→TJOVE) say nothing about zones even if their leg group does.
      if (rule.zoneCount !== null && !rule.universal) push(this.rulesByZoneCount, rule.zoneCount, rule);
      if (rule.universal) this.universalRules.push(rule);
    }
    this.hasAnyTimeframe = anyTimeframe;

    for (const t of tables.fareTransferRules) push(this.transferRules, key(t.fromLegGroupId, t.toLegGroupId), { ...t });
    let anyWindow = false;
    for (const [n, rules] of this.rulesByZoneCount) {
      const groups = [...new Set(rules.map((r) => r.legGroupId))].filter((g) => this.findTransferRules(g, g).length > 0);
      if (groups.length) {
        this.windowGroupsByZone.set(n, groups);
        anyWindow = true;
      }
    }
    this.anySelfTransferWindow = anyWindow;
    this.joinRules = tables.fareLegJoinRules.map((j) => ({ ...j }));
    this.categories = [
      ...tables.riderCategories.map((c) => ({ ...c })),
      ...(config.extraEligibilityCategories ?? []).map((c) => ({
        riderCategoryId: c.riderCategoryId,
        riderCategoryName: c.riderCategoryName,
        isDefault: false,
        eligibilityUrl: c.eligibilityUrl,
        fromConfig: true,
      })),
    ];
    this.semanticsMatchers = config.products.map((s) => ({ test: compilePattern(s.productIdPattern), sem: s }));
    this.stationRestrictions = (config.stationTitleRestrictions ?? []).map((cfg) => ({
      cfg,
      stationOf: new Map(cfg.stations.flatMap((st) => st.stopIds.map((id) => [id, st.name] as const))),
      valid: cfg.validProductIdPatterns.map(compilePattern),
    }));
    this.nonIntegrated = (config.nonIntegratedRoutes ?? []).map((cfg) => ({ cfg, test: compilePattern(cfg.routeIdPattern) }));
  }

  // ---------------------------------------------------------------- lookups

  areasForStop(stopId: string): string[] {
    return [...(this.stopAreas.get(stopId) ?? [])];
  }

  /** The region's warning that the loaded prices are older than the announced ones, until the feed has the new ones. */
  oldPricesNote(): string | null {
    const old = this.config.supersededPrices;
    return old && this.productsById.get(old.productId)?.some((p) => p.amountCents === old.amountCents) ? old.note : null;
  }

  /** In a zoned system, a stop whose only fare areas are universal ones lies in no zone. */
  private inNoZone(areas: string[]): boolean {
    return this.zonedSystem && areas.length > 0 && areas.every((a) => this.universalAreas.includes(a));
  }

  areaName(areaId: string): string | null {
    return this.areaNames.get(areaId) ?? null;
  }

  riderCategories(): RiderCategoryInfo[] {
    return this.categories.map((c) => ({ ...c }));
  }

  /** Declared ids that are neither feed rider categories nor config eligibility categories. */
  unknownRiderCategoryIds(ids: string[] | null): string[] {
    return (ids ?? []).filter((id) => !this.categories.some((c) => c.riderCategoryId === id));
  }

  /** Note for unknown declared category ids (they unlock nothing), or null. */
  unknownRiderCategoryNote(ids: string[] | null): string | null {
    const bad = this.unknownRiderCategoryIds(ids);
    return bad.length
      ? `Unknown rider category id(s) ${bad.join(", ")} were ignored; valid ids: ${this.categories.map((c) => c.riderCategoryId).join(", ")}.`
      : null;
  }

  semanticsFor(productId: string): ProductSemantics | null {
    let s = this.semanticsCache.get(productId);
    if (s === undefined) {
      s = this.semanticsMatchers.find((m) => m.test(productId))?.sem ?? null;
      this.semanticsCache.set(productId, s);
    }
    return s;
  }

  /** Networks of a route; null = route unknown; [] = route known but in no network. */
  networksForRoute(routeId: string | null): string[] | null {
    if (routeId === null) return null;
    const explicit = this.routeNetworks.get(routeId);
    if (explicit) return [...explicit];
    return this.routeFallbacks.filter((f) => f.test(routeId)).map((f) => f.networkId);
  }

  zoneCountOf(legGroupId: string | null): number | null {
    if (!this.zoneRe || legGroupId === null) return null;
    const m = this.zoneRe.exec(legGroupId);
    if (!m || m[1] === undefined) return null;
    const n = Number.parseInt(m[1], 10);
    return Number.isFinite(n) ? n : null;
  }

  /** Zone counts present in the data (via legGroupZonesPattern). */
  knownZoneCounts(): number[] {
    return [...this.rulesByZoneCount.keys()].sort((a, b) => a - b);
  }

  // ---------------------------------------------------------------- leg matching

  private productName(productId: string): string {
    return this.productsById.get(productId)?.[0]?.name ?? productId;
  }

  /** Categories that must ALL be declared for a product row to apply (feed category + config). */
  requiredCategories(riderCategoryId: string | null, sem: ProductSemantics | null): string[] {
    const req = new Set<string>();
    if (riderCategoryId !== null) req.add(riderCategoryId);
    // Extra requirements only tighten a category product; a general product stays general.
    if (riderCategoryId !== null) for (const c of sem?.requiresAllRiderCategories ?? []) req.add(c);
    return [...req];
  }

  private categoryApplies(required: string[], declared: string[] | null): boolean {
    return required.every((id) => {
      const cat = this.categories.find((c) => c.riderCategoryId === id);
      // A default category (is_default_fare_category=1) is the fare every rider can use.
      if (cat?.isDefault) return true;
      return declared !== null && declared.includes(id);
    });
  }

  /** Rules matching a leg between the given areas on the given networks (null = unknown route). */
  private matchRules(fromAreas: string[], toAreas: string[], networks: string[] | null): {
    rules: Array<Rule & { networkAssumed: boolean }>;
    notes: string[];
    droppedForNetwork: Array<{ fareProductId: string; networkId: string }>;
  } {
    const dropped: Array<{ fareProductId: string; networkId: string }> = [];
    const notes: string[] = [];
    const fromKeys: Array<string | null> = [...fromAreas, null];
    const toKeys: Array<string | null> = [...toAreas, null];
    let candidates: Array<Rule & { networkAssumed: boolean }> = [];
    let skippedTimeframe = false;
    for (const f of fromKeys) {
      for (const t of toKeys) {
        const rules = this.rulesByAreas.get(key(f, t));
        if (!rules) continue;
        for (const r of rules) {
          let networkAssumed = false;
          if (r.networkId !== null) {
            if (networks === null) networkAssumed = true;
            else if (!networks.includes(r.networkId)) {
              dropped.push({ fareProductId: r.fareProductId, networkId: r.networkId });
              continue;
            }
          }
          if (r.hasTimeframe) {
            skippedTimeframe = true;
            continue;
          }
          candidates.push({ ...r, networkAssumed });
        }
      }
    }
    if (skippedTimeframe) notes.push("Some rules depend on time-of-day timeframes, which this engine does not evaluate; they were not applied.");
    if (!this.wildcardEmpty) {
      // Spec "empty semantics" (no rule_priority column): an empty field matches only when no rule
      // matches that field explicitly.
      if (candidates.some((r) => r.networkId !== null)) candidates = candidates.filter((r) => r.networkId !== null);
      if (candidates.some((r) => r.fromAreaId !== null)) candidates = candidates.filter((r) => r.fromAreaId !== null);
      if (candidates.some((r) => r.toAreaId !== null)) candidates = candidates.filter((r) => r.toAreaId !== null);
    }
    return { rules: candidates, notes, droppedForNetwork: dropped };
  }

  private priorityKey(r: Rule): string {
    switch (this.matching.rulePriorityScope) {
      case "global":
        return "";
      case "network":
        return r.networkId ?? "";
      case "product-name":
        return this.productName(r.fareProductId);
    }
  }

  private buildMatch(
    rules: Array<Rule & { networkAssumed: boolean }>,
    declared: string[] | null,
    extraNotes: string[],
    droppedForNetwork: Array<{ fareProductId: string; networkId: string }> = [],
  ): LegMatch {
    // rule_priority competition within the configured scope.
    const maxByScope = new Map<string, number>();
    for (const r of rules) {
      const k = this.priorityKey(r);
      maxByScope.set(k, Math.max(maxByScope.get(k) ?? -Infinity, r.rulePriority));
    }
    const surviving: typeof rules = [];
    const suppressed: LegMatch["suppressedByPriority"] = [];
    for (const r of rules) {
      if (r.rulePriority === maxByScope.get(this.priorityKey(r))) surviving.push(r);
      else suppressed.push({ legGroupId: r.legGroupId, fareProductId: r.fareProductId, rulePriority: r.rulePriority });
    }

    const groups = new Map<string, MatchedLegGroup>();
    const options = new Map<string, ProductOption>();
    const withheld = new Map<string, ProductOption>();
    const notes = [...extraNotes];
    for (const r of surviving) {
      const gk = `${r.legGroupId}|${r.networkId}|${r.fromAreaId}|${r.toAreaId}`;
      if (!groups.has(gk)) {
        groups.set(gk, {
          legGroupId: r.legGroupId,
          networkId: r.networkId,
          fromAreaId: r.fromAreaId,
          toAreaId: r.toAreaId,
          rulePriority: r.rulePriority,
          zoneCount: r.zoneCount,
        });
      }
      const rows = this.productsById.get(r.fareProductId);
      if (!rows || rows.length === 0) {
        notes.push(`Rule references fare product ${r.fareProductId}, which is not in fare_products; ignored.`);
        continue;
      }
      // One option per (product, rider category); media collapsed, cheapest price kept.
      const byCat = new Map<string | null, ProductRow[]>();
      for (const row of rows) push(byCat, row.riderCategoryId, row);
      for (const [cat, catRows] of byCat) {
        const amounts = catRows.map((x) => x.amountCents);
        const min = Math.min(...amounts);
        const sem = this.semanticsFor(r.fareProductId);
        const opt: ProductOption = {
          fareProductId: r.fareProductId,
          name: catRows[0]!.name,
          riderCategoryId: cat,
          requiredRiderCategoryIds: this.requiredCategories(cat, sem),
          amountCents: min,
          currency: catRows[0]!.currency,
          fareMediaIds: catRows.map((x) => x.fareMediaId),
          priceVariesByMedium: amounts.some((a) => a !== min),
          legGroupId: r.legGroupId,
          rulePriority: r.rulePriority,
          zoneCount: r.universal ? null : r.zoneCount,
          networkAssumed: r.networkAssumed,
          networkId: r.networkId,
          semantics: sem,
        };
        const ok = `${opt.fareProductId}|${cat}|${opt.legGroupId}`;
        const target = this.categoryApplies(opt.requiredRiderCategoryIds, declared) ? options : withheld;
        const prev = target.get(ok);
        // Prefer a match that did not need a network assumption.
        if (!prev || (prev.networkAssumed && !opt.networkAssumed)) target.set(ok, opt);
      }
    }
    if (surviving.some((r) => r.networkAssumed)) {
      notes.push("The route was not given: rules restricted to a network were matched assuming the leg uses a route of that network.");
    }
    // Titles that matched the areas but not the route's network: say so, never drop silently.
    const droppedSeen = new Map<string, { fareProductId: string; name: string; networkId: string }>();
    for (const d of droppedForNetwork) {
      if (surviving.some((r) => r.fareProductId === d.fareProductId)) continue;
      if (!droppedSeen.has(d.fareProductId)) droppedSeen.set(d.fareProductId, { ...d, name: this.productName(d.fareProductId) });
    }
    const dropped = [...droppedSeen.values()];
    if (dropped.length) {
      const byNet = new Map<string, Set<string>>();
      for (const d of dropped) (byNet.get(d.networkId) ?? byNet.set(d.networkId, new Set()).get(d.networkId)!).add(d.name);
      for (const [net, names] of byNet) {
        notes.push(`Not valid on this route because they require network ${net}, which the route is not in: ${[...names].join(", ")}.`);
      }
    }
    // rule_priority picked a special variant for some titles: make the resulting mix visible.
    if (suppressed.length) {
      const winners = new Map<string, Set<string>>();
      for (const r of surviving) if (r.rulePriority > 0) (winners.get(r.legGroupId ?? "(no leg group)") ?? winners.set(r.legGroupId ?? "(no leg group)", new Set()).get(r.legGroupId ?? "(no leg group)")!).add(this.productName(r.fareProductId));
      const lost = [...new Set(suppressed.map((x) => x.fareProductId))];
      const special = [...winners].map(([g, names]) => `${g} (${[...names].join(", ")})`).join("; ");
      notes.push(
        `Special rule${winners.size === 1 ? "" : "s"} with higher rule_priority ${special || "apply"} replace ${lost.join(", ")} on this trip; ` +
          `other titles keep their zone-based price, so titles may be priced for different zone counts here. ` +
          `The fare data does not state whether the special rule is meant to apply to those other titles too.`,
      );
    }
    const zoneCounts = surviving.filter((r) => !r.universal).map((r) => r.zoneCount).filter((z): z is number => z !== null);
    return {
      legGroups: [...groups.values()],
      options: [...options.values()],
      withheldOptions: [...withheld.values()],
      suppressedByPriority: suppressed,
      droppedForNetwork: dropped,
      zoneCount: zoneCounts.length ? Math.max(...zoneCounts) : null,
      notes,
    };
  }

  /** Match one (possibly joined) leg by areas and networks. */
  matchLeg(fromAreas: string[], toAreas: string[], networks: string[] | null, declared: string[] | null): LegMatch {
    const { rules, notes, droppedForNetwork } = this.matchRules(fromAreas, toAreas, networks);
    return this.buildMatch(rules, declared, notes, droppedForNetwork);
  }

  /**
   * Products valid for a journey of `zones` zones, without a concrete O/D: rules of leg groups with
   * that zone count (legGroupZonesPattern) plus rules between universal areas (valid for any zone
   * count). Network-restricted rules are included as an assumption (route unknown).
   */
  matchZoneCount(zones: number, declared: string[] | null): LegMatch | null {
    const zr = this.rulesByZoneCount.get(zones);
    if (!zr) return null;
    const seen = new Set<Rule>();
    const rules: Array<Rule & { networkAssumed: boolean }> = [];
    for (const r of [...zr, ...this.universalRules]) {
      if (seen.has(r) || r.hasTimeframe) continue;
      seen.add(r);
      rules.push({ ...r, networkAssumed: r.networkId !== null });
    }
    const m = this.buildMatch(rules, declared, []);
    m.zoneCount = zones;
    return m;
  }

  // ---------------------------------------------------------------- transfer rules

  private findTransferRules(from: string | null, to: string | null): TransferRule[] {
    const exact = this.transferRules.get(key(from, to));
    if (exact) return exact;
    // Empty from/to leg group in a transfer rule matches any group not listed explicitly.
    return [
      ...(this.transferRules.get(key(null, to)) ?? []),
      ...(this.transferRules.get(key(from, null)) ?? []),
      ...(this.transferRules.get(key(null, null)) ?? []),
    ];
  }

  /** Spec: pick the rule with the minimum transfer_count >= the current count (-1/empty = unlimited). */
  private selectByTransferCount(rules: TransferRule[], count: number): TransferRule | null {
    const ok = rules.filter((r) => r.transferCount === null || r.transferCount === -1 || r.transferCount >= count);
    ok.sort((a, b) => norm(a.transferCount) - norm(b.transferCount));
    return ok[0] ?? null;
    function norm(n: number | null): number {
      return n === null || n === -1 ? Number.POSITIVE_INFINITY : n;
    }
  }

  /** Elapsed seconds between the first and last leg per duration_limit_type; null if a time is missing. */
  private elapsed(
    type: number | null,
    first: { dep: number | null; arr: number | null },
    last: { dep: number | null; arr: number | null },
  ): number | null {
    const [a, b] =
      type === 0 ? [first.dep, last.arr] : type === 2 ? [first.arr, last.dep] : type === 3 ? [first.arr, last.arr] : [first.dep, last.dep];
    return a === null || b === null ? null : b - a;
  }

  // ---------------------------------------------------------------- journeys

  /**
   * Fare analysis of a journey: effective fare legs (after join rules), matched leg groups,
   * product options per leg, transfer evaluation and the cost of THIS journey per title.
   */
  legOptions(legs: FareLegInput[], opts: LegOptionsOpts): FareQuote {
    const declared = opts.riderCategoryIds;
    const notes: string[] = [];
    const badCats = this.unknownRiderCategoryNote(declared);
    if (badCats) notes.push(badCats);
    const raw: RawLegInfo[] = legs.map((input, index) => ({
      index,
      input,
      fromAreaIds: this.areasForStop(input.fromStopId),
      toAreaIds: this.areasForStop(input.toStopId),
      networkIds: this.networksForRoute(input.routeId),
    }));

    const transfers: TransferEvaluation[] = [];
    const effective: EffectiveFareLeg[] = [];
    const unknownReason = (r: RawLegInfo): string | null => {
      const route = r.input.routeId;
      const ni = route === null ? undefined : this.nonIntegrated.find((n) => n.test(route));
      if (ni) return `${ni.cfg.name} (route ${route}): ${ni.cfg.reason}`;
      const missing = [
        r.fromAreaIds.length === 0 ? r.input.fromStopId : null,
        r.toAreaIds.length === 0 ? r.input.toStopId : null,
      ].filter((x): x is string => x !== null);
      if (missing.length)
        return `No fare area for stop ${missing.join(" and ")}: it is outside the fare system described by the GTFS-Fares v2 tables, so the fare is unknown.`;
      const ends = [
        { stop: r.input.fromStopId, areas: r.fromAreaIds },
        { stop: r.input.toStopId, areas: r.toAreaIds },
      ].filter((e) => this.inNoZone(e.areas));
      if (!ends.length) return null;
      const zoneless = [...new Set(ends.map((e) => e.stop))];
      // Name only the zoneless ends' (universal) areas, never the other end's zone.
      const areas = [...new Set(ends.flatMap((e) => e.areas))].map((a) => (this.areaName(a) ? `${a} ("${this.areaName(a)}")` : a));
      return (
        `${zoneless.length > 1 ? `Stops ${zoneless.join(" and ")} are` : `Stop ${zoneless[0]} is`} in no fare zone, only in the system-wide fare area${areas.length > 1 ? "s" : ""} ${areas.join(", ")}, ` +
        `which the fare data gives to every stop, including stops outside the zones it prices. Whether any title is valid here is not established, so the fare is unknown.`
      );
    };

    // --- 1. joins (fare_leg_join_rules), optionally bounded by the transfer window.
    let group: RawLegInfo[] = [];
    const flush = () => {
      if (group.length === 0) return;
      effective.push(this.makeEffective(effective.length, group, declared, unknownReason));
      group = [];
    };
    for (const leg of raw) {
      const prev = group[group.length - 1];
      if (prev && unknownReason(prev) === null && unknownReason(leg) === null && this.joinable(prev, leg)) {
        const candidate = [...group, leg];
        const check = this.joinWindowCheck(candidate);
        if (check.evaluation) transfers.push(check.evaluation);
        if (check.ok) {
          group = candidate;
          continue;
        }
      }
      flush();
      group = [leg];
    }
    flush();
    // Journey-specific warnings go first: they change which titles the rider can use.
    notes.unshift(...this.applyStationRestrictions(raw, effective));

    // --- 2. transfers between effective legs (fare_transfer_rules).
    // Sequence state per effective leg: which rule chain reached it and where that chain started.
    const reached: Array<{ rule: TransferRule; start: number; count: number; fromGroup: string | null; toGroup: string | null } | null> =
      effective.map(() => null);
    const transferInto: Array<Map<string, TransferEvaluation>> = effective.map(() => new Map());
    for (let k = 1; k < effective.length; k++) {
      const prev = effective[k - 1]!;
      const cur = effective[k]!;
      if (!prev.match || !cur.match) continue;
      let best: { ev: TransferEvaluation; rule: TransferRule; start: number; count: number } | null = null;
      for (const g of prev.match.legGroups) {
        for (const h of cur.match.legGroups) {
          const rules = this.findTransferRules(g.legGroupId, h.legGroupId);
          if (rules.length === 0) continue;
          const chain = reached[k - 1];
          const continues = chain && chain.fromGroup === g.legGroupId && chain.toGroup === h.legGroupId;
          const start = continues ? chain.start : k - 1;
          // With window-bounded joins, transfers inside a joined leg already count toward transfer_count.
          const internal = this.matching.joinsRespectTransferWindow ? prev.legIndexes.length - 1 : 0;
          const count = (continues ? chain.count : 0) + internal + 1;
          const rule = this.selectByTransferCount(rules, count);
          const first = effective[start]!;
          if (!rule) {
            const ev: TransferEvaluation = {
              kind: "transfer",
              fromLegIndex: k - 1,
              toLegIndex: k,
              fromLegGroupId: g.legGroupId,
              toLegGroupId: h.legGroupId,
              rule: null,
              elapsedSeconds: null,
              transfersInSequence: count,
              verdict: "new-fare-needed",
              detail: `Transfer ${count} in the sequence exceeds the maximum number of transfers for ${g.legGroupId} → ${h.legGroupId}: new fare needed.`,
            };
            transferInto[k]!.set(`${g.legGroupId}|${h.legGroupId}`, ev);
            continue;
          }
          const el =
            rule.durationLimit === null
              ? null
              : this.elapsed(rule.durationLimitType, { dep: first.departureEpoch, arr: first.arrivalEpoch }, { dep: cur.departureEpoch, arr: cur.arrivalEpoch });
          let verdict: TransferEvaluation["verdict"];
          let detail: string;
          if (rule.durationLimit === null) {
            verdict = "same-journey";
            detail = `Transfer ${g.legGroupId} → ${h.legGroupId} has no time limit.`;
          } else if (el === null) {
            verdict = "window-not-verified";
            detail = `Transfer ${g.legGroupId} → ${h.legGroupId} must happen within ${rule.durationLimit} s of the first leg, but times were not given; not verified.`;
          } else if (el <= rule.durationLimit) {
            verdict = "same-journey";
            detail = `Transfer ${g.legGroupId} → ${h.legGroupId} after ${el} s, within the ${rule.durationLimit} s window: same journey.`;
          } else {
            verdict = "new-fare-needed";
            detail = `Transfer ${g.legGroupId} → ${h.legGroupId} after ${el} s exceeds the ${rule.durationLimit} s window: new fare needed.`;
          }
          const ev: TransferEvaluation = {
            kind: "transfer",
            fromLegIndex: k - 1,
            toLegIndex: k,
            fromLegGroupId: g.legGroupId,
            toLegGroupId: h.legGroupId,
            rule: {
              durationLimit: rule.durationLimit,
              durationLimitType: rule.durationLimitType,
              transferCount: rule.transferCount,
              fareTransferType: rule.fareTransferType,
              fareProductId: rule.fareProductId,
            },
            elapsedSeconds: el,
            transfersInSequence: count,
            verdict,
            detail,
          };
          transferInto[k]!.set(`${g.legGroupId}|${h.legGroupId}`, ev);
          if (verdict !== "new-fare-needed" && !best) best = { ev, rule, start, count };
        }
      }
      if (transferInto[k]!.size === 0) {
        transfers.push({
          kind: "transfer",
          fromLegIndex: k - 1,
          toLegIndex: k,
          fromLegGroupId: null,
          toLegGroupId: null,
          rule: null,
          elapsedSeconds: null,
          transfersInSequence: 0,
          verdict: "new-fare-needed",
          detail: `No fare_transfer_rules entry connects fare leg ${k - 1} to fare leg ${k}: each needs its own fare (new fare needed).`,
        });
      }
      for (const ev of transferInto[k]!.values()) transfers.push(ev);
      if (best) {
        reached[k] = { rule: best.rule, start: best.start, count: best.count, fromGroup: best.ev.fromLegGroupId, toGroup: best.ev.toLegGroupId };
      }
    }

    // --- 3. cost of this journey per title.
    const titles = this.journeyTitleCosts(raw, effective, transferInto, declared, transfers);

    for (const r of raw) {
      if (r.input.routeId !== null && r.networkIds !== null && r.networkIds.length === 0) {
        notes.push(
          `Route ${r.input.routeId} (leg ${r.index}) is in no fare network (not in route_networks): titles restricted to a network are not applied to it.`,
        );
      }
    }
    // Surface every leg-level caveat (network assumptions, priority mixes, dropped titles) in the quote.
    for (const e of effective) for (const n of e.match?.notes ?? []) if (!notes.includes(n)) notes.push(n);

    const unknownLegs = effective.filter((e) => e.status === "unknown").length;
    let status: FareQuote["status"] = unknownLegs === 0 ? "complete" : unknownLegs === effective.length ? "unknown" : "partial";
    if (status === "complete" && !titles.some((t) => t.cost !== null)) {
      status = "unknown";
      notes.push("No title could be priced for the whole journey (see each title's reason); the fare is unknown.");
    }
    const withheldCategoryIds = [
      ...new Set(effective.flatMap((e) => e.match?.withheldOptions.flatMap((o) => o.requiredRiderCategoryIds) ?? [])),
    ];
    if (declared === null && withheldCategoryIds.length) {
      notes.push(
        `Rider-category products (${withheldCategoryIds.join(", ")}) also match but were NOT applied: the rider has not been asked about eligibility.`,
      );
    }
    if (this.hasAnyTimeframe) notes.push("This fare system has time-of-day rules; they are not evaluated.");
    return {
      status,
      rawLegs: raw,
      effectiveLegs: effective,
      transfers,
      titles,
      eligibility: { riderCategoryIds: declared, asked: declared !== null, withheldCategoryIds },
      notes,
      outOfScope: [...this.config.outOfScope],
    };
  }

  /** Convenience: one O/D, optionally on a known route. */
  fareBetweenStops(fromStopId: string, toStopId: string, routeId?: string | null, opts?: LegOptionsOpts): FareQuote {
    return this.legOptions([{ fromStopId, toStopId, routeId: routeId ?? null, departureEpoch: null, arrivalEpoch: null }], {
      riderCategoryIds: opts?.riderCategoryIds ?? null,
    });
  }

  /**
   * Moves products not valid to enter or exit a restricted station that a leg boards or alights at
   * from the leg's options into match.notValidAtStations; returns one warning per leg and restriction.
   */
  private applyStationRestrictions(raw: RawLegInfo[], effective: EffectiveFareLeg[]): string[] {
    const warnings: string[] = [];
    for (const e of effective) {
      const m = e.match;
      if (!m) continue;
      const stops = e.legIndexes.flatMap((i) => [raw[i]!.input.fromStopId, raw[i]!.input.toStopId]);
      for (const res of this.stationRestrictions) {
        const stations = [...new Set(stops.map((s) => res.stationOf.get(s)).filter((s): s is string => s !== undefined))];
        if (!stations.length) continue;
        const valid = (o: ProductOption) => res.valid.some((t) => t(o.fareProductId));
        const blocked = [
          ...m.options.filter((o) => !valid(o)).map((o) => ({ o, withheld: false })),
          ...m.withheldOptions.filter((o) => !valid(o)).map((o) => ({ o, withheld: true })),
        ];
        if (!blocked.length) continue;
        m.options = m.options.filter(valid);
        m.withheldOptions = m.withheldOptions.filter(valid);
        m.notValidAtStations = [
          ...(m.notValidAtStations ?? []),
          ...blocked.map(({ o, withheld }) => ({
            fareProductId: o.fareProductId,
            name: o.name,
            riderCategoryId: o.riderCategoryId,
            withheld,
            stations,
          })),
        ];
        const names = [...new Set(blocked.filter((b) => !b.withheld).map((b) => b.o.name ?? b.o.fareProductId))];
        if (!names.length) continue;
        // The requirement text is long: it goes in the notes only, never on each refused title.
        const w =
          `${stations.join(" and ")}: ${names.join(", ")} ${names.length === 1 ? "is" : "are"} not valid to enter or exit ` +
          `${stations.length === 1 ? "this station" : "these stations"}. ${res.cfg.requirement}`;
        m.notes.unshift(w);
        if (!warnings.includes(w)) warnings.push(w);
      }
    }
    return warnings;
  }

  private joinable(a: RawLegInfo, b: RawLegInfo): boolean {
    if (!a.networkIds || !b.networkIds || a.networkIds.length === 0 || b.networkIds.length === 0) return false;
    return this.joinRules.some((j) => {
      if (!a.networkIds!.includes(j.fromNetworkId) || !b.networkIds!.includes(j.toNetworkId)) return false;
      if (j.fromStopId !== null && j.fromStopId !== a.input.toStopId) return false;
      if (j.toStopId !== null && j.toStopId !== b.input.fromStopId) return false;
      if (j.fromStopId === null && j.toStopId === null && this.matching.joinRequiresSameStop) {
        return a.input.toStopId === b.input.fromStopId;
      }
      return true;
    });
  }

  private joinedNetworks(group: RawLegInfo[]): string[] | null {
    let nets: string[] | null = group[0]!.networkIds;
    for (const g of group.slice(1)) {
      if (nets === null || g.networkIds === null) return null;
      nets = nets.filter((n) => g.networkIds!.includes(n));
    }
    return nets;
  }

  /**
   * The fare match of a joined group. "first-to-last" (spec): first origin → last destination.
   * "first-origin-max": the max zone count from the FIRST origin (first validation) to each joined
   * leg's destination, so an out-and-back or detour still counts its farthest point; that pair's
   * match prices the leg. A later boarding point that spans more zones is only reported in a note
   * (the data does not say how the operator prices it). zoneCount null with a pattern configured =
   * not determinable.
   */
  private mergedMatch(group: RawLegInfo[], declared: string[] | null): { match: LegMatch; zoneCount: number | null; determinable: boolean } {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const nets = this.joinedNetworks(group);
    const base = this.matchLeg(first.fromAreaIds, last.toAreaIds, nets, declared);
    if (group.length === 1 || !this.zoneRe || this.matching.joinedLegZoneSpan === "first-to-last") {
      return { match: base, zoneCount: base.zoneCount, determinable: true };
    }
    let best = base;
    let label: string | null = null;
    let tieBreak = false;
    for (const d of group) {
      if (d === last) continue;
      const m = this.matchLeg(first.fromAreaIds, d.toAreaIds, nets, declared);
      if (m.zoneCount === null) continue;
      const farther = best.zoneCount === null || m.zoneCount > best.zoneCount;
      // Same span, but the end-to-end pair only got its price from a special (higher-priority) rule
      // for that exact pair: the journey passes through another point, so use the zone-based match.
      const plainTie = !farther && m.zoneCount === best.zoneCount && best.suppressedByPriority.length > 0 && m.suppressedByPriority.length === 0;
      if (farther || plainTie) {
        best = m;
        label = `${first.input.fromStopId} → ${d.input.toStopId}`;
        tieBreak = plainTie;
      }
    }
    if (best.zoneCount === null) return { match: base, zoneCount: null, determinable: false };
    const notes = [...best.notes];
    if (label && tieBreak) {
      notes.push(
        `Priced over ${label} (${best.zoneCount} zones) from the first validation: the special rule for the end-to-end pair ` +
          `${first.input.fromStopId} → ${last.input.toStopId} is not applied because the journey passes through another point.`,
      );
    } else if (label) {
      notes.push(
        `The joined legs reach farther than their final destination: priced over ${label} (${best.zoneCount} zones), the farthest point from the first validation.`,
      );
    }
    // Later boarding points: report (never price) a wider span.
    let wider: { label: string; zones: number } | null = null;
    for (const o of group) {
      if (o === first) continue;
      for (const d of group.slice(group.indexOf(o))) {
        const z = this.matchLeg(o.fromAreaIds, d.toAreaIds, nets, null).zoneCount;
        if (z !== null && z > best.zoneCount && (!wider || z > wider.zones)) wider = { label: `${o.input.fromStopId} → ${d.input.toStopId}`, zones: z };
      }
    }
    if (wider) {
      notes.push(
        `From a later boarding point, ${wider.label} spans ${wider.zones} zones, more than the ${best.zoneCount} measured from the first validation. ` +
          `The fare data does not confirm how the operator prices that case; the price uses the first-validation measurement.`,
      );
    }
    return { match: { ...best, notes }, zoneCount: best.zoneCount, determinable: true };
  }

  /** Whether extending a join group with its last leg keeps it within the self-transfer window. */
  private joinWindowCheck(candidate: RawLegInfo[]): { ok: boolean; evaluation: TransferEvaluation | null } {
    if (!this.matching.joinsRespectTransferWindow) return { ok: true, evaluation: null };
    const first = candidate[0]!;
    const last = candidate[candidate.length - 1]!;
    const transfers = candidate.length - 1;
    const evBase = {
      kind: "join" as const,
      fromLegIndex: candidate[candidate.length - 2]!.index,
      toLegIndex: last.index,
      transfersInSequence: transfers,
    };
    const merged = this.mergedMatch(candidate, null);
    if (!merged.determinable && this.anySelfTransferWindow) {
      return {
        ok: false,
        evaluation: {
          ...evBase,
          fromLegGroupId: null,
          toLegGroupId: null,
          rule: null,
          elapsedSeconds: null,
          verdict: "new-fare-needed",
          detail: `The zone count of legs ${first.index}–${last.index} together cannot be determined, so their time window cannot be checked: they are priced as separate fares.`,
        },
      };
    }
    // The window of an n-zone journey: self-transfer rules of the matched groups AND of the n-zone
    // groups (special rules such as station-pair or municipal ones have no transfer rule of their own).
    const groupIds = new Set<string | null>(merged.match.legGroups.map((g) => g.legGroupId));
    if (merged.zoneCount !== null) for (const g of this.windowGroupsByZone.get(merged.zoneCount) ?? []) groupIds.add(g);
    let limiting: { rule: TransferRule; group: string | null } | null = null;
    for (const gid of groupIds) {
      const all = this.findTransferRules(gid, gid);
      const r = this.selectByTransferCount(all, transfers);
      if (all.length && !r) {
        return {
          ok: false,
          evaluation: {
            ...evBase,
            fromLegGroupId: gid,
            toLegGroupId: gid,
            rule: null,
            elapsedSeconds: null,
            verdict: "new-fare-needed",
            detail: `${transfers} transfers exceed the maximum allowed for ${gid}: new fare needed.`,
          },
        };
      }
      if (r && r.durationLimit !== null && (!limiting || r.durationLimit < limiting.rule.durationLimit!)) limiting = { rule: r, group: gid };
    }
    if (!limiting) {
      return {
        ok: true,
        evaluation: {
          ...evBase,
          fromLegGroupId: null,
          toLegGroupId: null,
          rule: null,
          elapsedSeconds: null,
          verdict: "same-journey",
          detail: `No fare_transfer_rules entry limits legs ${first.index}–${last.index} as one ${merged.zoneCount ?? "?"}-zone journey: joined without a time limit.`,
        },
      };
    }
    const r = limiting.rule;
    const el = this.elapsed(
      r.durationLimitType,
      { dep: first.input.departureEpoch, arr: first.input.arrivalEpoch },
      { dep: last.input.departureEpoch, arr: last.input.arrivalEpoch },
    );
    const base = {
      kind: "join" as const,
      fromLegIndex: candidate[candidate.length - 2]!.index,
      toLegIndex: last.index,
      fromLegGroupId: limiting.group,
      toLegGroupId: limiting.group,
      rule: {
        durationLimit: r.durationLimit,
        durationLimitType: r.durationLimitType,
        transferCount: r.transferCount,
        fareTransferType: r.fareTransferType,
        fareProductId: r.fareProductId,
      },
      elapsedSeconds: el,
      transfersInSequence: transfers,
    };
    if (el === null) {
      return {
        ok: true,
        evaluation: {
          ...base,
          verdict: "window-not-verified",
          detail: `Legs ${first.index}–${last.index} joined into one fare leg (${limiting.group}); the ${r.durationLimit} s window could not be checked because times were not given.`,
        },
      };
    }
    if (el <= r.durationLimit!) {
      return {
        ok: true,
        evaluation: {
          ...base,
          verdict: "same-journey",
          detail: `Leg ${last.index} starts ${el} s after the first validation, within the ${r.durationLimit} s window of ${limiting.group}: same journey.`,
        },
      };
    }
    return {
      ok: false,
      evaluation: {
        ...base,
        verdict: "new-fare-needed",
        detail: `Leg ${last.index} starts ${el} s after the first validation, beyond the ${r.durationLimit} s window of ${limiting.group}: new fare needed.`,
      },
    };
  }

  private makeEffective(
    index: number,
    group: RawLegInfo[],
    declared: string[] | null,
    unknownReason: (r: RawLegInfo) => string | null,
  ): EffectiveFareLeg {
    const first = group[0]!;
    const last = group[group.length - 1]!;
    const base = {
      index,
      legIndexes: group.map((g) => g.index),
      fromStopId: first.input.fromStopId,
      toStopId: last.input.toStopId,
      fromAreaIds: first.fromAreaIds,
      toAreaIds: last.toAreaIds,
      networkIds: this.joinedNetworks(group),
      departureEpoch: first.input.departureEpoch,
      arrivalEpoch: last.input.arrivalEpoch,
    };
    const reason = group.map(unknownReason).find((r) => r !== null) ?? null;
    if (reason) return { ...base, status: "unknown", reason, match: null };
    const merged = this.mergedMatch(group, declared);
    const match = merged.match;
    if (!merged.determinable) {
      return {
        ...base,
        status: "unknown",
        reason: "The zone count of the joined legs cannot be determined from the fare rules; the fare is unknown.",
        match,
      };
    }
    if (match.options.length === 0 && match.withheldOptions.length === 0) {
      return {
        ...base,
        status: "unknown",
        reason: `No fare_leg_rules entry matches ${base.fromStopId} → ${base.toStopId} on this route's network; the fare is unknown.`,
        match,
      };
    }
    if (match.options.length === 0) {
      return {
        ...base,
        status: "unknown",
        reason:
          `No general-public fare is published for this leg: the only fare products that cover it are for specific rider categories ` +
          `(${[...new Set(match.withheldOptions.map((o) => o.name ?? o.fareProductId))].join(", ")}), which apply only to eligible riders who say so. ` +
          `The fare is unknown (not free); this usually means the stops are outside the zones the fare data prices.`,
        match,
      };
    }
    return { ...base, status: "matched", reason: null, match };
  }

  private journeyTitleCosts(
    raw: RawLegInfo[],
    effective: EffectiveFareLeg[],
    transferInto: Array<Map<string, TransferEvaluation>>,
    declared: string[] | null,
    transfers: TransferEvaluation[],
  ): JourneyTitleCost[] {
    const joinUnverified = transfers.some((t) => t.kind === "join" && t.verdict === "window-not-verified");
    // Titles = (product name, rider category) seen on any leg.
    const titleKeys = new Map<string, { title: string; cat: string | null }>();
    const notValid = effective.flatMap((e) => e.match?.notValidAtStations ?? []).filter((b) => !b.withheld);
    for (const o of [...effective.flatMap((e) => e.match?.options ?? []), ...notValid]) {
      const title = o.name ?? o.fareProductId;
      titleKeys.set(`${title}|${o.riderCategoryId}`, { title, cat: o.riderCategoryId });
    }
    const rawMatchCache = new Map<number, LegMatch | null>();
    const rawMatch = (r: RawLegInfo): LegMatch | null => {
      if (!rawMatchCache.has(r.index)) {
        rawMatchCache.set(
          r.index,
          r.fromAreaIds.length && r.toAreaIds.length ? this.matchLeg(r.fromAreaIds, r.toAreaIds, r.networkIds, declared) : null,
        );
      }
      return rawMatchCache.get(r.index)!;
    };
    const pick = (m: LegMatch | null, title: string, cat: string | null): ProductOption | null => {
      const c = (m?.options ?? []).filter((o) => (o.name ?? o.fareProductId) === title && o.riderCategoryId === cat);
      c.sort((a, b) => a.amountCents - b.amountCents || Number(a.networkAssumed) - Number(b.networkAssumed));
      return c[0] ?? null;
    };

    const out: JourneyTitleCost[] = [];
    for (const { title, cat } of titleKeys.values()) {
      const blockedAll = notValid.filter((b) => (b.name ?? b.fareProductId) === title && b.riderCategoryId === cat);
      const blocked = blockedAll[0];
      if (blocked) {
        const where = [...new Set(blockedAll.flatMap((b) => b.stations))].join(" and ");
        out.push({
          title,
          riderCategoryId: cat,
          kind: this.semanticsFor(blocked.fareProductId)?.kind ?? null,
          networkAssumed: false,
          productIds: [...new Set(blockedAll.map((b) => b.fareProductId))],
          status: "not-valid",
          cost: null,
          description: `${title}: not valid at ${where}`,
          reason: `${title} is not valid to enter or exit ${where}; the notes say what to use instead`,
        });
        continue;
      }
      const unknownLeg = effective.find((e) => e.status === "unknown");
      const perLeg = effective.map((e) => pick(e.match, title, cat));
      const firstOpt = perLeg.find((o) => o !== null)!;
      const sem = firstOpt.semantics;
      const currency = firstOpt.currency;
      const assumedNet = perLeg.find((o) => o?.networkAssumed)?.networkId ?? null;
      const base = { title, riderCategoryId: cat, kind: sem?.kind ?? null, networkAssumed: assumedNet !== null };
      const assumption = assumedNet ? ` — assumes the route is in network ${assumedNet} (route not given)` : "";
      if (unknownLeg) {
        out.push({ ...base, productIds: [], status: "unknown", cost: null, description: `${title}: fare unknown`, reason: unknownLeg.reason });
        continue;
      }
      if (!sem) {
        out.push({
          ...base,
          productIds: [...new Set(perLeg.filter((o) => o).map((o) => o!.fareProductId))],
          status: "unknown",
          cost: null,
          description: `${title}: usage terms not configured`,
          reason: `No ProductSemantics configured for ${firstOpt.fareProductId}; journeys per title and validity are not in GTFS-Fares v2.`,
        });
        continue;
      }

      if (sem.kind === "single" && this.matching.singleTicketsPerVehicleLeg) {
        const per = raw.map((r) => pick(rawMatch(r), title, cat));
        const missing = per.findIndex((o) => o === null);
        if (missing >= 0) {
          out.push({ ...base, productIds: [], status: "not-valid", cost: null, description: `${title}: not valid for leg ${missing}`, reason: `No ${title} product matches leg ${missing}.` });
          continue;
        }
        const total = per.reduce((s, o) => s + o!.amountCents, 0);
        const ids = per.map((o) => o!.fareProductId);
        const singleAssumed = per.find((o) => o!.networkAssumed)?.networkId ?? null;
        out.push({
          ...base,
          networkAssumed: singleAssumed !== null,
          productIds: [...new Set(ids)],
          status: "priced",
          cost: money(ratio(total), currency),
          description:
            per.length === 1
              ? `single ticket ${ids[0]} ${formatCents(total, currency)}`
              : `${per.length} single tickets (${per.map((o) => `${o!.fareProductId} ${formatCents(o!.amountCents, currency)}`).join(" + ")}) = ${formatCents(total, currency)} — single tickets are not integrated, one per vehicle`,
          reason: null,
        });
        continue;
      }

      const missing = perLeg.findIndex((o) => o === null);
      if (missing >= 0) {
        out.push({
          ...base,
          productIds: [...new Set(perLeg.filter((o) => o).map((o) => o!.fareProductId))],
          status: "not-valid",
          cost: null,
          description: `${title}: not valid for fare leg ${missing}`,
          reason: `No ${title} product matches fare leg ${missing}.`,
        });
        continue;
      }
      const opts = perLeg as ProductOption[];
      const ids = [...new Set(opts.map((o) => o.fareProductId))];

      if (sem.kind === "period-pass" || sem.kind === "day-pass") {
        const what = opts.map((o) => `${o.fareProductId} ${formatCents(o.amountCents, o.currency)}`);
        out.push({
          ...base,
          productIds: ids,
          status: "covered-by-pass",
          cost: money(ratio(0), currency),
          description: `${title}: covered by pass (${[...new Set(what)].join(", ")}${sem.validityDays ? ` / ${sem.validityDays} day${sem.validityDays === 1 ? "" : "s"}` : ""})${assumption}`,
          reason: null,
        });
        continue;
      }

      // multi-trip or single-per-fare-leg: one journey per effective leg, unless reached by a transfer.
      if (sem.trips === null || sem.trips <= 0) {
        out.push({ ...base, productIds: ids, status: "unknown", cost: null, description: `${title}: journeys per title not configured`, reason: `ProductSemantics for ${ids[0]} has no trip count.` });
        continue;
      }
      let total: CentsRatio = ratio(0);
      const parts: string[] = [];
      let unverified = joinUnverified && effective.some((e) => e.legIndexes.length > 1);
      let unpricedTransfer: string | null = null;
      opts.forEach((o, k) => {
        const prev = k > 0 ? opts[k - 1]! : null;
        const ev = prev ? transferInto[k]?.get(`${prev.legGroupId}|${o.legGroupId}`) : undefined;
        if (ev && ev.verdict !== "new-fare-needed" && ev.rule) {
          if (ev.verdict === "window-not-verified") unverified = true;
          const tp = ev.rule.fareProductId ? (this.productsById.get(ev.rule.fareProductId)?.[0]?.amountCents ?? null) : 0;
          if (tp === null) {
            unpricedTransfer = ev.rule.fareProductId;
            return;
          }
          let legCost = ratio(tp);
          if (ev.rule.fareTransferType === 1) legCost = add(legCost, ratio(o.amountCents, sem.trips!));
          // Type 2 (transfer product replaces both legs) is approximated by charging the transfer product only.
          total = add(total, legCost);
          parts.push(`leg ${k}: transfer within the window${tp ? ` (+${formatCents(tp, o.currency)})` : ", no extra journey"}`);
          return;
        }
        const c = ratio(o.amountCents, sem.trips!);
        total = add(total, c);
        parts.push(
          `${o.fareProductId}: uses 1 of ${sem.trips} journeys = ${money(c, o.currency).display}`,
        );
      });
      if (unpricedTransfer !== null) {
        out.push({
          ...base,
          productIds: ids,
          status: "unknown",
          cost: null,
          description: `${title}: fare unknown`,
          reason: `The transfer rule charges fare product ${unpricedTransfer}, which has no price in fare_products.`,
        });
        continue;
      }
      const totalM = money(total, currency);
      out.push({
        ...base,
        productIds: ids,
        status: "priced",
        cost: totalM,
        description:
          (opts.length === 1 ? `${title} ${parts[0]}` : `${title}: ${parts.join("; ")} — total ${totalM.display}`) + assumption,
        reason: unverified ? "Assumes the transfers happen within the time window (times were not given)." : null,
      });
    }
    out.sort((a, b) => (a.cost?.exact && b.cost?.exact ? a.cost.exact.num * b.cost.exact.den - b.cost.exact.num * a.cost.exact.den : a.cost ? -1 : b.cost ? 1 : 0));
    return out;
  }
}

/** Monthly cost helper reused by recommend.ts: price × k / d as an exact ratio. */
export function scaled(cents: number, k: number, d = 1): CentsRatio {
  return mul(ratio(cents), k, d);
}
