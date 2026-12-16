/**
 * Spain national rail (and NAP coach/rail feeds when a key is configured).
 *
 * Sources and every quirk handled here are documented in docs/spain-rail.md (measured 2026-12-16):
 *  - Renfe AV/LD/MD GTFS (open, daily) under the LD_ namespace: AVE, Avlo, Avant, Alvia, Euromed,
 *    Intercity, Media Distancia, Regional, Regional Exprés, ex-FEVE MD (VRFV).
 *  - Renfe Cercanías GTFS (open, every núcleo) under CER_. Same Adif station codes as LD_, so a
 *    station served by both appears twice; the station register (estaciones.csv) joins them.
 *  - Renfe GTFS-RT: long-distance trip updates + vehicle positions through the `renfe-ld` adapter
 *    (clock offset, unreliable stop times, repeated ids); Cercanías trip updates, positions, alerts.
 *  - OUIGO and ALSA (NAP files 1766 and 1133): only with NAP_API_KEY (or a local copy); skipped
 *    when absent, and skipped when the bundle's calendar has expired. Scheduled only.
 *  - iryo: no official open feed. Not covered (an unofficial community GTFS exists; not used).
 */
import type { RegionConfig, StaticFeedConfig } from "../config/types.js";

const NAP_DOWNLOAD = "https://nap.transportes.gob.es/api/Fichero/download/";
/** NAP API v2 needs this header on every call, downloads included (verified: 401 without it, 2026-12-16). */
const NAP_AUTH = { kind: "header" as const, header: "ApiKey", envVar: "NAP_API_KEY" };

function napFeed(id: string, fileId: number, description: string, idPrefix: string, localEnv: string, tripNumbers = false): StaticFeedConfig {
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
    ...(tripNumbers ? { tripShortNameIsNumber: true } : {}),
  };
}

const RENFE_PLATFORM = "PLATF\\.\\(([^()]{1,8})\\)";

