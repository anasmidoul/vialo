/**
 * Region configuration — the seam that keeps region specifics out of the core.
 *
 * Adding a region = adding a RegionConfig (plus, optionally, an operator real-time adapter
 * if its feed format is new). Nothing in src/store, src/fares, src/journey, src/realtime
 * (except adapters) may reference a specific region, operator or product id.
 */

/** How to authenticate to a source. Secrets are ALWAYS read from environment variables. */
export type AuthConfig =
  | { kind: "none" }
  /** Values appended as query parameters, e.g. TMB `app_id`/`app_key`. */
  | { kind: "query"; params: Array<{ name: string; envVar: string }> }
  /** Value sent as an HTTP header. */
  | { kind: "header"; header: string; envVar: string; prefix?: string }
  /**
   * Credentials the feed's adapter exchanges for a session token (e.g. a login endpoint), never sent to data
   * endpoints as such. Any one complete set is enough (first complete set wins); `optional` values are added
   * when present. Real-time feeds only: a static source with this kind is not fetched.
   */
  | { kind: "login"; sets: Array<Array<{ name: string; envVar: string }>>; optional?: Array<{ name: string; envVar: string }> };

/** Where a static GTFS bundle comes from. */
export type StaticSource =
  | { kind: "url"; url: string; auth: AuthConfig }
  /** A local zip or extracted directory, path read from env var (lets users point at a NAP download). */
  | { kind: "local-env"; envVar: string };

