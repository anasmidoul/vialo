import type { RealtimeCoverageBaseline, RealtimeFeedConfig, RegionConfig, StaticFeedConfig } from "../config/types.js";
import coverageBaseline from "./castilla-y-leon.coverage-baseline.json" with { type: "json" };

/**
 * Castilla y León: city buses (Salamanca, Valladolid, Ávila, Soria), regional buses and Renfe's Cercanías of León.
 * AVE, long and medium distance trains belong to the national network, not to this region.
 * Sources, licences and the checks behind each choice: docs/castilla-y-leon.md (feeds of 2026-12-25).
 *
 * Not here, on purpose:
 * - Burgos: the city publishes a GTFS file, but its legal notice reserves all rights (licence unresolved).
 * - Segovia (city buses) and AISA (Madrid–Aranda–El Burgo de Osma): their published timetables have expired.
 * - City buses of León, Palencia, Zamora and Ponferrada, and Salamanca's metropolitan buses: no open data.
 * - Fares: no source publishes them (no GTFS-Fares v2).
 */
const nap = (mirror: string): StaticFeedConfig["sources"][number] => ({
  kind: "url",
  url: `https://files.mobilitydatabase.org/${mirror}/latest.zip`,
  auth: { kind: "none" },
});

/**
 * Settings every feed of this region shares. Ids are bare numbers or place names, so each feed has its own prefix. No other
 * region may use it: the build refuses ids in two regions (Valladolid is VLL_, because Catalonia's timetable has VAL_).
 */
const FEED = {
  trimFields: true,
  includeRouteIdPattern: null,
  excludeAgencyIds: [],
  hasFares: false,
  reportTimetableGaps: true,
  filterRationale: null,
} satisfies Partial<StaticFeedConfig>;

/** AUVASA's official GTFS-RT, published over plain HTTP at this address (docs/castilla-y-leon.md). */
const AUVASA = "http://212.170.201.204:50080/GTFSRTapi/api";
const RENFE_PLATFORM = "PLATF\\.\\(([^()]{1,8})\\)";

const live = (
  feed: Pick<RealtimeFeedConfig, "id" | "operatorId" | "kind" | "sourceLabel" | "replayFilePrefix"> & { url: string } & Partial<RealtimeFeedConfig>,
): RealtimeFeedConfig => {
  const { url, ...rest } = feed;
  const alerts = feed.kind === "alerts";
  return {
    adapter: "gtfs-rt",
    transport: { kind: "gtfs-rt-url", url },
    auth: { kind: "none" },
    ttlSeconds: alerts ? 60 : 15,
    staleAfterSeconds: alerts ? 600 : 180,
    ...rest,
  };
};

/**
 * Places whose stops are signed with another name, by city. "Hospital" or "Plaza Mayor" exists in several cities, so an
 * alias needs the city ("Plaza Mayor, Salamanca"). Longer names go first: the first one contained in the query wins.
 */
const PLACES: Record<string, Array<[places: string[], signed: string]>> = {
  Salamanca: [
    [["Plaza Mayor"], "Gran Vía"],
    [["Estación de autobuses", "Estación de buses"], "Filiberto Villalobos"],
    [["Estación de trenes", "Estación de tren", "Estación de ferrocarril", "Estación de Renfe", "Renfe"], "Paseo Estación"],
    [["Hospital Santísima Trinidad", "Hospital de la Santísima Trinidad"], "Carmelitas"],
    [["Hospital Universitario", "Hospital Clínico", "Hospital Virgen de la Vega", "Hospital"], "Paseo San Vicente s/n"],
    [["Campus Miguel de Unamuno", "Campus Unamuno"], "Tomás y Valiente"],
    [["Universidad"], "Rector Esperabé"],
  ],
  Valladolid: [
    [["Plaza Mayor"], "Plaza Fuente Dorada"],
    [["Estación de trenes", "Estación de tren", "Estación de ferrocarril", "Estación de Renfe", "Estación Campo Grande", "Renfe"], "Estación del Norte"],
    [["Universidad"], "Plaza Universidad esquina López Gómez"],
  ],
  Ávila: [
    [["Plaza del Mercado Chico", "Mercado Chico"], "Puerta del Rastro"],
    [["Catedral"], "San Segundo"],
    [["Hospital"], "Hospital Nuestra Señora de Sonsoles"],
    [["Estación de trenes", "Estación de tren", "Estación de ferrocarril", "Estación de Renfe"], "Renfe"],
  ],
  Soria: [
    [["Hospital Santa Bárbara"], "Fuente del Rey"],
    [["Estación de autobuses", "Estación de buses"], "Avenida Valladolid Estación Autobuses"],
  ],
};
const cityAliases = Object.fromEntries(
  Object.entries(PLACES).flatMap(([city, rows]) =>
    rows.flatMap(([places, signed]) =>
      places.flatMap((p) => [`${p} ${city}`, `${p} de ${city}`, `${p} en ${city}`, `${city} ${p}`].map((called) => [called, signed])),
    ),
  ),
);

