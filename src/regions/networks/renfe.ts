/**
 * National Renfe network (and NAP coach/rail feeds when a key is configured): the Renfe layer of the
 * unified spain region (docs/spain.md); the spain-rail region serves it alone, for development and tests.
 *
 * Sources and every quirk handled here are documented in docs/spain-rail.md (measured 2026-12-16):
 *  - One Renfe station namespace: every Renfe stop is ROD_ + its Adif station code, the ids Catalonia
 *    has always used (and that carry ATM's fare zones). A station served by several files is one stop.
 *  - Renfe AV/LD/MD GTFS (open, daily): trips and routes under LD_ (AVE, Avlo, Avant, Alvia, Euromed,
 *    Intercity, Media Distancia, Regional, Regional Exprés, ex-FEVE MD (VRFV)); stops under ROD_.
 *  - Renfe Cercanías GTFS (open, every núcleo) under ROD_, attributed by núcleo to Rodalies de
 *    Catalunya (51), Cercanías Madrid (10) and Renfe Cercanías (the others).
 *  - Renfe GTFS-RT: long-distance trip updates + vehicle positions through the `renfe-ld` adapter
 *    (clock offset, unreliable stop times, repeated ids); Cercanías trip updates, positions, alerts.
 *  - OUIGO and ALSA (NAP files 1766 and 1133): only with NAP_API_KEY (or a local copy); skipped
 *    when absent, and skipped when the bundle's calendar has expired. Scheduled only: neither publishes
 *    open real-time data (docs/operators/ouigo-alsa.md, checked 2026-12-16).
 *  - iryo: no official open feed. Not covered (an unofficial community GTFS exists; not used).
 *  - Ex-FEVE metre-gauge lines: in the two Renfe files above (docs/operators/national-coverage.md, 2026-12-17).
 */
import type { OperatorConfig, RealtimeFeedConfig, StaticFeedConfig, TrainOperatorConfig } from "../../config/types.js";
import type { NetworkModule } from "../compose.js";

const NAP_DOWNLOAD = "https://nap.transportes.gob.es/api/Fichero/download/";
/** NAP API v2 needs this header on every call, downloads included (verified: 401 without it, 2026-12-16). */
const NAP_AUTH = { kind: "header" as const, header: "ApiKey", envVar: "NAP_API_KEY" };

function napFeed(id: string, fileId: number, description: string, idPrefix: string, localEnv: string, extra: Partial<StaticFeedConfig> = {}): StaticFeedConfig {
  return {
    id,
    description,
    sources: [
      { kind: "local-env", envVar: localEnv },
      { kind: "url", url: `${NAP_DOWNLOAD}${fileId}`, auth: NAP_AUTH },
    ],
    idPrefix,
    trimFields: true,
    includeRouteIdPattern: null,
    excludeAgencyIds: [],
    hasFares: false,
    filterRationale: null,
    optional: true,
    skipIfExpired: true,
    nationalLayer: true,
    ...extra,
  };
}

const RENFE_PLATFORM = "PLATF\\.\\(([^()]{1,8})\\)";

const RENFE_RT = "https://gtfsrt.renfe.com/";

/**
 * How often Renfe writes a new version of its national GTFS-RT files, measured 2026-12-19 22:4x CET (36 fetches each,
 * 5 s apart): AV/LD trip updates and vehicle positions every 15 s; the Cercanías trip-update, alert and position
 * file every 16–22 s. Renfe documents 15 s (positions), 30 s (AV/LD trip updates) and 20 s (Cercanías alerts).
 */
const LD_EVERY_S = 15;
const CERCANIAS_EVERY_S = 20;