export interface StaticFeedConfig {
  id: string;
  description: string;
  /** Ordered list of sources; ingestion uses the first that works. */
  sources: StaticSource[];
  /**
   * Prefix applied to every id in this feed (stop, trip, route, service, agency, shape, area...).
   * null = ids are already globally unique (e.g. ATM's operator-prefixed ids).
   */
  idPrefix: string | null;
  /** Trim whitespace in headers and values (Renfe pads fields with spaces). */
  trimFields: boolean;
  /** Keep only routes whose (un-prefixed) route_id matches this regex; null = all. */
  includeRouteIdPattern: string | null;
  /** Drop all trips/routes of these (as-ingested, i.e. prefixed) agency ids; their stops are kept. */
  excludeAgencyIds: string[];
  /**
   * Trips calling at a stop whose stops.txt stop_timezone is one of these are not loaded, nor are the stops only they
   * use: their times are local to another time zone than the region's, and Vialo reads every time in the region's
   * (e.g. ALSA's Canary Islands lines, Atlantic/Canary, in a Europe/Madrid region). Counted in tripsFiltered, with a
   * warning. Absent: every trip is loaded.
   */
  excludeStopTimezones?: string[];
  /** Ingest GTFS-Fares v2 tables from this feed. */
  hasFares: boolean;
  /** Human-readable reason for include/exclude rules (surfaced in coverage reports). */
  filterRationale: string | null;
  /**
   * What to do with frequencies.txt. "expand" (default): each template trip becomes concrete trips
   * every headway_secs. "ignore": frequency rows are not expanded and every trip keeps its own
   * stop_times as one concrete trip; the ignored rows are counted (frequencyRowsIgnored) and reported
   * as a warning with filterRationale. For feeds whose trips already list every run and whose
   * frequencies.txt only describes the headway band they belong to.
   */
  frequencies?: "expand" | "ignore";
  /**
   * "exact" (default): stop times are the timetable. "headway-band": the operator runs the service by
   * frequency and the published times are nominal; answers say so (nominalTime) and never present
   * them as exact. Read from the config when answering (not stored), so it needs no re-ingest.
   */
  scheduleKind?: "exact" | "headway-band";
  /**
   * "expose": resolve_stop lists the entrances (location_type 2) this feed publishes under a station, and this feed's
   * wheelchair_boarding values, as static data. Default: not shown (a feed's accessibility codes are shown only when
   * the region has checked what they mean). Read when answering; no re-ingest.
   */
  stopAccess?: "expose";
  /**
   * Regex with ONE capture group read from the (un-prefixed) trip_id when trips.txt has no
   * trip_short_name: the public trip number (e.g. a train number embedded in the id). Absent = none.
   */
  tripShortNamePattern?: string | null;
  /**
   * trips.txt trip_short_name is the public trip number (e.g. a train number) and is stored as such.
   * Default: not read (many feeds put a destination or a line label there, not a number).
   */
  tripShortNameIsNumber?: boolean;
  /**
   * The feed is part of the national layer (PlannerConfig.areas): a long-distance search reads all of its services
   * over the whole arrival horizon, whatever area they serve. Absent: its services are read by area only.
   */
  nationalLayer?: boolean;
  /**
   * Namespace of this feed's stop ids when it differs from idPrefix (trips, routes, services keep idPrefix).
   * Feeds that publish the same stations under the same codes share one stop namespace, so a station is one
   * stop (e.g. Renfe's long-distance and Cercanías files both under ROD_). Default: idPrefix.
   */
  stopIdPrefix?: string;
  /**
   * The feed carries numbered trains that another feed of the same `group` may also carry (e.g. Renfe's
   * long-distance and Cercanías files both list a regional that runs as a Cercanías line on part of its
   * route). Ingestion pairs trips of different feeds of one group that share at least two stop events
   * (same stop, same scheduled departure) as one physical train ("twins"); the feed with the lower `rank`
   * is the preferred representation where both serve a stop. Feeds of equal rank are not compared.
   */
  trainIdentity?: { group: string; rank: number };
  /**
   * The feed republishes services that feeds loaded before it also publish (e.g. a national coach operator's file and a
   * regional consortium's, for the lines it runs there). A trip of this feed is not loaded when other trips verifiably
   * are the same bus: bus or coach routes (route_type 3, 200–299, 700–799) of the same line (`lineLabel`, a regex with
   * one group read from this feed's route_short_name, compared with the other feed's route_short_name: first word,
   * case-insensitive, an "L"/"L-" before a digit ignored), leaving the trip's first stop within 2 min, calling at every
   * stop of the trip in the same order (each within 150 m, times within 10 min), letting riders board and alight
   * wherever this trip does, and running on every day this trip runs from the day before ingestion on. Anything less (a
   * stop, a day, a boarding or a time the others lack) loads the trip whole. Counted in tripsFiltered, with a warning.
   * Applied wherever the trip runs, never by area. `labelAliases` maps a label as read by `lineLabel` (exact text) to
   * the label the other feed gives the same line, for a line the two publishers number differently; the rest of the
   * rule still applies to every trip. Each entry is checked against both files first (docs/operators/ouigo-alsa.md).
   */
  duplicateTrips?: { lineLabel: string; labelAliases?: Record<string, string> };
  /**
   * The feed may be missing (e.g. its only source needs a credential this deployment lacks): when no
   * source is usable, ingestion skips it and records why in the store meta instead of failing.
   */
  optional?: boolean;
  /**
   * A bundle whose calendar ends before the ingest day is not loaded (an expired timetable must not
   * be presented as current); the store meta records the skip and the calendar's last date.
   */
  skipIfExpired?: boolean;
}

export type RealtimeFeedKind = "trip-updates" | "alerts" | "vehicle-positions" | "stop-arrivals";

export type RealtimeTransport =
  /** Plain URL returning GTFS-RT protobuf. */
  | { kind: "gtfs-rt-url"; url: string }
  /** Opendatasoft dataset whose current file URL must be resolved via the records API (hash URLs change). */
  | { kind: "opendatasoft-file"; portal: string; dataset: string }
  /** Operator-specific REST API handled by a named adapter. */
  | { kind: "rest"; baseUrl: string }
  /** Endpoint not (yet) verified; the adapter must report no-data with this reason. */
  | { kind: "unverified"; note: string };