export const spainRail: RegionConfig = {
  id: "spain-rail",
  name: "Spain — national rail",
  timezone: "Europe/Madrid",
  // Peninsula and Balearics plus the French cross-border terminals (Marseille, Lyon, Toulouse).
  bbox: [-10.0, 35.5, 6.0, 46.5],
  languages: ["es", "ca", "en"],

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
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      filterRationale: null,
      tripShortNameIsNumber: true,
    },
    {
      id: "renfe-cercanias",
      description: "Renfe Cercanías GTFS, every núcleo — data.renfe.com",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_RENFE_GTFS_PATH" },
        { kind: "url", url: "https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip", auth: { kind: "none" } },
      ],
      idPrefix: "CER_",
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      filterRationale: null,
      // trips.txt has no trip_short_name; the id is service (5 chars) + train number (5 digits) + line,
      // e.g. 3049X23566C1 → 23566, the number GTFS-RT vehicle ids carry (verified on all 133,466 trips).
      tripShortNamePattern: "^.{5}(\\d{5})",
    },
    // OUIGO's trip_short_name is the train number; ALSA's is not documented as one.
    napFeed("ouigo", 1766, "OUIGO España GTFS (NAP file 1766) — needs NAP_API_KEY", "OUIGO_", "TRANSIT_MCP_OUIGO_GTFS_PATH", true),
    napFeed("alsa", 1133, "ALSA coach GTFS (NAP file 1133) — needs NAP_API_KEY", "ALSA_", "TRANSIT_MCP_ALSA_GTFS_PATH"),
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
    stopIdPrefixes: ["LD_", "CER_"],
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
      ttlSeconds: 20,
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
      ttlSeconds: 20,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT VehiclePositions, long distance (gtfsrt.renfe.com)",
      replayFilePrefix: "renfe_ld_vehicle_positions_",
    },
    {
      id: "renfe-cer-trip-updates",
      operatorId: "renfe-cercanias",
      kind: "trip-updates",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/trip_updates.pb" },
      auth: { kind: "none" },
      ttlSeconds: 15,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT TripUpdates, Cercanías (gtfsrt.renfe.com)",
      vehicleLabelPlatformPattern: RENFE_PLATFORM,
      replayFilePrefix: "renfe_trip_updates_",
    },
    {
      id: "renfe-cer-alerts",
      operatorId: "renfe-cercanias",
      kind: "alerts",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/alerts.pb" },
      auth: { kind: "none" },
      ttlSeconds: 60,
      staleAfterSeconds: 600,
      sourceLabel: "Renfe GTFS-RT ServiceAlerts, Cercanías (gtfsrt.renfe.com)",
      replayFilePrefix: "renfe_alerts_",
    },
    {
      id: "renfe-cer-vehicle-positions",
      operatorId: "renfe-cercanias",
      kind: "vehicle-positions",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/vehicle_positions.pb" },
      auth: { kind: "none" },
      ttlSeconds: 15,
      staleAfterSeconds: 180,
      sourceLabel: "Renfe GTFS-RT VehiclePositions, Cercanías (gtfsrt.renfe.com)",
      vehicleLabelPlatformPattern: RENFE_PLATFORM,
      replayFilePrefix: "renfe_vehicle_positions_",
    },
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
        stopIdPrefix: "LD_",
        stopMatchByCode: false,
        delaySemantics: "delay-field",
        strategy:
          "Direct id join: static trip/stop id = 'LD_' + RT id. Trip ids carry the calendar period's start date, not the service day: the day is inferred from the active service closest to now.",
        routeIdPrefix: "LD_",
        minResolutionRate: 0.9,
        // The feed copies one train's update to every segment variant of that train, so about 10% of
        // stop updates name a stop the variant does not call at (24 of 233 on 2026-12-16). The trip
        // delay is still right; the stop-level gate is set below that share.
        minStopTimeUpdateMatchRate: 0.8,
      },
      purchaseChannel: { label: "renfe.com", url: "https://www.renfe.com" },
      noRealtimeReason: null,
    },
    {
      id: "renfe-cercanias",
      name: "Renfe Cercanías / Rodalies",
      staticIdPrefixes: ["CER_"],
      agencyIds: ["CER_1071VC"],
      realtimeFeedIds: ["renfe-cer-trip-updates", "renfe-cer-alerts", "renfe-cer-vehicle-positions"],
      resolution: {
        tripIdPrefix: "CER_",
        stopIdPrefix: "CER_",
        stopMatchByCode: false,
        delaySemantics: "delay-field",
        strategy: "Direct id join: static trip/stop id = 'CER_' + RT id (national feed, every núcleo).",
        routeIdPrefix: "CER_",
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "renfe.com / Cercanías ticket machines", url: "https://www.renfe.com/es/es/cercanias" },
      noRealtimeReason: null,
    },
    {
      id: "ouigo",
      name: "OUIGO España",
      staticIdPrefixes: ["OUIGO_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "ouigo.com", url: "https://www.ouigo.com/es" },
      noRealtimeReason: "OUIGO publishes no open real-time feed: timetable only (NAP GTFS, loaded only when NAP_API_KEY is configured).",
    },
    {
      id: "alsa",
      name: "ALSA",
      staticIdPrefixes: ["ALSA_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "alsa.es", url: "https://www.alsa.es" },
      noRealtimeReason: "ALSA publishes no open real-time feed: timetable only (NAP GTFS, loaded only when NAP_API_KEY is configured).",
    },
  ],

  fares: null,
  coverageNotes: [
    "iryo: not covered. iryo publishes no official open timetable or live feed (an unofficial community GTFS exists and is not used).",
    "OUIGO and ALSA: timetables only, loaded from the National Access Point when the server has NAP_API_KEY; never live.",
    "Ex-FEVE lines outside the Renfe AV/LD/MD and Cercanías files (e.g. Bilbao–Santander) are not covered: their NAP file needs a key and its last public copy had expired.",
  ],
  fareUnavailable: {
    code: "no-official-price-data",
    reason:
      "No official open price data: Renfe, OUIGO, iryo and ALSA do not publish fares as open data, and Vialo does not use booking systems or private APIs, so no price is given. Check the operator's own website.",
  },

  planner: {
    walkSpeedMps: 1.2,
    walkDetourFactor: 1.3,
    // Long-distance and Cercanías halls of one station are often 100–400 m apart (Atocha, Sants).
    footpathRadiusM: 500,
    footpathMaxNeighbours: 24,
    minTransferSeconds: 300,
    accessRadiusM: 1000,
    maxTransfers: 3,
    searchWindowSeconds: 4 * 3600,
    arrivalHorizonSeconds: 16 * 3600,
    transferBuffers: [
      {
        routeIdPattern: "^LD_",
        seconds: 900,
        reason: "after a long-distance or regional train (delays and walking between halls; not a published minimum)",
      },
    ],
  },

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
      {
        operatorId: "renfe-cercanias",
        delayFromTripLevel: true,
        vehicleLabelIsTrainNumber: false,
        positionSourceLabel: "Reported position by Renfe",
        positionSourceLabels: { es: "Posición comunicada por Renfe", ca: "Posició comunicada per Renfe" },
        products: [{ routeIdPattern: "^CER_", product: "Cercanías", category: "commuter" }],
        defaultCategory: "commuter",
      },
    ],
    positionStaleAfterSeconds: 300,
    finishedGraceSeconds: 1800,
    disclaimer:
      "Timetable and live running data only: seats, availability and prices are not published openly, so nothing here says a train can be booked or what it costs.",
    disclaimerByLanguage: {
      es: "Solo horarios y datos de circulación: plazas, disponibilidad y precios no se publican en abierto, así que nada de esto indica que un tren se pueda reservar ni cuánto cuesta.",
      ca: "Només horaris i dades de circulació: places, disponibilitat i preus no es publiquen en obert, així que res d'això indica que un tren es pugui reservar ni quant costa.",
    },
  },

  journeyNotes: [
    "Timetable data, not a booking: seat availability and prices are not known (no official open data). Check with the operator before travelling.",
  ],

  attribution: [
    {
      id: "renfe",
      text: "Origen de los datos: Renfe Operadora (CC BY 4.0).",
      url: "https://data.renfe.com/legal",
      staticFeedIds: ["renfe-ld", "renfe-cercanias"],
      realtimeOperatorIds: ["renfe-ld", "renfe-cercanias"],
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