/** Renfe's national Cercanías GTFS-RT (trip updates, alerts, positions), as read by one network operator. */
function cercaniasFeeds(operatorId: string, feedIdPrefix: string): RealtimeFeedConfig[] {
  return [
    {
      id: `${feedIdPrefix}-trip-updates`,
      operatorId,
      kind: "trip-updates",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: `${RENFE_RT}trip_updates.pb` },
      auth: { kind: "none" },
      ttlSeconds: 15,
      updateIntervalSeconds: CERCANIAS_EVERY_S,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT TripUpdates (gtfsrt.renfe.com)",
      // Renfe vehicle labels embed an informal platform, e.g. "R2N-23574-PLATF.(6)" (non-standard).
      vehicleLabelPlatformPattern: RENFE_PLATFORM,
      replayFilePrefix: "renfe_trip_updates_",
    },
    {
      id: `${feedIdPrefix}-alerts`,
      operatorId,
      kind: "alerts",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: `${RENFE_RT}alerts.pb` },
      auth: { kind: "none" },
      ttlSeconds: 20,
      updateIntervalSeconds: CERCANIAS_EVERY_S,
      staleAfterSeconds: 600,
      sourceLabel: "Renfe GTFS-RT ServiceAlerts (gtfsrt.renfe.com)",
      replayFilePrefix: "renfe_alerts_",
    },
    {
      id: `${feedIdPrefix}-vehicle-positions`,
      operatorId,
      kind: "vehicle-positions",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: `${RENFE_RT}vehicle_positions.pb` },
      auth: { kind: "none" },
      ttlSeconds: 15,
      updateIntervalSeconds: CERCANIAS_EVERY_S,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT VehiclePositions (gtfsrt.renfe.com)",
      vehicleLabelPlatformPattern: RENFE_PLATFORM,
      replayFilePrefix: "renfe_vehicle_positions_",
    },
  ];
}

/**
 * A Cercanías network operator: the trips of its núcleo (trip ids start with the núcleo code, route ids
 * with code + "T"; verified on the 2026-12-16 national file) in the shared ROD_ namespace.
 */
function cercaniasOperator(o: {
  id: string;
  name: string;
  feedIdPrefix: string;
  tripIdPattern: string;
  routeIdPattern: string;
  staticIdPrefixes: string[];
  purchaseChannel: { label: string; url: string };
}): OperatorConfig {
  return {
    id: o.id,
    name: o.name,
    staticIdPrefixes: o.staticIdPrefixes,
    realtimeFeedIds: [`${o.feedIdPrefix}-trip-updates`, `${o.feedIdPrefix}-alerts`, `${o.feedIdPrefix}-vehicle-positions`],
    resolution: {
      tripIdPrefix: "ROD_",
      stopIdPrefix: "ROD_",
      stopMatchByCode: false,
      delaySemantics: "delay-field",
      strategy: `Direct id join: static trip/stop id = 'ROD_' + RT id, within this network's scope of the national feed (trip ids matching ${o.tripIdPattern}).`,
      routeIdPrefix: "ROD_",
      rtScope: { tripIdPattern: o.tripIdPattern, routeIdPattern: o.routeIdPattern, stopOnlyOutsideStoreIsOutOfScope: true },
      minResolutionRate: 0.9,
    },
    purchaseChannel: o.purchaseChannel,
    noRealtimeReason: null,
  };
}

function cercaniasTrains(operatorId: string, routeIdPattern: string, product: string): TrainOperatorConfig {
  return {
    operatorId,
    delayFromTripLevel: true,
    vehicleLabelIsTrainNumber: false,
    positionSourceLabel: "Reported position by Renfe",
    positionSourceLabels: { es: "Posición comunicada por Renfe", ca: "Posició comunicada per Renfe" },
    products: [{ routeIdPattern, product, category: "commuter" }],
    defaultCategory: "commuter",
  };
}