export interface RealtimeFeedConfig {
  id: string;
  operatorId: string;
  kind: RealtimeFeedKind;
  /** Adapter name registered in src/realtime/adapters/index.ts. */
  adapter: string;
  transport: RealtimeTransport;
  auth: AuthConfig;
  /** Cache TTL, matched to the feed's observed cadence. With updateIntervalSeconds, the longest a payload is kept. */
  ttlSeconds: number;
  /**
   * How often the source publishes a new version (seconds, measured). When set, a cached payload expires when the
   * next version is due (feed timestamp + interval + a publication margin) instead of a fixed TTL after the fetch,
   * so an answer is not served from a version the source has already replaced. Absent: plain ttlSeconds.
   */
  updateIntervalSeconds?: number;
  /** A payload whose feed timestamp is older than this is reported as stale (scheduled-only). */
  staleAfterSeconds: number;
  /** Source label shown in provenance. */
  sourceLabel: string;
  /**
   * Regex with ONE capture group extracting an informal platform hint from vehicle labels
   * (operator-specific, non-standard; e.g. Renfe "PLATF.(6)"). null/absent = no hint parsed.
   */
  vehicleLabelPlatformPattern?: string | null;
  /** File-name prefix of recorded snapshots of this feed, used by real-time replay mode. */
  replayFilePrefix?: string | null;
  /** Set only by replay mode: data comes from recorded snapshots, not the live source. */
  replayActive?: boolean;
  /**
   * How the feed encodes alert text. "html-entities": the publisher escapes text as HTML entities
   * (e.g. "&agrave;", "&#39;"); they are decoded once to plain text. Absent/"plain" = used as is.
   */
  alertTextEncoding?: "plain" | "html-entities";
  /**
   * Static stops this feed covers, by stop-id prefix (e.g. one stop-arrivals feed for an operator's
   * metro platforms, another for its bus stops). Stop-code lookups of the feed only consider these
   * stops, and a stop-level request for a static stop goes to the operator's feed whose prefixes
   * match it. Absent = every stop of the operator.
   */
  stopIdPrefixes?: string[];
  /**
   * Structured (non-GTFS-RT) alert feeds: how each selector scope named by the adapter maps onto
   * static ids — lines join on route short_name among routes with these id prefixes, stops on
   * stop_code among stops with these id prefixes.
   */
  entityScopes?: Record<
    string,
    {
      routeIdPrefixes: string[];
      stopIdPrefixes: string[];
      /**
       * When a station code is not a static stop_code, accept the one stop (within the prefixes) whose
       * name equals the published name exactly (accents/case folded) AND that the resolved line serves.
       * Only for sources whose codes are known to follow another scheme; otherwise the entity stays unresolved.
       */
      nameAndLineFallback?: boolean;
      /**
       * Stop-code registry shared with other id namespaces (e.g. a metropolitan registry used by two
       * bus operators): when a code is not a stop_code of `stopIdPrefixes`, accept the one stop within
       * these prefixes that has the SAME stop_code AND the same published name (accents/case folded).
       * Only for registries measured to be shared; a code or name mismatch stays unresolved.
       */
      sharedCodeFallback?: { stopIdPrefixes: string[] };
    }
  >;
  /**
   * Short label for one of several feeds of the same kind of an operator (e.g. "metro", "bus"), used
   * in answers to tell them apart ("TMB — metro alerts"). Absent for an operator's only feed.
   */
  scopeLabel?: string;
  /**
   * "feed-timestamp" (default): freshness comes from the source's own timestamp; a payload without
   * one is not used as live. "fetch-time": an on-demand API whose answer IS the source's current
   * state and which publishes no data timestamp; age is counted from the fetch and the answer says so.
   */
  freshness?: "feed-timestamp" | "fetch-time";
}

