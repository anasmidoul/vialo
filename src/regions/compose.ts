/**
 * A region is a composition of network modules (docs/spain.md): each module owns its feeds, operators,
 * credits, vocabulary and notes; the region owns what is shared (id, clock, planner, languages, coverage
 * baseline). composeRegion merges them and refuses anything ambiguous: two modules may not define the same
 * feed, operator or credit id, the same vocabulary fold differently, or both a fare system.
 */
import type {
  FareRegionConfig,
  OperatorConfig,
  PlaceCatalogueConfig,
  PlannerConfig,
  RealtimeCoverageBaseline,
  RealtimeFeedConfig,
  RegionConfig,
  SourceAttribution,
  StaticFeedConfig,
  StopNameVocabulary,
  TrainsConfig,
} from "../config/types.js";

export interface NetworkModule {
  id: string;
  staticFeeds?: StaticFeedConfig[];
  realtimeFeeds?: RealtimeFeedConfig[];
  operators?: OperatorConfig[];
  attribution?: SourceAttribution[];
  stopNameVocabulary?: StopNameVocabulary;
  fares?: FareRegionConfig;
  fareUnavailable?: { code: string; reason: string };
  coverageNotes?: string[];
  journeyNotes?: RegionConfig["journeyNotes"];
  placeCatalogue?: PlaceCatalogueConfig;
  placeAliases?: Record<string, string>;
  trains?: TrainsConfig;
  /** Appended to the region planner's transferBuffers. */
  transferBuffers?: NonNullable<PlannerConfig["transferBuffers"]>;
}

export interface RegionBase {
  id: string;
  name: string;
  timezone: string;
  bbox: [number, number, number, number];
  languages?: string[];
  planner: PlannerConfig;
  realtimeCoverageBaseline?: RealtimeCoverageBaseline | null;
  /**
   * The region's own stop-name vocabulary, used instead of merging the modules' (a region spanning several
   * languages whose module vocabularies fold the same abbreviation differently, e.g. "pl" → placa / plaza).
   */
  stopNameVocabulary?: StopNameVocabulary;
  operatorLanguages?: RegionConfig["operatorLanguages"];
  fareUnavailableByOperator?: RegionConfig["fareUnavailableByOperator"];
  /**
   * Ids listed here come first, in this order; the rest keep module order. Answers list operators,
   * feeds and credits in config order, so a composition can keep an existing region's order exactly.
   */
  order?: { staticFeeds?: string[]; realtimeFeeds?: string[]; operators?: string[]; attribution?: string[] };
}

function ordered<T extends { id: string }>(items: T[], first: string[] | undefined): T[] {
  if (!first?.length) return items;
  const rank = new Map(first.map((id, i) => [id, i]));
  return items
    .map((x, i) => ({ x, i }))
    .sort((a, b) => (rank.get(a.x.id) ?? first.length + a.i) - (rank.get(b.x.id) ?? first.length + b.i))
    .map(({ x }) => x);
}

function unique<T extends { id: string }>(what: string, items: Array<{ module: string; item: T }>, errors: string[]): T[] {
  const seen = new Map<string, string>();
  for (const { module, item } of items) {
    const prev = seen.get(item.id);
    if (prev !== undefined) errors.push(`${what} '${item.id}' is defined by both module '${prev}' and module '${module}'`);
    else seen.set(item.id, module);
  }
  return items.map((x) => x.item);
}

function single<K extends keyof NetworkModule>(key: K, modules: NetworkModule[], errors: string[]): NetworkModule[K] | undefined {
  const owners = modules.filter((m) => m[key] !== undefined);
  if (owners.length > 1) errors.push(`${String(key)} is defined by several modules (${owners.map((m) => m.id).join(", ")}); a region has one`);
  return owners[0]?.[key];
}

function mergeVocabulary(modules: NetworkModule[], errors: string[]): StopNameVocabulary | undefined {
  const owners = modules.filter((m) => m.stopNameVocabulary);
  if (owners.length === 0) return undefined;
  if (owners.length === 1) return owners[0]!.stopNameVocabulary;
  const folds: Record<string, string> = {};
  const from: Record<string, string> = {};
  const generic: string[] = [];
  for (const m of owners) {
    for (const [k, v] of Object.entries(m.stopNameVocabulary!.folds)) {
      if (k in folds && folds[k] !== v) errors.push(`vocabulary fold '${k}' is '${folds[k]}' in module '${from[k]}' and '${v}' in module '${m.id}'`);
      else {
        folds[k] = v;
        from[k] ??= m.id;
      }
    }
    for (const t of m.stopNameVocabulary!.genericTokens) if (!generic.includes(t)) generic.push(t);
  }
  return { folds, genericTokens: generic };
}