export const renfeNetwork: NetworkModule = {
  id: "renfe",

  stopNameVocabulary: {
    // Exonyms and old spellings → the token the timetable uses.
    folds: {
      lerida: "lleida", gerona: "girona", orense: "ourense", castellon: "castello", bilbo: "bilbao",
      seville: "sevilla", saragossa: "zaragoza", corunna: "coruna", alacant: "alicante",
      est: "estacion", estacio: "estacion", sta: "santa", sto: "santo", stgo: "santiago",
      av: "avenida", avda: "avenida", pza: "plaza", pl: "plaza", placa: "plaza",
    },
    genericTokens: ["estacion", "apeadero", "station", "de", "del", "la", "el", "los", "las", "les", "els", "l", "d", "y", "i", "a", "o", "en"],
  },

  staticFeeds: [
    {
      id: "renfe-ld",
      description: "Renfe AV/LD/MD GTFS (AVE, Avlo, Avant, Alvia, Euromed, Intercity, Media Distancia, Regional) — data.renfe.com",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_RENFE_LD_GTFS_PATH" },
        { kind: "url", url: "https://ssl.renfe.com/gtransit/Fichero_AV_LD/google_transit.zip", auth: { kind: "none" } },
      ],
      idPrefix: "LD_",
      // One Renfe station namespace: the Cercanías file and Catalonia's ATM fare zones use ROD_ + station code.
      stopIdPrefix: "ROD_",
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      filterRationale: null,
      tripShortNameIsNumber: true,
      // A regional can also run as a Cercanías line on part of its route: one train, the Cercanías trip preferred there.
      trainIdentity: { group: "renfe", rank: 2 },
      nationalLayer: true,
    },
    {
      id: "renfe-cercanias",
      description: "Renfe Cercanías GTFS, every núcleo — data.renfe.com",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_RENFE_GTFS_PATH" },
        { kind: "url", url: "https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip", auth: { kind: "none" } },
      ],
      idPrefix: "ROD_",
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      filterRationale: null,
      // trips.txt has no trip_short_name; the id is service (5 chars) + train number (5 digits) + line,
      // e.g. 3049X23566C1 → 23566, the number GTFS-RT vehicle ids carry (verified on all 133,466 trips).
      tripShortNamePattern: "^.{5}(\\d{5})",
      trainIdentity: { group: "renfe", rank: 1 },
      // In the national layer too: a long trip's first or last leg is often a Cercanías train (and twins must meet).
      nationalLayer: true,
    },
    // trip_short_name is not read as a train number for either (docs/operators/ouigo-alsa.md, checked on the NAP files
    // of 2026-12-17): OUIGO's reads "TGV 6477", one number per train and day, but nothing in the file shows it is the
    // number riders see; ALSA's is empty. OUIGO's file ended on 2026-12-12, so skipIfExpired leaves it out until renewed.
    napFeed("ouigo", 1766, "OUIGO España GTFS (NAP file 1766) — needs NAP_API_KEY", "OUIGO_", "TRANSIT_MCP_OUIGO_GTFS_PATH"),
    napFeed("alsa", 1133, "ALSA coach GTFS (NAP file 1133) — needs NAP_API_KEY", "ALSA_", "TRANSIT_MCP_ALSA_GTFS_PATH", {
      // 29 Fuerteventura lines (681 trips) run on Canary time, outside the region's box and time zone.
      excludeStopTimezones: ["Atlantic/Canary"],
      // Not national: a coach is read where it calls (an area, or "elsewhere"); in the national layer it would add
      // every ALSA service to every long search (measured in docs/operators/ouigo-alsa.md).
      nationalLayer: false,
      // ALSA's file also carries lines that a regional feed loaded before it publishes (ATM's ALS_ lines in Catalonia,
      // CRTM concessions in Madrid): a trip verified as the same bus on every day it runs is left to the regional copy
      // (stop ids with fare zones, the consortium's timetable). Partial copies stay whole. Rule and counts in
      // docs/operators/ouigo-alsa.md.
      duplicateTrips: {
        lineLabel: "^ALSA - (.+)$",
        // A line the two files number differently, checked trip by trip in that doc (every trip passes the rule).
        labelAliases: {
          "92104": "2", // ALSA_2614 "L2 Picon Del Cura-Urb.Los Berrocales" = CRTM urbanos 9__2__104_ "2" (Paracuellos de Jarama)
        },
      },
    }),
  ],

  placeCatalogue: {
    id: "renfe-stations",
    description: "Renfe station list (estaciones.csv) — data.renfe.com",
    sources: [
      { kind: "local-env", envVar: "TRANSIT_MCP_RENFE_STATIONS_PATH" },
      { kind: "url", url: "https://ssl.renfe.com/ftransit/Fichero_estaciones/estaciones.csv", auth: { kind: "none" } },
    ],
    delimiter: ";",
    columns: { code: "CODIGO", name: "DESCRIPCION", municipality: "POBLACION", province: "PROVINCIA", group: "COMUN" },
    // ROD_: every Renfe station. REG_/AVE_: ATM's copies of Renfe stations, where ATM's GTFS is loaded.
    stopIdPrefixes: ["ROD_", "REG_", "AVE_"],
    codeWidth: 5,
    groupMeaning:
      "Renfe sells these stations as one destination (COMUN group in its station list); they are not necessarily the same place — some are in different towns.",
    optional: true,
  },

  placeAliases: {
    bcn: "barcelona",
    "madrid atocha": "atocha",
    "puerta de atocha": "madrid puerta de atocha",
    "barcelona sants": "sants",
    "donostia": "san sebastian",
    "vitoria": "vitoria gasteiz",
    "gasteiz": "vitoria gasteiz",
    "iruna": "pamplona",
    "elx": "elche",
    "a coruna": "coruna",
    "la coruna": "coruna",
  },

  realtimeFeeds: [
    {
      id: "renfe-ld-trip-updates",
      operatorId: "renfe-ld",
      kind: "trip-updates",
      adapter: "renfe-ld",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/trip_updates_LD.pb" },
      auth: { kind: "none" },
      ttlSeconds: 15,
      updateIntervalSeconds: LD_EVERY_S,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT TripUpdates, long distance (gtfsrt.renfe.com)",
      replayFilePrefix: "renfe_ld_trip_updates_",
    },
    {
      id: "renfe-ld-vehicle-positions",
      operatorId: "renfe-ld",
      kind: "vehicle-positions",
      adapter: "renfe-ld",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/vehicle_positions_LD.pb" },
      auth: { kind: "none" },
      ttlSeconds: 15,
      updateIntervalSeconds: LD_EVERY_S,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT VehiclePositions, long distance (gtfsrt.renfe.com)",
      replayFilePrefix: "renfe_ld_vehicle_positions_",
    },
    // Cercanías: one national feed per kind, read by each network operator within its scope (fetched once).
    ...cercaniasFeeds("renfe-rodalies", "renfe"),
    ...cercaniasFeeds("renfe-cercanias-madrid", "renfe-madrid"),
    ...cercaniasFeeds("renfe-cercanias", "renfe-cer"),
  ],

  operators: [
    {
      id: "renfe-ld",
      name: "Renfe AV/LD/MD",
      staticIdPrefixes: ["LD_"],
      agencyIds: ["LD_1071"],
      realtimeFeedIds: ["renfe-ld-trip-updates", "renfe-ld-vehicle-positions"],
      resolution: {
        tripIdPrefix: "LD_",
        // Stations are shared with Cercanías (one Renfe station namespace, ROD_ + station code).
        stopIdPrefix: "ROD_",
        stopMatchByCode: false,
        delaySemantics: "delay-field",
        strategy:
          "Direct id join: static trip id = 'LD_' + RT id, stop id = 'ROD_' + RT id. Trip ids carry the calendar period's start date, not the service day: the day is inferred from the active service closest to now.",
        routeIdPrefix: "LD_",
        minResolutionRate: 0.9,
        // The feed copies one train's update to every segment variant of that train, so about 10% of
        // stop updates name a stop the variant does not call at (24 of 233 on 2026-12-16). The trip
        // delay is still right; the stop-level gate is set below that share.
        minStopTimeUpdateMatchRate: 0.8,
        // Renfe rewrites these ids in its daily file (2026-12-17: 0 of 220 live ids in the 16th's file, 220 by number
        // + variant, 218 with the same timetable): one missed rebuild keeps live data; two give no live data.
        datedTripId: { pattern: "^((\\d{5})\\d)\\d{4}-\\d{2}-\\d{2}$", maxFileAgeHours: 48 },
      },
      purchaseChannel: { label: "renfe.com", url: "https://www.renfe.com" },
      noRealtimeReason: null,
      // One route per origin–destination pair ("AVE" Madrid–Barcelona, "AVE" Madrid–Figueres…): lines_at_stop lists one
      // line per product (AVE, AVLO, Alvia, Intercity…), never 18 "AVE".
      groupLinesByShortName: true,
    },
    // Cercanías by network: each núcleo keeps its own live-data gates (a Madrid outage never marks
    // Rodalies unreliable) on the one national feed, scoped by the núcleo code that starts trip ids.
    {
      ...cercaniasOperator({
        id: "renfe-rodalies",
        name: "Rodalies de Catalunya (Renfe)",
        feedIdPrefix: "renfe",
        tripIdPattern: "^51",
        routeIdPattern: "^51T",
        staticIdPrefixes: ["ROD_51"],
        purchaseChannel: { label: "T-mobilitat / Rodalies ticket machines", url: "https://t-mobilitat.cat" },
      }),
      // Renfe's file has a route per service pattern of a line (8 "R2" at Barcelona Sants): lines_at_stop lists one R2
      // with every destination. Only in this national region: the catalonia region's Rodalies (rodalies.ts) is unchanged.
      groupLinesByShortName: true,
    },
    cercaniasOperator({
      id: "renfe-cercanias-madrid",
      name: "Cercanías Madrid (Renfe)",
      feedIdPrefix: "renfe-madrid",
      tripIdPattern: "^10",
      routeIdPattern: "^10T",
      staticIdPrefixes: ["ROD_10"],
      purchaseChannel: { label: "Renfe Cercanías / tarjeta transporte público", url: "https://www.renfe.com/es/es/cercanias/cercanias-madrid" },
    }),
    cercaniasOperator({
      id: "renfe-cercanias",
      name: "Renfe Cercanías",
      feedIdPrefix: "renfe-cer",
      tripIdPattern: "^(?!51|10)",
      routeIdPattern: "^(?!51T|10T)",
      staticIdPrefixes: ["ROD_"],
      purchaseChannel: { label: "renfe.com / Cercanías ticket machines", url: "https://www.renfe.com/es/es/cercanias" },
    }),
    {
      id: "ouigo",
      name: "OUIGO España",
      staticIdPrefixes: ["OUIGO_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "ouigo.com", url: "https://www.ouigo.com/es" },
      noRealtimeReason:
        "OUIGO publishes no open real-time data (no live departures, delays, cancellations, positions or alerts): timetable only (NAP GTFS, loaded only when NAP_API_KEY is configured).",
    },
    {
      id: "alsa",
      name: "ALSA",
      staticIdPrefixes: ["ALSA_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "alsa.es", url: "https://www.alsa.es" },
      noRealtimeReason:
        "ALSA publishes no open real-time data (no live departures, delays, cancellations, positions or alerts): timetable only (NAP GTFS, loaded only when NAP_API_KEY is configured).",
    },
  ],

  coverageNotes: [
    "iryo: not covered. iryo trains are not in Vialo's timetables, journeys or live data: iryo publishes no official open timetable or live feed (the National Access Point lists iryo as an operator with no dataset; nothing on datos.gob.es or data.renfe.com; checked 2026-12-17; an unofficial community GTFS exists and is not used).",
    "OUIGO (NAP file 1766) and ALSA (NAP file 1133): timetables only, and only when the server has NAP_API_KEY (both National Access Point downloads need it); without it neither is loaded and no OUIGO train or ALSA coach is answered. An expired file is not loaded either (coverage_report then lists it as NOT loaded, expired): OUIGO's current NAP file ended on 2026-12-12 and the NAP publishes no newer OUIGO timetable (checked 2026-12-17), so no OUIGO train is answered. ALSA's Canary Islands lines are left out (another time zone). Never live: neither publishes open live departures, delays, cancellations, vehicle positions or alerts.",
    "ALSA publishes stops where a coach only sets down or only picks up passengers: journeys never board or leave a coach there and departure boards leave out a coach that only sets down, but a board does not say at which later stops a departing coach only sets down, and lines_at_stop lists a line that only sets down here without saying so.",
    "Ex-FEVE metre-gauge lines are covered through Renfe's own files (checked 2026-12-17): the regional trains (Bilbao–Santander, Santander–Oviedo, Oviedo–Llanes, Oviedo–Ferrol, Ferrol–Ribadeo, Bilbao–León) are in the AV/LD/MD timetable with a live delay per train, and the Cercanías lines of Asturias, Cantabria, Bilbao, Ferrol, León and Cartagena–Los Nietos are in the Cercanías timetable with live delays, positions and alerts where Renfe publishes them. Tourist trains (e.g. Transcantábrico) are not covered.",
  ],
  fareUnavailable: {
    code: "no-official-price-data",
    reason:
      "No official open price data: Renfe, OUIGO, iryo and ALSA do not publish fares as open data, and Vialo does not use booking systems or private APIs, so no price is given. Check the operator's own website.",
  },

  transferBuffers: [
    {
      routeIdPattern: "^LD_",
      seconds: 900,
      reason: "after a long-distance or regional train (delays and walking between halls; not a published minimum)",
    },
  ],

  trains: {
    operators: [
      {
        operatorId: "renfe-ld",
        delayFromTripLevel: true,
        vehicleLabelIsTrainNumber: true,
        positionSourceLabel: "Reported position by Renfe",
        positionSourceLabels: { es: "Posición comunicada por Renfe", ca: "Posició comunicada per Renfe" },
        // Route id = origin + destination station code + product suffix. Suffix → product as observed
        // against Renfe's own map (140 of 151 trains, 2026-12-16); unmatched routes use the GTFS label.
        products: [
          { routeIdPattern: "AV006$", product: "AVE", category: "high-speed" },
          { routeIdPattern: "AV016$", product: "AVE Internacional", category: "high-speed" },
          { routeIdPattern: "LC112$", product: "Avlo", category: "high-speed" },
          { routeIdPattern: "GL012$", product: "Euromed", category: "high-speed" },
          { routeIdPattern: "AV008$", product: "Avant", category: "high-speed" },
          { routeIdPattern: "GL023$", product: "Alvia", category: "long-distance" },
          { routeIdPattern: "GL026$", product: "Intercity", category: "long-distance" },
          { routeIdPattern: "VRX$", product: "Media Distancia", category: "regional" },
          { routeIdPattern: "VRFV$", product: "Media Distancia (ancho métrico)", category: "regional" },
          { routeIdPattern: "VRE$", product: "Regional Exprés", category: "regional" },
          { routeIdPattern: "VRR$", product: "Regional", category: "regional" },
        ],
        defaultCategory: "regional",
      },
      cercaniasTrains("renfe-rodalies", "^ROD_51T", "Rodalies"),
      cercaniasTrains("renfe-cercanias-madrid", "^ROD_10T", "Cercanías"),
      cercaniasTrains("renfe-cercanias", "^ROD_", "Cercanías"),
    ],
    positionStaleAfterSeconds: 300,
    finishedGraceSeconds: 1800,
    disclaimer:
      "Renfe trains only: OUIGO and iryo trains are not covered (neither publishes open live data, and OUIGO's timetable does not confirm its train numbers). " +
      "Timetable and live running data only: seats, availability and prices are not published openly, so nothing here says a train can be booked or what it costs.",
    disclaimerByLanguage: {
      es: "Solo trenes de Renfe: los de OUIGO e iryo no están incluidos (ninguno publica datos abiertos en tiempo real y el horario de OUIGO no confirma sus números de tren). Solo horarios y datos de circulación: plazas, disponibilidad y precios no se publican en abierto, así que nada de esto indica que un tren se pueda reservar ni cuánto cuesta.",
      ca: "Només trens de Renfe: els d'OUIGO i iryo no hi són (cap dels dos publica dades obertes en temps real i l'horari d'OUIGO no en confirma els números de tren). Només horaris i dades de circulació: places, disponibilitat i preus no es publiquen en obert, així que res d'això indica que un tren es pugui reservar ni quant costa.",
    },
  },

  // Only with a long-distance, OUIGO or ALSA leg: elsewhere (e.g. Rodalies in Catalonia) the region's own fares answer.
  journeyNotes: [
    {
      text: "Timetable data, not a booking: seat availability and prices are not known (no official open data). Check with the operator before travelling.",
      operatorIds: ["renfe-ld", "ouigo", "alsa"],
    },
  ],

  attribution: [
    {
      id: "renfe",
      text: "Origen de los datos: Renfe Operadora (CC BY 4.0).",
      url: "https://data.renfe.com/legal",
      staticFeedIds: ["renfe-ld", "renfe-cercanias"],
      realtimeOperatorIds: ["renfe-ld", "renfe-rodalies", "renfe-cercanias-madrid", "renfe-cercanias"],
    },
    {
      id: "mitrams",
      text: "Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal) — datos explotados (procesados). Powered by MITRAMS.",
      url: "https://www.transportes.gob.es/",
      staticFeedIds: ["ouigo", "alsa"],
      realtimeOperatorIds: [],
    },
  ],
};