/** How real-time ids of an operator map onto static ids. Documented and measured per operator (M1). */
export interface ResolutionConfig {
  /** Static trip id = tripIdPrefix + rt trip_id; null = trips unresolvable. */
  tripIdPrefix: string | null;
  /** Static stop id = stopIdPrefix + rt stop_id; null = stops unresolvable. */
  stopIdPrefix: string | null;
  /** Real-time stop keys are user-facing stop codes (static stop_code), not stop ids. */
  stopMatchByCode: boolean;
  /** "delay-field": StopTimeEvent.delay is authoritative. "absolute-times": delay = predicted - scheduled. */
  delaySemantics: "delay-field" | "absolute-times";
  /** Short human description of the strategy (shown in coverage reports). */
  strategy: string;
  /** Static route id = routeIdPrefix + rt route_id (alerts' informed entities); null/absent = routes unresolvable. */
  routeIdPrefix?: string | null;
  /**
   * Region scope for national / multi-region feeds. Entities outside it are dropped BEFORE resolution
   * and counted as out-of-scope (they are not resolution failures). null/absent = everything in scope.
   */
  rtScope?: {
    /** Regex an RT trip_id must match to be in scope; null = all trips. */
    tripIdPattern: string | null;
    /** Regex an RT route_id must match to be in scope; null = all routes. */
    routeIdPattern: string | null;
    /**
     * A stop-only selector (no trip/route) whose stop is absent from the store counts as out of scope.
     * Only sound when the store holds every in-region stop of the operator.
     */
    stopOnlyOutsideStoreIsOutOfScope: boolean;
  } | null;
  /**
   * Minimum per-snapshot resolution rate (0..1). Below it a snapshot degrades to scheduled-only with
   * reason "low-resolution-rate" (guards against silent id-scheme changes, e.g. FGC republishes).
   * Absent = 0.9.
   */
  minResolutionRate?: number;
  /** Minimum stop-time-update match rate (0..1) per snapshot; absent = minResolutionRate. */
  minStopTimeUpdateMatchRate?: number;
  /**
   * RT trip ids that embed a date the static file changes every day (Renfe AV/LD: train number + variant digit +
   * calendar period start, `0019212026-12-16`), so a store stops matching once the operator publishes its next
   * file. `pattern` (regex on the RT trip id): group 1 = the part that stays, group 2 = the train number
   * (trip_short_name). An id not in the store is matched to the trip of the same group 1 that runs that service
   * day, while the static file is at most `maxFileAgeHours` old (feed Last-Modified, else ingest time); older, it is
   * not matched ("static-file-too-old"). A timetable changed in the newer file keeps the store's times until rebuilt.
   */
  datedTripId?: { pattern: string; maxFileAgeHours: number };
}

export interface OperatorConfig {
  id: string;
  name: string;
  /** Static id prefixes owned by this operator (stop/trip/route ids start with one of these). */
  staticIdPrefixes: string[];
  /**
   * Static agency ids (as ingested) owned by this operator. When set, a route is attributed through
   * its agency_id first; id prefixes are the fallback (needed when feeds are not namespaced).
   */
  agencyIds?: string[];
  /** Ids of real-time feeds for this operator (empty = static only). */
  realtimeFeedIds: string[];
  resolution: ResolutionConfig | null;
  /** Where riders buy titles (we never sell). */
  purchaseChannel: { label: string; url: string } | null;
  /** Statement shown when the operator has no live data at all. */
  noRealtimeReason: string | null;
  /**
   * lines_at_stop lists this operator's routes that share a mode and short name as ONE line (its routeIds, every
   * destination). For feeds whose routes are origin–destination pairs of one product, not lines (Renfe AV/LD: one
   * "AVE" route per pair of stations), or service patterns of one line (Renfe Rodalies: 8 "R2" routes at Sants).
   * Routes with another short name stay separate.
   */
  groupLinesByShortName?: boolean;
}

/** Usage semantics of a fare product — NOT part of GTFS-Fares v2, so it is region configuration. */
export interface ProductSemantics {
  /** Matches fare_product_id; plain string = exact, /regex/ = pattern. */
  productIdPattern: string;
  kind: "single" | "multi-trip" | "period-pass" | "day-pass";
  /** Journeys included (multi-trip), null if unlimited. */
  trips: number | null;
  /** Validity in days (period/day passes, or multi-trip validity window), null if none. */
  validityDays: number | null;
  /** Number of people the title covers simultaneously (group titles), 1 otherwise. */
  persons: number;
  /** Personal/nominative title (cannot be shared). */
  personal: boolean;
  /**
   * Eligibility needs ALL of these rider categories (the feed's rider_category_id is one of them).
   * GTFS-Fares v2 gives each fare_products row one rider_category_id, so a title restricted to
   * e.g. "under 30 AND large-family member" cannot be expressed in the feed. Omitted = only the
   * feed's category.
   */
  requiresAllRiderCategories?: string[];
  /**
   * Several people may use the title at once (group/family titles). Costs are still computed for
   * one rider and labelled as such.
   */
  multipersonal?: boolean;
  notes: string;
  sourceUrl: string;
}

