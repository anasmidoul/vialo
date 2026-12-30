import type { RealtimeCoverageBaseline, RegionConfig } from "../config/types.js";
import coverageBaseline from "./catalonia.coverage-baseline.json" with { type: "json" };

/**
 * Catalonia — the first region. Everything Catalonia-specific lives here (and in operator
 * adapters), never in the core.
 *
 * Evidence for the choices below is in docs/entity-resolution.md and docs/adr/.
 */
const ATM_CONDITIONS = "https://www.atm.cat/titols-tarifes/titols-i-tarifes";


/**
 * AMB alerts: when checked on 2026-12-12 the alerts feed was not regenerated as often as the trip
 * updates. With no evidence of AMB's regeneration cadence, the same gate as FGC alerts applies:
 * older alerts are reported stale (scheduled-only), not live.
 */
const AMB_ALERTS_STALE_AFTER_S = 900;

/** The airport's stops are signed "Aeroport T1", "Aeroport T2"…: the names riders use, longest first (the first match wins). */
const airportNames = ["Aeropuerto de Barcelona-El Prat", "Aeropuerto de Barcelona", "Aeropuerto Barcelona", "Aeropuerto del Prat", "Aeropuerto El Prat", "Barcelona-El Prat airport", "Barcelona airport", "El Prat airport", "El Prat aeroport"];
const airportAliases: Record<string, string> = {
  ...Object.fromEntries(
    airportNames.flatMap((name) => ["1", "2"].flatMap((n) => [`T${n}`, `Terminal ${n}`].flatMap((t) => [[`${name} ${t}`, `Aeroport T${n}`], [`${t} ${name}`, `Aeroport T${n}`]]))),
  ),
  // Without a terminal, "Aeroport" alone would list Carcassonne's first.
  ...Object.fromEntries(["Barcelona-El Prat airport", "Barcelona airport", "El Prat airport", "El Prat aeroport"].map((name) => [name, "Aeroport de Barcelona"])),
};