/**
 * A credit that several modules give with the same wording (e.g. MITRAMS, for ATM's and the NAP's files) is one
 * credit naming all their feeds and operators: kept at its first module, dropped from the later ones. A different
 * wording under the same id is still refused.
 */
function mergeCredits(modules: NetworkModule[], own: SourceAttribution[] | undefined): SourceAttribution[] | undefined {
  return own?.flatMap((a) => {
    const same = modules.flatMap((m) => m.attribution ?? []).filter((b) => b.id === a.id && b.text === a.text && b.url === a.url);
    if (same.length < 2) return [a];
    if (same[0] !== a) return [];
    const union = (pick: (b: SourceAttribution) => string[]) => [...new Set(same.flatMap(pick))];
    return [{ ...a, staticFeedIds: union((b) => b.staticFeedIds), realtimeOperatorIds: union((b) => b.realtimeOperatorIds) }];
  });
}

/** The region made of `modules`; throws one error listing every ambiguity. */
export function composeRegion(base: RegionBase, modules: NetworkModule[]): RegionConfig {
  const errors: string[] = [];
  unique("module", modules.map((m) => ({ module: m.id, item: { id: m.id } })), errors);
  const collect = <T extends { id: string }>(what: string, pick: (m: NetworkModule) => T[] | undefined) =>
    unique(what, modules.flatMap((m) => (pick(m) ?? []).map((item) => ({ module: m.id, item }))), errors);
  const staticFeeds = collect("static feed", (m) => m.staticFeeds);
  const realtimeFeeds = collect("real-time feed", (m) => m.realtimeFeeds);
  const operators = collect("operator", (m) => m.operators);
  const attribution = collect("credit", (m) => mergeCredits(modules, m.attribution));
  const vocabulary = base.stopNameVocabulary ?? mergeVocabulary(modules, errors);
  const fares = single("fares", modules, errors);
  const fareUnavailable = single("fareUnavailable", modules, errors);
  const placeCatalogue = single("placeCatalogue", modules, errors);
  const trainsModules = modules.filter((m) => m.trains);
  if (trainsModules.length > 1) errors.push(`trains is defined by several modules (${trainsModules.map((m) => m.id).join(", ")}); a region has one`);
  const aliases: Record<string, string> = {};
  for (const m of modules) {
    for (const [k, v] of Object.entries(m.placeAliases ?? {})) {
      if (k in aliases && aliases[k] !== v) errors.push(`place alias '${k}' is '${aliases[k]}' and '${v}' (module '${m.id}')`);
      aliases[k] = v;
    }
  }
  if (errors.length) throw new Error(`Cannot compose region '${base.id}':\n- ${errors.join("\n- ")}`);

  const buffers = [...(base.planner.transferBuffers ?? []), ...modules.flatMap((m) => m.transferBuffers ?? [])];
  const coverageNotes = modules.flatMap((m) => m.coverageNotes ?? []);
  const journeyNotes = modules.flatMap((m) => m.journeyNotes ?? []);
  return {
    id: base.id,
    name: base.name,
    timezone: base.timezone,
    bbox: base.bbox,
    ...(base.languages ? { languages: base.languages } : {}),
    ...(base.operatorLanguages ? { operatorLanguages: base.operatorLanguages } : {}),
    ...(vocabulary ? { stopNameVocabulary: vocabulary } : {}),
    staticFeeds: ordered(staticFeeds, base.order?.staticFeeds),
    realtimeFeeds: ordered(realtimeFeeds, base.order?.realtimeFeeds),
    operators: ordered(operators, base.order?.operators),
    fares: fares ?? null,
    planner: buffers.length ? { ...base.planner, transferBuffers: buffers } : base.planner,
    ...(base.realtimeCoverageBaseline !== undefined ? { realtimeCoverageBaseline: base.realtimeCoverageBaseline } : {}),
    ...(coverageNotes.length ? { coverageNotes } : {}),
    ...(attribution.length ? { attribution: ordered(attribution, base.order?.attribution) } : {}),
    ...(placeCatalogue ? { placeCatalogue } : {}),
    ...(Object.keys(aliases).length ? { placeAliases: aliases } : {}),
    ...(trainsModules[0]?.trains ? { trains: trainsModules[0].trains } : {}),
    ...(journeyNotes.length ? { journeyNotes } : {}),
    ...(fareUnavailable ? { fareUnavailable } : {}),
    ...(base.fareUnavailableByOperator ? { fareUnavailableByOperator: base.fareUnavailableByOperator } : {}),
  };
}