/**
 * A rider eligibility that the region's fare feed cannot express (e.g. "special-category large
 * family"), referenced from ProductSemantics.requiresAllRiderCategories. Declared by the rider like
 * a feed rider category.
 */
export interface ExtraEligibilityCategory {
  riderCategoryId: string;
  riderCategoryName: string;
  eligibilityUrl: string | null;
  /** Why this is not in the feed. */
  reason: string;
}

export interface StationTitleRestriction {
  /** Each station with every stop id a leg may board or alight at (station, platforms, entrances). */
  stations: Array<{ name: string; stopIds: string[] }>;
  /** Product ids valid to enter or exit these stations (ProductSemantics pattern syntax); every other product is not. */
  validProductIdPatterns: string[];
  /** What a rider needs instead, appended to the warning. Never a price unless it is in the fare feed. */
  requirement: string;
  sourceUrls: string[];
}

export interface NonIntegratedRoute {
  /** ProductSemantics pattern syntax: plain string = exact, /regex/ = pattern. */
  routeIdPattern: string;
  name: string;
  /** Rider-facing reason the leg is not priced. */
  reason: string;
  sourceUrl: string;
}

export interface FareRegionConfig {
  /** Static feed carrying the GTFS-Fares v2 tables. */
  feedId: string;
  products: ProductSemantics[];
  /** Days per "month" used for monthly-equivalent cost of period passes. */
  daysPerMonth: number;
  /** Product ids excluded from recommendation (e.g. group titles when travelling alone) with reasons. */
  notes: string[];
  /** Explicit out-of-scope fares statement. */
  outOfScope: string[];
  /** Eligibility categories not encoded in the fare feed. */
  extraEligibilityCategories?: ExtraEligibilityCategory[];
  /**
   * Stations where only some titles are valid to enter or exit (e.g. airport metro stations with
   * their own ticket). GTFS-Fares v2 areas price zones; they cannot say a title is refused at one
   * station of a zone. See docs/fares.md.
   */
  stationTitleRestrictions?: StationTitleRestriction[];
  /**
   * Routes the fare feed lists in a fare network although the network's titles are not valid on
   * them (e.g. a private airport express). Their legs get an unknown fare with the reason.
   */
  nonIntegratedRoutes?: NonIntegratedRoute[];
  /**
   * How to resolve the places where GTFS-Fares v2 is ambiguous or where the region's feed departs
   * from a strict reading. Omitted = strict spec defaults (see FARE_MATCHING_DEFAULTS in
   * src/fares/engine.ts). Each choice is justified per region in docs/fares.md.
   */
  matching?: Partial<FareMatchingConfig>;
}

/** Interpretation switches for the GTFS-Fares v2 engine. See docs/fares.md. */
export interface FareMatchingConfig {
  /**
   * Meaning of an empty fare_leg_rules.network_id / from_area_id / to_area_id.
   * "auto" (spec): wildcard ("does not affect matching") when the file has a rule_priority column
   * (detected as: any rule has a non-null rulePriority), otherwise "exclusive".
   * "wildcard": always matches any value. "exclusive": matches only when no rule matches the value explicitly.
   */
  emptyFieldSemantics: "auto" | "wildcard" | "exclusive";
  /**
   * Which matching rules compete under rule_priority.
   * "global" (strict spec): only the highest-priority matching rules survive.
   * "network": competition only among rules with the same network_id.
   * "product-name": competition only among rules whose fare products share fare_product_name
   * (priority picks WHICH variant of the same title applies, e.g. a 1-zone T-Casual instead of 2-zone).
   */
  rulePriorityScope: "global" | "network" | "product-name";
  /** Spec: joined legs must share the interchange station unless the join rule names stops. */
  joinRequiresSameStop: boolean;
  /**
   * When true, a fare_leg_join_rules merge is only kept while the merged leg stays within the
   * duration_limit / transfer_count of the self-transfer rule (from=to leg group) of the merged
   * leg's matched leg groups. Not in the spec (joins have no time limit there).
   */
  joinsRespectTransferWindow: boolean;
  /**
   * When true, products configured as kind "single" are priced per raw vehicle leg, never across
   * joins or transfers (non-integrated single tickets).
   */
  singleTicketsPerVehicleLeg: boolean;
  /**
   * Regex with one capture group extracting the zone count from a leg_group_id (e.g. "^Z(\\d+)_").
   * null = zone counts are not derivable (recommendation by zones unavailable; O/D still works).
   */
  legGroupZonesPattern: string | null;
  /**
   * Network membership for routes absent from route_networks.txt (e.g. routes ingested from a
   * different feed). Applied only when the route has no explicit network. Patterns as in ProductSemantics.
   */
  routeNetworkFallbacks: Array<{ routeIdPattern: string; networkId: string; reason: string }>;
  /**
   * Zone span of a joined (fare_leg_join_rules) leg. "first-to-last" (spec): first origin → last
   * destination. "first-origin-max": the max zone count from the FIRST origin to each joined leg's
   * destination (an out-and-back still counts its farthest point); later boarding points are only
   * reported in a note. Needs legGroupZonesPattern. See docs/fares.md.
   */
  joinedLegZoneSpan: "first-to-last" | "first-origin-max";
}