export const castillaYLeon: RegionConfig = {
  id: "castilla-y-leon",
  name: "Castilla y León (city buses, regional buses, Cercanías León)",
  timezone: "Europe/Madrid",
  // Every served place except Soria, up to Madrid's box (two boxes may not overlap). Soria is east of it, so its stops are
  // found by name, not by location (docs/castilla-y-leon.md).
  bbox: [-7.1, 40.05, -4.655, 43.25],
  languages: ["es", "en"],
  stopNameVocabulary: {
    // Stops are signed with an address: "Pº. Estación s/n", "Avda. Mirat 13", "C/mno. Las Aguas fren. 12". "º" and "/"
    // separate, so "Pº" is the token "p", "C/" the token "c" and "s/n" the tokens "s" and "n".
    folds: {
      c: "calle", cl: "calle",
      av: "avenida", avda: "avenida", avd: "avenida",
      pza: "plaza", pl: "plaza", plz: "plaza",
      gta: "glorieta",
      p: "paseo", po: "paseo", pso: "paseo",
      ctra: "carretera", carr: "carretera",
      mno: "camino", cno: "camino",
      fren: "frente", fte: "frente",
      esq: "esquina",
      sta: "santa",
    },
    // "estacion" is not generic here: it is the name of a street (Paseo de la Estación). Neither is
    // "barrio": without it, Madrid's "Barrio de Salamanca" would answer stops of the city of Salamanca.
    genericTokens: [
      "calle", "avenida", "plaza", "glorieta", "paseo", "carretera", "camino",
      "s", "n", "frente", "junto", "esquina",
      "de", "del", "la", "el", "los", "las", "y", "a", "en",
    ],
  },
  cityNames: ["Castilla y León", "Ciudad Rodrigo", "Valladolid", "Salamanca", "Zamora", "Béjar", "Ávila", "Soria", "León"],
  placeAliases: {
    ...cityAliases,
    // Names that only one city has, so they need no city.
    "Hospital Santísima Trinidad": "Carmelitas",
    "Hospital Virgen de la Vega": "Paseo San Vicente s/n",
    "Campus Miguel de Unamuno": "Tomás y Valiente",
    "Campus Unamuno": "Tomás y Valiente",
    "Universidad de Salamanca": "Rector Esperabé",
    // Without a city, a train station is any stop signed "Renfe", not only León's "Estación de tren Hospitales".
    "Estación de tren Hospitales": "Hospitales",
    "Estación de trenes": "Renfe",
    "Estación de tren": "Renfe",
  },

  staticFeeds: [
    {
      ...FEED,
      id: "salamanca-urbanos",
      description: "Salamanca de Transportes GTFS (NAP dataset 1389, Mobility Database mirror mdb-2823)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_SALAMANCA_GTFS_PATH" }, nap("mdb-2823")],
      idPrefix: "SAL_",
    },
    {
      ...FEED,
      id: "valladolid-urbanos",
      description: "AUVASA GTFS, Valladolid city buses (official file, www.auvasa.es/empresa/datos-abiertos)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_VALLADOLID_GTFS_PATH" }, { kind: "url", url: `${AUVASA}/GTFSFile`, auth: { kind: "none" } }],
      idPrefix: "VLL_",
    },
    {
      ...FEED,
      id: "avila-urbanos",
      description: "AvilaBus GTFS, Ávila city buses (NAP, Mobility Database mirror mdb-2772)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_AVILA_GTFS_PATH" }, nap("mdb-2772")],
      idPrefix: "AVI_",
    },
    {
      ...FEED,
      id: "soria-urbanos",
      description: "Avanza GTFS, Soria city buses (NAP, Mobility Database mirror mdb-2818)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_SORIA_GTFS_PATH" }, nap("mdb-2818")],
      idPrefix: "SOR_",
    },
    {
      ...FEED,
      id: "viagon",
      description: "Autocares Viagón GTFS, Salamanca province (NAP, Mobility Database mirror mdb-2786)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_VIAGON_GTFS_PATH" }, nap("mdb-2786")],
      idPrefix: "VIA_",
    },
    {
      ...FEED,
      id: "autos-alvarez",
      description: "Autos Álvarez GTFS, Zamora–Sanabria (NAP, Mobility Database mirror mdb-2787)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_AUTOS_ALVAREZ_GTFS_PATH" }, nap("mdb-2787")],
      idPrefix: "ALV_",
    },
    {
      ...FEED,
      id: "ancebus",
      description: "Ancebus GTFS, Salamanca province (NAP, Mobility Database mirror mdb-2795)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_ANCEBUS_GTFS_PATH" }, nap("mdb-2795")],
      idPrefix: "ANC_",
    },
    {
      ...FEED,
      id: "renfe-cercanias-leon",
      description: "Renfe Cercanías GTFS (national), filtered to the León núcleo (route_id 47T…)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_RENFE_GTFS_PATH" }, { kind: "url", url: "https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip", auth: { kind: "none" } }],
      idPrefix: "CLE_",
      includeRouteIdPattern: "^47T",
      filterRationale: "Only the León núcleo (route_id prefix 47T) runs in this region. Other Renfe trains belong to the national network.",
    },
  ],

  realtimeFeeds: [
    live({ id: "auvasa-trip-updates", operatorId: "auvasa", kind: "trip-updates", url: `${AUVASA}/tripupdate`, sourceLabel: "AUVASA GTFS-RT TripUpdates", replayFilePrefix: "auvasa_trip_updates_" }),
    live({ id: "auvasa-alerts", operatorId: "auvasa", kind: "alerts", url: `${AUVASA}/alert`, sourceLabel: "AUVASA GTFS-RT ServiceAlerts", replayFilePrefix: "auvasa_alerts_" }),
    live({ id: "auvasa-vehicle-positions", operatorId: "auvasa", kind: "vehicle-positions", url: `${AUVASA}/vehicleposition`, sourceLabel: "AUVASA GTFS-RT VehiclePositions", replayFilePrefix: "auvasa_vehicle_positions_" }),
    live({
      id: "renfe-leon-trip-updates",
      operatorId: "renfe-cercanias-leon",
      kind: "trip-updates",
      url: "https://gtfsrt.renfe.com/trip_updates.pb",
      sourceLabel: "Renfe GTFS-RT TripUpdates (gtfsrt.renfe.com)",
      vehicleLabelPlatformPattern: RENFE_PLATFORM,
      replayFilePrefix: "renfe_trip_updates_",
    }),
    live({
      id: "renfe-leon-alerts",
      operatorId: "renfe-cercanias-leon",
      kind: "alerts",
      url: "https://gtfsrt.renfe.com/alerts.pb",
      sourceLabel: "Renfe GTFS-RT ServiceAlerts (gtfsrt.renfe.com)",
      replayFilePrefix: "renfe_alerts_",
    }),
    live({
      id: "renfe-leon-vehicle-positions",
      operatorId: "renfe-cercanias-leon",
      kind: "vehicle-positions",
      url: "https://gtfsrt.renfe.com/vehicle_positions.pb",
      sourceLabel: "Renfe GTFS-RT VehiclePositions (gtfsrt.renfe.com)",
      vehicleLabelPlatformPattern: RENFE_PLATFORM,
      replayFilePrefix: "renfe_vehicle_positions_",
    }),
  ],

  operators: [
    {
      id: "salamanca-de-transportes",
      name: "Salamanca de Transportes",
      staticIdPrefixes: ["SAL_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Salamanca de Transportes", url: "http://salamancadetransportes.com/" },
      noRealtimeReason: "Salamanca urban buses: timetable only. Salamanca de Transportes publishes no open real-time data.",
    },
    {
      id: "auvasa",
      name: "AUVASA (Valladolid)",
      staticIdPrefixes: ["VLL_"],
      realtimeFeedIds: ["auvasa-trip-updates", "auvasa-alerts", "auvasa-vehicle-positions"],
      resolution: {
        tripIdPrefix: "VLL_",
        stopIdPrefix: "VLL_",
        stopMatchByCode: false,
        delaySemantics: "absolute-times",
        strategy:
          "Direct id join: static trip/route/stop id = 'VLL_' + RT id. Predictions name the stop by its sequence in the trip (no stop_id) and give an arrival time, compared with the timetable.",
        routeIdPrefix: "VLL_",
        rtScope: null,
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "AUVASA", url: "https://www.auvasa.es" },
      noRealtimeReason: null,
    },
    {
      id: "avilabus",
      name: "AvilaBus (Ávila)",
      staticIdPrefixes: ["AVI_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "AvilaBus", url: "https://avila.avanzagrupo.com/tarifas" },
      noRealtimeReason: "Ávila urban buses: timetable only. No open real-time data was found.",
    },
    {
      id: "avanza-soria",
      name: "Avanza (Soria)",
      staticIdPrefixes: ["SOR_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Avanza Soria", url: "http://soria.avanzagrupo.com/" },
      noRealtimeReason: "Soria urban buses: timetable only. No open real-time data was found.",
    },
    {
      id: "viagon",
      name: "Autocares Viagón",
      staticIdPrefixes: ["VIA_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Autocares Viagón", url: "http://www.autocaresviagon.com/" },
      noRealtimeReason: "Autocares Viagón: timetable only. No open real-time data was found.",
    },
    {
      id: "autos-alvarez",
      name: "Autos Álvarez",
      staticIdPrefixes: ["ALV_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: null,
      noRealtimeReason: "Autos Álvarez: timetable only. No open real-time data was found.",
    },
    {
      id: "ancebus",
      name: "Ancebus",
      staticIdPrefixes: ["ANC_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Ancebus", url: "http://www.ancebus.com/" },
      noRealtimeReason: "Ancebus: timetable only. No open real-time data was found.",
    },
    {
      id: "renfe-cercanias-leon",
      name: "Cercanías León (Renfe)",
      // The León–Asunción-Universidad shuttle is published as a bus.
      labelBusRoutes: true,
      staticIdPrefixes: ["CLE_"],
      realtimeFeedIds: ["renfe-leon-trip-updates", "renfe-leon-alerts", "renfe-leon-vehicle-positions"],
      resolution: {
        tripIdPrefix: "CLE_",
        stopIdPrefix: "CLE_",
        stopMatchByCode: false,
        delaySemantics: "delay-field",
        strategy: "Direct id join: static trip/stop id = 'CLE_' + RT id, against Renfe's Cercanías GTFS.",
        routeIdPrefix: "CLE_",
        // Renfe's feed is national: León's trips are those whose trip_id starts with the núcleo code "47".
        rtScope: { tripIdPattern: "^47", routeIdPattern: "^47T", stopOnlyOutsideStoreIsOutOfScope: true },
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "Renfe Cercanías", url: "https://www.renfe.com/es/es/cercanias" },
      noRealtimeReason: null,
    },
  ],

  fares: null,
  realtimeCoverageBaseline: coverageBaseline as RealtimeCoverageBaseline,
  // As in Madrid: journeys warn about alerts on their legs.
  alertsInJourneys: true,
  coverageNotes: [
    "Castilla y León: city buses of Salamanca, Valladolid, Ávila and Soria; the regional buses of Viagón, Autos Álvarez and Ancebus; and Renfe's Cercanías of León. Other regional bus companies are not here.",
    "Live data: only Valladolid's buses (AUVASA) and Cercanías León. Everything else is timetable only. Journey plans in Valladolid use timetable times: its live times are on departure boards.",
    "No usable open timetable: the city buses of Burgos (licence unresolved), Segovia (expired), León, Palencia, Zamora and Ponferrada, and Salamanca's metropolitan buses.",
    "AVE, long and medium distance trains are not in this region's data. Neither are fares.",
    "Soria's stops are found by name or stop number, not by location.",
  ],

  planner: {
    walkSpeedMps: 1.2,
    walkDetourFactor: 1.3,
    footpathRadiusM: 400,
    footpathMaxNeighbours: 24,
    minTransferSeconds: 120,
    accessRadiusM: 800,
    maxTransfers: 4,
    // The whole journey must fit. Regional lines run a few times a day and take up to 3 h: with Madrid's 3 h window,
    // the 09:44 Cistierna–León train was not found from 08:00.
    searchWindowSeconds: 12 * 3600,
  },

  // Wording from NOTICE (entries 9 and 10).
  attribution: [
    {
      id: "mitrams",
      text: "Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal), datos explotados (procesados). Powered by MITRAMS.",
      url: "https://www.transportes.gob.es/",
      staticFeedIds: ["salamanca-urbanos", "avila-urbanos", "soria-urbanos", "viagon", "autos-alvarez", "ancebus"],
      realtimeOperatorIds: [],
    },
    {
      id: "auvasa",
      text: "Fuente: AUVASA (CC BY 3.0 ES).",
      url: "https://www.auvasa.es/empresa/datos-abiertos/",
      staticFeedIds: ["valladolid-urbanos"],
      realtimeOperatorIds: ["auvasa"],
    },
    {
      id: "renfe",
      text: "Origen de los datos: Renfe Operadora (CC BY 4.0).",
      url: "https://data.renfe.com/legal",
      staticFeedIds: ["renfe-cercanias-leon"],
      realtimeOperatorIds: ["renfe-cercanias-leon"],
    },
  ],
};