export const catalonia: RegionConfig = {
  id: "catalonia",
  name: "Catalonia (ATM integrated fare system + Rodalies)",
  timezone: "Europe/Madrid",
  bbox: [0.15, 40.5, 3.35, 42.9],
  languages: ["ca", "es", "en"],
  stopNameVocabulary: {
    // Catalan/Spanish abbreviations and spelling variants, folded to one canonical token at index
    // and query time ("Pl. Catalunya" = "Plaça de Catalunya" = "Plaza Cataluña" → placa catalunya).
    folds: {
      pl: "placa", pla: "placa", pza: "placa", plz: "placa", plaza: "placa",
      av: "avinguda", avda: "avinguda", avd: "avinguda", avenida: "avinguda",
      pg: "passeig", pso: "passeig", paseo: "passeig",
      c: "carrer", cl: "carrer", calle: "carrer",
      ctra: "carretera", carr: "carretera",
      st: "sant", sta: "santa",
      est: "estacio", estacion: "estacio",
      rbla: "rambla",
      // Spanish names of places signed in Catalan: "Plaza de España", "Aeropuerto T1", "San Cugat", "Arco de Triunfo".
      espana: "espanya", cataluna: "catalunya", aeropuerto: "aeroport", universidad: "universitat",
      gerona: "girona", lerida: "lleida", tarrasa: "terrassa", villafranca: "vilafranca", villanueva: "vilanova",
      san: "sant", francia: "franca", norte: "nord", centro: "centre", playa: "platja", puerto: "port",
      arco: "arc", triunfo: "triomf", paralelo: "parallel", valle: "vall", ciudadela: "ciutadella", villa: "vila",
      jaime: "jaume", glorias: "glories",
    },
    // Optional in a query, rank-only, so "Plaça Catalunya" also finds a stop named "Catalunya".
    // (`pla` is ambiguous — "Pla de ..." is a common Catalan toponym — but folding it to placa only
    // makes it optional, never excludes a stop.)
    genericTokens: [
      "placa", "carrer", "avinguda", "passeig", "carretera", "estacio", "de", "del", "dels", "la", "el",
      "les", "els", "l", "d", "i", "y", "a", "en", "s",
    ],
  },
  cityNames: ["Barcelona"],
  placeAliases: airportAliases,
  networkWords: { metro: ["TMB_P."], Renfe: ["ROD_", "REG_", "AVE_"] },

  staticFeeds: [
    {
      id: "atm",
      description: "ATM aggregated GTFS (197 agencies) incl. GTFS-Fares v2 — Mobility Database mdb-2826",
      sources: [
        // Users with a NAP (nap.transportes.gob.es) download can point at it explicitly.
        { kind: "local-env", envVar: "TRANSIT_MCP_ATM_GTFS_PATH" },
        // Public mirror of the same dataset (no key required; verified 2026-12-11).
        { kind: "url", url: "https://files.mobilitydatabase.org/mdb-2826/latest.zip", auth: { kind: "none" } },
      ],
      idPrefix: null,
      trimFields: true,
      includeRouteIdPattern: null,
      // ATM's copy of Rodalies trips is partial (609 vs 1,471 Renfe trips on 2026-12-11) and does not
      // join to Renfe real-time (3.6% exact). Rodalies trips come from the Renfe feed instead; the
      // ROD_ stops (and their fare areas) are kept.
      excludeAgencyIds: ["ROD_1071"],
      hasFares: true,
      // Figueres L2 (2026-12-18 feed): each run is published on the normal route and on a provisional diversion
      // (stops "PROVISIONAL MUNTANER 7", "PROVISIONAL SALVADOR DALI 116"), same service, start and end.
      runsPublishedPerRoute: true,
      // These agencies keep a working day's trips on both holidays (Girona 738; 122 on a Sunday and on 25 December), read on
      // 2026-12-30; the others in the file have a holiday's. To review when the file has their 2027 calendar.
      holidaysNotInTimetable: { dates: ["20270101", "20270106"], agencyIds: ["GIR_TMG", "SAG_13", "GRA_7", "FYT_12", "COS_9", "CIN_5", "BGS_8", "RUB_1"] },
      filterRationale:
        "Rodalies (agency ROD_1071) trips excluded: ATM's copy is partial and its trip ids do not match Renfe real-time; replaced by the Renfe Cercanías feed.",
    },
    {
      id: "renfe-cercanias",
      description: "Renfe Cercanías GTFS (national), filtered to the Rodalies de Catalunya núcleo (route_id 51T…)",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_RENFE_GTFS_PATH" },
        {
          kind: "url",
          url: "https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip",
          auth: { kind: "none" },
        },
      ],
      // Namespacing as ROD_ makes Renfe stop 71801 coincide with ATM stop ROD_71801, which carries
      // the ATM tariff-zone areas used by the fare engine.
      idPrefix: "ROD_",
      trimFields: true,
      includeRouteIdPattern: "^51T",
      excludeAgencyIds: [],
      hasFares: false,
      filterRationale: "Only the Rodalies de Catalunya núcleo (route_id prefix 51T) is in scope for this region.",
    },
  ],

  realtimeFeeds: [
    {
      id: "renfe-trip-updates",
      operatorId: "renfe-rodalies",
      kind: "trip-updates",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/trip_updates.pb" },
      auth: { kind: "none" },
      ttlSeconds: 15,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT TripUpdates (gtfsrt.renfe.com)",
      // Renfe vehicle labels embed an informal platform, e.g. "R2N-23574-PLATF.(6)" (non-standard).
      vehicleLabelPlatformPattern: "PLATF\\.\\(([^()]{1,8})\\)",
      replayFilePrefix: "renfe_trip_updates_",
    },
    {
      id: "renfe-alerts",
      operatorId: "renfe-rodalies",
      kind: "alerts",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/alerts.pb" },
      auth: { kind: "none" },
      ttlSeconds: 60,
      staleAfterSeconds: 600,
      sourceLabel: "Renfe GTFS-RT ServiceAlerts (gtfsrt.renfe.com)",
      replayFilePrefix: "renfe_alerts_",
    },
    {
      id: "renfe-vehicle-positions",
      operatorId: "renfe-rodalies",
      kind: "vehicle-positions",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/vehicle_positions.pb" },
      auth: { kind: "none" },
      ttlSeconds: 15,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT VehiclePositions (gtfsrt.renfe.com)",
      vehicleLabelPlatformPattern: "PLATF\\.\\(([^()]{1,8})\\)",
      replayFilePrefix: "renfe_vehicle_positions_",
    },
    {
      id: "fgc-trip-updates",
      operatorId: "fgc",
      kind: "trip-updates",
      adapter: "gtfs-rt",
      transport: { kind: "opendatasoft-file", portal: "https://dadesobertes.fgc.cat", dataset: "trip-updates-gtfs_realtime" },
      auth: { kind: "none" },
      // Observed header cadence ~2 min, payload 1–3 min old when fetched.
      ttlSeconds: 60,
      staleAfterSeconds: 420,
      sourceLabel: "FGC GTFS-RT TripUpdates (dadesobertes.fgc.cat)",
      replayFilePrefix: "fgc_tripupdates_",
    },
    {
      id: "fgc-alerts",
      operatorId: "fgc",
      kind: "alerts",
      adapter: "gtfs-rt",
      transport: { kind: "opendatasoft-file", portal: "https://dadesobertes.fgc.cat", dataset: "alerts-gtfs_realtime" },
      auth: { kind: "none" },
      ttlSeconds: 120,
      staleAfterSeconds: 900,
      sourceLabel: "FGC GTFS-RT ServiceAlerts (dadesobertes.fgc.cat)",
      replayFilePrefix: "fgc_alerts_",
    },
    {
      id: "fgc-vehicle-positions",
      operatorId: "fgc",
      kind: "vehicle-positions",
      adapter: "gtfs-rt",
      transport: { kind: "opendatasoft-file", portal: "https://dadesobertes.fgc.cat", dataset: "vehicle-positions-gtfs_realtime" },
      auth: { kind: "none" },
      ttlSeconds: 60,
      staleAfterSeconds: 420,
      sourceLabel: "FGC GTFS-RT VehiclePositions (dadesobertes.fgc.cat)",
      replayFilePrefix: "fgc_vehicleposition_",
    },
    {
      id: "amb-trip-updates",
      operatorId: "amb",
      kind: "trip-updates",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://www.ambmobilitat.cat/transit/trips-updates/trips.bin" },
      auth: { kind: "none" },
      // Published "every 30 s"; observed 2026-12-12: header 15–60 s old when fetched.
      ttlSeconds: 30,
      staleAfterSeconds: 180,
      sourceLabel: "AMB GTFS-RT TripUpdates (ambmobilitat.cat; source: AMB open data)",
      replayFilePrefix: "amb_trip_updates_",
    },
    {
      id: "amb-alerts",
      operatorId: "amb",
      kind: "alerts",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://www.ambmobilitat.cat/transit/alerts/alerts.bin" },
      auth: { kind: "none" },
      ttlSeconds: 120,
      staleAfterSeconds: AMB_ALERTS_STALE_AFTER_S,
      sourceLabel: "AMB GTFS-RT ServiceAlerts (ambmobilitat.cat; source: AMB open data)",
      replayFilePrefix: "amb_alerts_",
      // AMB escapes alert text as HTML entities ("Pla&ccedil;a", "s&#39;indica").
      alertTextEncoding: "html-entities",
    },
    {
      id: "tmb-bus-arrivals",
      operatorId: "tmb",
      kind: "stop-arrivals",
      adapter: "tmb-ibus",
      transport: { kind: "rest", baseUrl: "https://api.tmb.cat/v1" },
      auth: {
        kind: "query",
        params: [
          { name: "app_id", envVar: "TMB_APP_ID" },
          { name: "app_key", envVar: "TMB_APP_KEY" },
        ],
      },
      ttlSeconds: 20,
      staleAfterSeconds: 120,
      sourceLabel: "TMB iTransit real-time bus arrivals (api.tmb.cat; source: TMB)",
      // Bus stops only (TMB_2.<code>.<n>): bus and metro stop codes overlap.
      stopIdPrefixes: ["TMB_2."],
    },
    {
      id: "tmb-metro-arrivals",
      operatorId: "tmb",
      kind: "stop-arrivals",
      adapter: "tmb-imetro",
      transport: { kind: "rest", baseUrl: "https://api.tmb.cat/v1" },
      auth: {
        kind: "query",
        params: [
          { name: "app_id", envVar: "TMB_APP_ID" },
          { name: "app_key", envVar: "TMB_APP_KEY" },
        ],
      },
      // TMB says i-Metro refreshes about every 10–15 s.
      ttlSeconds: 15,
      staleAfterSeconds: 120,
      sourceLabel: "TMB i-Metro real-time metro arrivals (api.tmb.cat; source: TMB)",
      // Metro platforms (TMB_1.<station code>); parents are TMB_P.*.
      stopIdPrefixes: ["TMB_1."],
    },
    {
      // Metro and bus alerts are separate feeds: each passes the resolution gate on its own.
      id: "tmb-alerts-metro",
      operatorId: "tmb",
      kind: "alerts",
      adapter: "tmb-alerts-metro",
      transport: { kind: "rest", baseUrl: "https://api.tmb.cat/v1" },
      auth: {
        kind: "query",
        params: [
          { name: "app_id", envVar: "TMB_APP_ID" },
          { name: "app_key", envVar: "TMB_APP_KEY" },
        ],
      },
      // On demand only (no polling): one request per 120 s at most.
      ttlSeconds: 120,
      staleAfterSeconds: 300,
      // The alerts API publishes no data timestamp: an answer is TMB's current state at fetch time.
      freshness: "fetch-time",
      sourceLabel: "TMB metro service alerts (api.tmb.cat/v1/alerts/metro, channel WEB; source: TMB)",
      scopeLabel: "metro",
      entityScopes: {
        // i-Metro alert station codes for L9N/L10N use another scheme than GTFS stop_code (four digits where
        // the GTFS stop_code has three): resolved only by exact name + serving line, never by rewriting codes.
        metro: { routeIdPrefixes: ["TMB_1."], stopIdPrefixes: ["TMB_1."], nameAndLineFallback: true },
      },
    },
    {
      id: "tmb-alerts-bus",
      operatorId: "tmb",
      kind: "alerts",
      adapter: "tmb-alerts-bus",
      transport: { kind: "rest", baseUrl: "https://api.tmb.cat/v1" },
      auth: {
        kind: "query",
        params: [
          { name: "app_id", envVar: "TMB_APP_ID" },
          { name: "app_key", envVar: "TMB_APP_KEY" },
        ],
      },
      // On demand only (no polling): one request per 120 s at most.
      ttlSeconds: 120,
      staleAfterSeconds: 300,
      // The alerts API publishes no data timestamp: an answer is TMB's current state at fetch time.
      freshness: "fetch-time",
      sourceLabel: "TMB bus service alerts (api.tmb.cat/v1/alerts/bus, channel WEB; source: TMB)",
      scopeLabel: "bus",
      entityScopes: {
        bus: {
          routeIdPrefixes: ["TMB_2."],
          stopIdPrefixes: ["TMB_2."],
          // TMB and AMB bus stops share one metropolitan stop-code registry (TMB's own iTransit serves
          // TMB and AMB buses under one code; in the static data almost every code present in both
          // namespaces is within 30 m — checked 2026-12-12). A TMB alert code missing from
          // TMB_2 resolves to the AMB_ stop with that code only when the published name is identical.
          sharedCodeFallback: { stopIdPrefixes: ["AMB_"] },
        },
      },
    },
    {
      id: "atm-aggregated-realtime",
      operatorId: "atm-aggregated",
      kind: "trip-updates",
      adapter: "unverified",
      transport: {
        kind: "unverified",
        note: "ATM/T-mobilitat token-gated real-time (TRAM; its catalogue also lists TMB and AMB) — endpoint, format and token passing are not publicly documented (checked 2026-12-12).",
      },
      auth: { kind: "header", header: "Authorization", envVar: "ATM_OPEN_DATA_TOKEN", prefix: "Bearer " },
      ttlSeconds: 30,
      staleAfterSeconds: 300,
      sourceLabel: "ATM / T-mobilitat open data real-time (unverified)",
    },
  ],

  coverageNotes: ["High-speed trains (AVE, Avant) are in the timetable at some stations only; at Girona they are missing."],
  // Checked 2026-12-30 against Renfe's long-distance GTFS: Sants–Girona in about 40 min, where this timetable's best is 79.
  stopNotes: [
    { stopIds: ["ROD_79300"], note: "High-speed trains (AVE, Avant) at Girona are not in this timetable: for Barcelona or Figueres they are usually much faster than the options here, so check them with Renfe." },
  ],

  operators: [
    {
      id: "renfe-rodalies",
      name: "Rodalies de Catalunya (Renfe)",
      // Replacement buses during works are route_type 3 (R3 on 2026-12-30: 443 of its 477 trips).
      labelBusRoutes: true,
      staticIdPrefixes: ["ROD_"],
      realtimeFeedIds: ["renfe-trip-updates", "renfe-alerts", "renfe-vehicle-positions"],
      resolution: {
        tripIdPrefix: "ROD_",
        stopIdPrefix: "ROD_",
        stopMatchByCode: false,
        delaySemantics: "delay-field",
        strategy:
          "Direct id join: static trip/stop id = 'ROD_' + RT id, against the Renfe Cercanías GTFS ingested under the ROD_ namespace.",
        routeIdPrefix: "ROD_",
        // The Renfe feed is national. Rodalies de Catalunya trips are exactly those whose trip_id starts
        // with the núcleo code "51" (⇔ static route_id 51T…; verified on the 2026-12-11 static feed).
        rtScope: { tripIdPattern: "^51", routeIdPattern: "^51T", stopOnlyOutsideStoreIsOutOfScope: true },
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "T-mobilitat / Rodalies ticket machines", url: "https://t-mobilitat.cat" },
      noRealtimeReason: null,
    },
    {
      id: "fgc",
      name: "Ferrocarrils de la Generalitat de Catalunya (FGC)",
      staticIdPrefixes: ["FGC_"],
      realtimeFeedIds: ["fgc-trip-updates", "fgc-alerts", "fgc-vehicle-positions"],
      resolution: {
        tripIdPrefix: "FGC_",
        stopIdPrefix: "FGC_",
        stopMatchByCode: false,
        delaySemantics: "absolute-times",
        strategy:
          "Direct id join: static id = 'FGC_' + RT id (ATM bundle). FGC publishes absolute predicted times; delay = predicted − scheduled from the matched trip.",
        // FGC RT carries no route_id; static FGC route ids are not derivable from RT.
        routeIdPrefix: null,
        rtScope: null,
        // FGC trip ids embed a service hash that changes on republish; a drop below this rate means the
        // static and RT feeds are out of sync.
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "T-mobilitat", url: "https://t-mobilitat.cat" },
      noRealtimeReason: null,
    },
    {
      id: "tmb",
      name: "Transports Metropolitans de Barcelona (TMB: metro + bus)",
      staticIdPrefixes: ["TMB_"],
      realtimeFeedIds: ["tmb-bus-arrivals", "tmb-metro-arrivals", "tmb-alerts-metro", "tmb-alerts-bus"],
      resolution: {
        tripIdPrefix: null,
        stopIdPrefix: null,
        stopMatchByCode: true,
        delaySemantics: "delay-field",
        strategy:
          "Stop-level only: TMB iTransit bus arrivals and i-Metro arrivals are keyed by the stop/station code (static stop_code of TMB_2 bus stops / TMB_1 metro platforms) and attached only to the TMB stop with that code; lines join on nom_linia = route short name. Alerts: two feeds, each gated on its own — metro (lines by short name and stations by stop_code within TMB_1; L9N/L10N codes by exact name + serving line) and bus (lines within TMB_2, stops by stop_code; a code absent from TMB_2 resolves to the AMB_ stop with the same code only if the published name is identical AND the alert's line serves that stop — shared TMB/AMB stop-code registry; otherwise it is kept as unlocated on its line). No trip-level join exists (TMB has no open GTFS-RT).",
      },
      purchaseChannel: { label: "T-mobilitat / TMB", url: "https://t-mobilitat.cat" },
      noRealtimeReason:
        "TMB: stop-level live arrivals only (bus: iTransit; metro: i-Metro) plus service alerts as two separately checked feeds (on 2026-12-12 metro alerts passed the 90% matching check and bus alerts did not; each feed is checked again on every fetch, and only a snapshot that passes is used as live), from TMB's API, which needs a TMB developer key on the server; verified against real TMB responses on 2026-12-12. No trip-level real-time: TMB publishes no GTFS-RT and no vehicle positions, so journey legs on TMB stay scheduled-only. Without a key on the server, everything TMB is scheduled-only.",
    },
    {
      id: "tram",
      name: "TRAM (Trambaix / Trambesòs)",
      staticIdPrefixes: ["TBX_", "TBS_"],
      realtimeFeedIds: ["atm-aggregated-realtime"],
      resolution: null,
      purchaseChannel: { label: "T-mobilitat", url: "https://t-mobilitat.cat" },
      noRealtimeReason:
        "TRAM: a documented Open Data API exists (opendata.tram.cat, free registration, OAuth2) but is not integrated yet: it has not been verified against real authenticated responses, and TRAM has not confirmed that one registration may serve a public server's users. Answers are scheduled-only.",
    },
    {
      id: "amb",
      name: "AMB metropolitan buses",
      staticIdPrefixes: ["AMB_"],
      realtimeFeedIds: ["amb-trip-updates", "amb-alerts"],
      resolution: {
        tripIdPrefix: "AMB_",
        stopIdPrefix: "AMB_",
        stopMatchByCode: false,
        delaySemantics: "absolute-times",
        strategy:
          "Direct id join: static id = 'AMB_' + RT id (ATM bundle; the same rule for trips, stops and routes). AMB publishes absolute predicted times only; delay = predicted − scheduled from the matched trip. Covers the AMB_* bus agencies, not TMB buses and not Sagalés.",
        routeIdPrefix: "AMB_",
        rtScope: null,
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "T-mobilitat", url: "https://t-mobilitat.cat" },
      // TripUpdates + alerts only: AMB publishes no open vehicle-positions feed.
      noRealtimeReason: null,
    },
    {
      id: "sagales",
      name: "Sagalés buses (SAG_)",
      staticIdPrefixes: ["SAG_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "T-mobilitat", url: "https://t-mobilitat.cat" },
      noRealtimeReason:
        "Sagalés: no real-time source found (no open GTFS-RT or documented API; checked 2026-12-12). Answers are scheduled-only.",
    },
  ],

  fares: {
    feedId: "atm",
    daysPerMonth: 30,
    notes: [
      "Prices, zones, rider categories and transfer windows come from the ATM GTFS-Fares v2 tables.",
      "How many journeys a title includes and how long it is valid are NOT in GTFS-Fares v2; they are configured here from ATM's published title conditions.",
      `ATM title conditions: ${ATM_CONDITIONS} (per-title pages cited on each product).`,
    ],
    // Approved 2026-12-15 (web.gencat.cat, "Así quedan las tarifas de transporte de la ATM"); the feed of 2026-12-30 had the old prices.
    supersededPrices: {
      productId: "TC1",
      amountCents: 1300,
      note: "These are the 2026 prices: the official fare file does not have the 2027 ones yet. From 1 January 2027 ATM's titles cost about 4.2% more on average (1-zone T-casual €13.60 instead of €13.00). Check the price before buying.",
    },
    outOfScope: [
      "Non-integrated Renfe medium/long-distance fares",
      "FGC special lines (e.g. Montserrat rack railway)",
      "Bitllet Aeroport (TMB ticket for the L9 Sud stations Aeroport T1/T2): price not in the official fare data",
      "Aerobús A1/A2 tickets (not integrated): price not in the official fare data",
      "Tourist passes (Hola Barcelona)",
    ],
    // Verified 2026-12-15; per-title quotes in docs/fares.md ("Airport stations and Aerobús").
    // ATM's fare data puts these stations in plain zone 1 and has no airport product, so this cannot come from the feed.
    stationTitleRestrictions: [
      {
        stations: [
          { name: "Aeroport T1 (L9 Sud metro)", stopIds: ["TMB_P.6660901", "TMB_1.901", "TMB_E.90101"] },
          { name: "Aeroport T2 (L9 Sud metro)", stopIds: ["TMB_P.6660903", "TMB_1.903", "TMB_E.90301", "TMB_E.1090301"] },
        ],
        // Valid per each title's T-mobilitat page (T-16: TMB page, zone-1 cards). Not valid: bitllet senzill, T-Casual,
        // T-Familiar, T-Grup — and any product added to the feed later until its airport validity is checked.
        validProductIdPatterns: [
          "/^TU[1-7]$/",
          "/^TU[GE][1-7]$/",
          "TJ",
          "TJG",
          "TJE",
          "/^T79[GE][1-7]$/",
          "T16",
          "/^TD[1-7]$/",
        ],
        requirement:
          "A rider without a valid title (T-Usual, T-Jove, T-16 issued for zone 1, the FM/FN family titles, T-Dia, Hola Barcelona) needs a " +
          "Bitllet Aeroport (TMB airport ticket); its price is not in the official fare data. A T-Dia covers only one journey to and one from these stations.",
        sourceUrls: [
          "https://t-mobilitat.cat/web/t-mobilitat/fares/t-casual",
          "https://t-mobilitat.cat/web/t-mobilitat/tarifes/bitllet-senzill",
          "https://t-mobilitat.cat/web/t-mobilitat/fares/t-familiar",
          "https://t-mobilitat.cat/web/t-mobilitat/fares/t-grup",
          "https://t-mobilitat.cat/web/t-mobilitat/fares/t-usual",
          "https://t-mobilitat.cat/web/t-mobilitat/fares/t-jove",
          "https://t-mobilitat.cat/web/t-mobilitat/fares/t-dia",
          "https://t-mobilitat.cat/web/t-mobilitat/tarifes/t-usual-fm-fn",
          "https://t-mobilitat.cat/web/t-mobilitat/tarifes/t-jove-fm-fn",
          "https://t-mobilitat.cat/web/t-mobilitat/tarifes/t-70-90-fm-fn",
          "https://www.tmb.cat/en/barcelona-fares-metro-bus/t-16",
          "https://tmb.cat/en/barcelona-fares-metro-bus/aeroport-ticket",
          "https://www.tmb.cat/en/visit-barcelona/public-transport/metro-airport",
        ],
      },
    ],
    // ATM's route_networks.txt lists both Aerobús routes (agency "Monbus (Aerobús)") in STI_Barcelona.
    // shortcut: matched by route id; if ATM renumbers the Aerobús routes, update this pattern.
    nonIntegratedRoutes: [
      {
        routeIdPattern: "/^AMB_(130|269)$/",
        name: "Aerobús A1/A2",
        reason:
          "the Aerobús is not part of the integrated fare system, so integrated titles (T-Casual, T-Usual, T-Dia, ...) are not valid on it. " +
          "It needs its own Aerobús ticket, whose price is not in the official fare data.",
        sourceUrl: "https://d1utya6cfsf5a8.cloudfront.net/wp-content/uploads/2026/04/17122105/Normas-de-Uso-Aerobus-0326.pdf",
      },
    ],
    // The feed gives the general (TUG/TJG/T79G) and special (TUE/TJE/T79E) family titles the same
    // rider_category_id; the special ones need the special-category family card, so the rider must
    // declare it separately (never assumed from the family category).
    extraEligibilityCategories: [
      {
        riderCategoryId: "monoparental_nombrosa_especial",
        riderCategoryName: "Família monoparental o nombrosa de categoria especial",
        eligibilityUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial",
        reason: "fare_products.txt gives the 'general' and 'especial' family titles the same rider category (monoparental_nombrosa).",
      },
    ],
    // Interpretation switches — evidence and rationale in docs/fares.md.
    matching: {
      // ATM's fare_leg_rules.txt has a rule_priority column, so the spec itself makes blank
      // network/area mean "does not affect matching". Set explicitly so it never depends on detection.
      emptyFieldSemantics: "wildcard",
      // ROD_Z1/FGC_Z1/BUS_Z1 (priority 1–2) carry only T-Casual/T-Familiar/T-Grup/T-70/90 one-zone
      // products: they choose the zone variant of those titles, not whether T-Usual/T-Jove/singles apply.
      rulePriorityScope: "product-name",
      // ATM's single join row has no stop constraints and the integrated system counts zones over the
      // whole trip including walking interchanges (metro→bus).
      joinRequiresSameStop: false,
      // ATM: the integrated trip is limited by the per-zone time window from the first validation.
      joinsRespectTransferWindow: true,
      // ATM: "Bitllet senzill — títol de transport no integrat que emet cada empresa".
      singleTicketsPerVehicleLeg: true,
      legGroupZonesPattern: "^Z(\\d+)_",
      // ATM's window runs from the first validation; zones are measured from there too (docs/fares.md).
      joinedLegZoneSpan: "first-origin-max",
      routeNetworkFallbacks: [
        {
          routeIdPattern: "/^ROD_51T/",
          networkId: "STI_Barcelona",
          reason:
            "Rodalies routes come from the Renfe feed (namespaced ROD_); ATM's route_networks.txt lists its ROD_51T… routes in STI_Barcelona.",
        },
      ],
    },
    // Verified 2026-12-11 against the per-title pages cited in sourceUrl (prices themselves come from
    // fare_products.txt, never from here). "unverified:" in notes marks values not stated on the page.
    products: [
      { productIdPattern: "/^BS[1-7]$/", kind: "single", trips: 1, validityDays: null, persons: 1, personal: false, notes: "Bitllet senzill: one journey (\"un sol trajecte individual d'anada\"); non-integrated, issued per operator, so no transfers.", sourceUrl: "https://www.atm.cat/titols-i-tarifes/bitllet-senzill" },
      { productIdPattern: "/^TC[1-7]$/", kind: "multi-trip", trips: 10, validityDays: null, persons: 1, personal: false, notes: "T-Casual: 10 integrated journeys (\"títol unipersonal de 10 viatges\"); not nominal but one person at a time; no expiry stated on the page (unverified: absence of expiry).", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/t-casual" },
      { productIdPattern: "/^TU[1-7]$/", kind: "period-pass", trips: null, validityDays: 30, persons: 1, personal: true, notes: "T-Usual: unlimited journeys, \"30 dies des de la primera validació\", personal.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/t-usual" },
      { productIdPattern: "/^TUG[1-7]$/", kind: "period-pass", trips: null, validityDays: 30, persons: 1, personal: true, notes: "T-Usual FM/FN general (large/single-parent family, general category): unlimited, 30 consecutive days, personal.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial" },
      { productIdPattern: "/^TUE[1-7]$/", kind: "period-pass", trips: null, validityDays: 30, persons: 1, personal: true, requiresAllRiderCategories: ["monoparental_nombrosa", "monoparental_nombrosa_especial"], notes: "T-Usual FM/FN especial (special-category large/single-parent family): unlimited, 30 consecutive days, personal.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial" },
      { productIdPattern: "TJ", kind: "period-pass", trips: null, validityDays: 90, persons: 1, personal: true, notes: "T-Jove: unlimited journeys in all zones for 90 consecutive days, under 30, personal.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/t-jove" },
      { productIdPattern: "TJG", kind: "period-pass", trips: null, validityDays: 90, persons: 1, personal: true, requiresAllRiderCategories: ["monoparental_nombrosa", "menors_30"], notes: "T-Jove FM/FN general: unlimited, 90 days; ATM requires under 30 AND large/single-parent family membership, but the feed only encodes the family category (hence requiresAllRiderCategories).", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial" },
      { productIdPattern: "TJE", kind: "period-pass", trips: null, validityDays: 90, persons: 1, personal: true, requiresAllRiderCategories: ["monoparental_nombrosa", "menors_30", "monoparental_nombrosa_especial"], notes: "T-Jove FM/FN especial (special-category family): unlimited, 90 days; ATM requires under 30 AND large/single-parent family membership, but the feed only encodes the family category (hence requiresAllRiderCategories).", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial" },
      { productIdPattern: "/^TD[1-7]$/", kind: "day-pass", trips: null, validityDays: 1, persons: 1, personal: false, notes: "T-Dia: unlimited journeys for 24 hours from first validation; not nominal, one person at a time.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/t-dia" },
      { productIdPattern: "/^TG[1-7]$/", kind: "multi-trip", trips: 70, validityDays: 30, persons: 1, personal: false, multipersonal: true, notes: "T-Grup: 70 journeys in 30 consecutive days; multipersonal (several people at once, no maximum stated) — modelled for one rider.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/t-grup" },
      { productIdPattern: "/^TF[1-7]$/", kind: "multi-trip", trips: 8, validityDays: 30, persons: 1, personal: false, multipersonal: true, notes: "T-Familiar: 8 journeys in 30 consecutive days; multipersonal — modelled for one rider.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/t-familiar" },
      { productIdPattern: "/^T79G[1-7]$/", kind: "multi-trip", trips: 70, validityDays: 90, persons: 1, personal: false, multipersonal: true, notes: "T-70/90 FM/FN general: 70 journeys in 90 consecutive days, large/single-parent family; multipersonal.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial" },
      { productIdPattern: "/^T79E[1-7]$/", kind: "multi-trip", trips: 70, validityDays: 90, persons: 1, personal: false, multipersonal: true, requiresAllRiderCategories: ["monoparental_nombrosa", "monoparental_nombrosa_especial"], notes: "T-70/90 FM/FN especial (special-category family): 70 journeys in 90 consecutive days, large/single-parent family; multipersonal.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial" },
      { productIdPattern: "T16", kind: "period-pass", trips: null, validityDays: null, persons: 1, personal: true, notes: "T-16: free unlimited journeys within the child's zone of residence, ages 4–16; €4.50 card issue fee is not a fare.", sourceUrl: "https://www.atm.cat/titols-tarifes/titols-i-tarifes/tarifaciosocial" },
    ],
  },

  planner: {
    walkSpeedMps: 1.2,
    walkDetourFactor: 1.3,
    footpathRadiusM: 400,
    footpathMaxNeighbours: 24,
    minTransferSeconds: 120,
    accessRadiusM: 800,
    maxTransfers: 4,
    searchWindowSeconds: 3 * 3600,
  },

  // Measured M1 coverage (scripts/measure-coverage.ts --region catalonia); see docs/entity-resolution.md.
  realtimeCoverageBaseline: coverageBaseline as RealtimeCoverageBaseline,

  // Wording from NOTICE, which quotes each publisher's terms (docs/data-licensing.md).
  attribution: [
    {
      id: "mitrams",
      text: "Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal) — datos explotados (procesados). Powered by MITRAMS.",
      url: "https://www.transportes.gob.es/",
      staticFeedIds: ["atm"],
      realtimeOperatorIds: [],
    },
    {
      id: "atm",
      text: "Font: Consorci de l'Autoritat del Transport Metropolità de l'àrea de Barcelona (ATM) / T-mobilitat.",
      url: "https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes",
      staticFeedIds: ["atm"],
      realtimeOperatorIds: [],
    },
    {
      id: "renfe",
      text: "Origen de los datos: Renfe Operadora (CC BY 4.0).",
      url: "https://data.renfe.com/legal",
      staticFeedIds: ["renfe-cercanias"],
      realtimeOperatorIds: ["renfe-rodalies"],
    },
    {
      id: "fgc",
      text: "Font: Ferrocarrils de la Generalitat de Catalunya (FGC), dadesobertes.fgc.cat.",
      url: "https://dadesobertes.fgc.cat",
      staticFeedIds: [],
      realtimeOperatorIds: ["fgc"],
    },
    {
      id: "amb",
      text: "Font: Àrea Metropolitana de Barcelona (AMB).",
      url: "https://www.amb.cat/web/area-metropolitana/dades-obertes/condicions-d-us",
      staticFeedIds: [],
      realtimeOperatorIds: ["amb"],
    },
    {
      id: "tmb",
      text: "Font: TMB.",
      url: "https://developer.tmb.cat/docs/terms-conditions",
      staticFeedIds: [],
      realtimeOperatorIds: ["tmb"],
    },
  ],
};