/**
 * Stop-name search vocabulary of a region. Tokens are compared after the generic normalization:
 * lower case, accents stripped, every non-alphanumeric character a separator (a middle dot inside
 * a word, as in "l·l", is dropped instead). Write keys and values in that normalized form.
 */
export interface StopNameVocabulary {
  /**
   * Token → canonical token, applied to stop names and queries alike, e.g. abbreviations and
   * spelling variants ("av" → "avinguda", "plaza" → "placa").
   */
  folds: Record<string, string>;
  /**
   * Canonical tokens that do not identify a place by themselves ("street", "station", articles,
   * prepositions). They are optional in a query and only rank matches, so "Square X" also finds "X".
   */
  genericTokens: string[];
}

export interface PlannerConfig {
  walkSpeedMps: number;
  /** Straight-line distance multiplier approximating street detours. */
  walkDetourFactor: number;
  /** Synthesize walking transfers between stops within this radius (m). */
  footpathRadiusM: number;
  /** Cap on synthesized neighbours per stop (keeps graph bounded). */
  footpathMaxNeighbours: number;
  /** Minimum change time added at an interchange (s). */
  minTransferSeconds: number;
  /** Max walk to/from origin/destination coordinates (m). */
  accessRadiusM: number;
  maxTransfers: number;
  /** Search horizon after requested departure (s): itineraries must leave within it. */
  searchWindowSeconds: number;
  /**
   * Arrival horizon (s after the requested departure): rides are considered until then, so a long
   * journey that leaves inside the departure window can arrive hours later. Default (absent) =
   * searchWindowSeconds (one window for both). Capped at MAX_ARRIVAL_HORIZON_SECONDS.
   */
  arrivalHorizonSeconds?: number;
  /**
   * Change time after alighting a trip whose route matches (first match wins), instead of
   * minTransferSeconds — e.g. a longer buffer after a long-distance train. Each is an assumption
   * stated with the plan (`reason`), not an operator-published minimum. Absent = minTransferSeconds.
   */
  transferBuffers?: Array<{ routeIdPattern: string; seconds: number; reason: string }>;
  /**
   * Planning areas. Each service is tagged at ingest with the areas its stops fall in (or "elsewhere"). A search
   * whose origin and destination share an area and lie within localMaxKm reads only that area's services over the
   * departure window, so a regional search costs what it did before the region grew. Any other search reads the
   * origin area near the departure, the national layer (StaticFeedConfig.nationalLayer) and the destination area
   * over the arrival horizon. Absent: every search reads every service.
   *
   * `zones` split "elsewhere" (outside every area) for long searches: an end outside the areas reads only the zones
   * it lies in (they may overlap, so a stop near a border is in both), not every service elsewhere. A search with
   * both ends outside the areas, within localMaxKm, still reads all of elsewhere over the departure window. Areas
   * and zones together: at most 30.
   */
  areas?: {
    list: Array<{ id: string; bbox: [number, number, number, number] }>;
    zones?: Array<{ id: string; bbox: [number, number, number, number] }>;
    localMaxKm: number;
  };
}

export interface RegionConfig {
  id: string;
  name: string;
  timezone: string;
  /** [minLon, minLat, maxLon, maxLat] */
  bbox: [number, number, number, number];
  /**
   * Preferred languages for operator free text (alert headers/descriptions), best first, as BCP-47
   * codes matching GTFS-RT TranslatedString languages. Text in none of them falls back to any language.
   */
  languages?: string[];
  /**
   * Language-specific vocabulary for stop-name search (abbreviation folds and generic tokens).
   * Applied at ingest (the full-text index is built from folded names) AND at query time; the
   * store records the vocabulary it was built with and searches with that same one, so changing
   * it requires a re-ingest (it is part of the store version). Absent = no folding, no generic tokens.
   */
  stopNameVocabulary?: StopNameVocabulary;
  staticFeeds: StaticFeedConfig[];
  realtimeFeeds: RealtimeFeedConfig[];
  operators: OperatorConfig[];
  fares: FareRegionConfig | null;
  planner: PlannerConfig;
  /**
   * Measured (M1) real-time coverage baseline for THIS region (written by
   * scripts/measure-coverage.ts --region <id>). null/absent = never measured.
   */
  realtimeCoverageBaseline?: RealtimeCoverageBaseline | null;
  /** (optional) Plain-language lines coverage_report adds after the operators (e.g. a network with no valid timetable, data not in this region). */
  coverageNotes?: string[];
  /**
   * Source credits the publishers' terms ask for (see NOTICE). Each tool answer lists the entries
   * whose static feed answered or whose operator's real-time data was fetched. Absent = none.
   */
  attribution?: SourceAttribution[];
  /**
   * A station register joined to static stops at ingest: municipality, province and the operator's
   * commercial station group per stop. Lets resolve_stop group a city's stations. Absent = none.
   */
  placeCatalogue?: PlaceCatalogueConfig;
  /**
   * Whole-query aliases for place search, in normalized form (see StopNameVocabulary): alternative
   * or historical names → the name the timetable uses (e.g. "donostia" → "san sebastian").
   */
  placeAliases?: Record<string, string>;
  /** Vehicle-level (numbered train) status; absent = the region offers no train_status. */
  trains?: TrainsConfig;
  /**
   * Statements appended to journey plans (e.g. "timetable only, not a booking"). A scoped note is added only when a
   * returned alternative has a leg run by one of its operators (or when none is returned).
   */
  journeyNotes?: Array<string | { text: string; operatorIds: string[] }>;
  /**
   * Preferred alert languages of particular operators, instead of `languages` (a region spanning several
   * language areas: Catalan operators prefer Catalan, the rest Spanish).
   */
  operatorLanguages?: Record<string, string[]>;
  /** Why there are no fares (region without fare data): an explicit answer instead of a generic one. */
  fareUnavailable?: { code: string; reason: string };
  /**
   * Operators without fare data in a region whose fare system belongs to another network (e.g. Madrid's in spain,
   * where the fares are ATM's): a journey or fare question served only by them gets this reason, not the fare
   * system's "no fare area for this stop".
   */
  fareUnavailableByOperator?: Record<string, { code: string; reason: string }>;
}

/** A delimited station register (e.g. an operator's station list). */
export interface PlaceCatalogueConfig {
  id: string;
  description: string;
  /** Ordered sources (url or local-env), as for static feeds; a local-env path is a CSV file. */
  sources: StaticSource[];
  delimiter: string;
  /** Column names in the header row (matched after trimming and accent-insensitively). */
  columns: { code: string; name: string; municipality: string; province: string; group: string | null };
  /** A catalogue code C is joined to every existing stop id P+C for these prefixes. */
  stopIdPrefixes: string[];
  /** Codes are zero-padded to this width before joining (e.g. 5 for Adif codes); 0 = as is. */
  codeWidth: number;
  /** What a shared `group` means (shown with grouped stations; e.g. "sold as equivalent, not one place"). */
  groupMeaning: string;
  /** Leave the catalogue out (with a warning) when it cannot be fetched, instead of failing ingestion. */
  optional: boolean;
}

/** Public product (service brand) of a numbered train, from its route. */
export interface TrainProductRule {
  /** Regex on the (prefixed) route_id; first match wins. */
  routeIdPattern: string;
  product: string;
  /** Coarse class used by filters: "high-speed" | "long-distance" | "regional" | "commuter". */
  category: "high-speed" | "long-distance" | "regional" | "commuter";
}

export interface TrainOperatorConfig {
  operatorId: string;
  /** Trip updates carry one trip-level delay: stop-level predictions are derived from it (LIVE ESTIMATE). */
  delayFromTripLevel: boolean;
  /** Vehicle positions name the train by label (true) or by trip id only (false). */
  vehicleLabelIsTrainNumber: boolean;
  /** Regex with ONE capture group taking the train number from a vehicle label (when not the label itself). */
  vehicleLabelTrainNumberPattern?: string | null;
  /** Rider-facing name of the position source, e.g. "Reported position by <operator>". Never "GPS". */
  positionSourceLabel: string;
  /** The same in other languages (primary subtag → text). */
  positionSourceLabels?: Record<string, string>;
  /** Products by route, first match wins; unmatched routes use the GTFS route_short_name. */
  products: TrainProductRule[];
  /** Default category when no rule matches. */
  defaultCategory: TrainProductRule["category"];
}

export interface TrainsConfig {
  operators: TrainOperatorConfig[];
  /** A vehicle report older than this (s) is "stale". */
  positionStaleAfterSeconds: number;
  /** A train with no live data this long after its scheduled (+delay) arrival is finished (s). */
  finishedGraceSeconds: number;
  /** Statement about what the data is not (no seats, no prices, no booking). */
  disclaimer: string;
  /** The same in other languages (primary subtag → text). */
  disclaimerByLanguage?: Record<string, string>;
}

/** One publisher's credit line, attached to the answers that used its data. */
export interface SourceAttribution {
  id: string;
  /** The wording the publisher's terms ask for (from NOTICE). */
  text: string;
  url: string | null;
  /** Credited when the answer's static provenance lists one of these feeds. */
  staticFeedIds: string[];
  /** Credited when the answer carries real-time data fetched from one of these operators' feeds. */
  realtimeOperatorIds: string[];
}

export interface CoverageCount {
  resolved: number;
  total: number;
  rate: number | null;
}

/** Measured baseline coverage of one operator in one region. */
export interface OperatorCoverageBaseline {
  operatorId: string;
  /**
   * "measured": trip-level join measured live. "verified-stop-level": stop-level sources checked
   * against real responses (see `verification`); there is no trip-level live share to measure.
   * "verified-trip-level": trip-level join checked against real responses, published as outcomes
   * only (no counts), for publishers whose data may not be republished as observations.
   */
  status: "measured" | "unverified" | "no-realtime" | "verified-stop-level" | "verified-trip-level";
  measuredAt: string | null;
  snapshots: number;
  trips: CoverageCount;
  stops: CoverageCount;
  stopTimeUpdates: { matched: number; total: number; rate: number | null };
  alertInformedEntities: CoverageCount;
  /** Of static trips scheduled to be running at fetch time, how many had a TripUpdate. */
  liveShareOfRunningService: { withUpdate: number; running: number; rate: number | null };
  /** Same, split by GTFS route_type (as a string key, e.g. "2"). */
  liveShareByRouteType?: Record<string, { withUpdate: number; running: number; rate: number | null }>;
  notes: string[];
  /** Evidence for the "verified-*" statuses: which real responses were checked, and the outcome. */
  verification?: {
    verifiedAt: string;
    sources: Array<{ feedId: string; sample: string; observed: string }>;
  };
}

export interface RealtimeCoverageBaseline {
  measuredAt: string | null;
  regionId: string;
  storeVersion: string | null;
  /** Static feed content hashes the measurement ran against (StaticProvenance.feeds[].version). */
  feedVersions?: Array<{ feedId: string; version: string }>;
  method: string;
  operators: OperatorCoverageBaseline[];
}
