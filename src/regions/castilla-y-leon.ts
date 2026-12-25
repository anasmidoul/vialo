import type { RegionConfig } from "../config/types.js";

/**
 * Castilla y León, starting with the urban buses of Salamanca. Other cities join this same region later.
 * Sources, licence and the checks behind each choice: docs/castilla-y-leon.md (feed of 2026-12-25).
 *
 * Not here, on purpose:
 * - Real-time data and fares: Salamanca de Transportes publishes neither as open data, and its website excludes robots.
 * - Salamanca's metropolitan buses, and the urban buses of León, Palencia, Zamora and Ponferrada: no open data.
 */
export const castillaYLeon: RegionConfig = {
  id: "castilla-y-leon",
  name: "Castilla y León (Salamanca urban buses)",
  timezone: "Europe/Madrid",
  // Salamanca city only (every published stop: lon -5.727…-5.632, lat 40.934…40.984). Widen it with each new city, and
  // never over Segovia, which is inside Madrid's box.
  bbox: [-5.8, 40.88, -5.56, 41.04],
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
      fren: "frente",
    },
    // "estacion" is not generic here: it is the name of a street (Paseo de la Estación). "barrio" is, so that Madrid's
    // "Barrio de Salamanca" is not read as a place in the city of Salamanca.
    genericTokens: [
      "calle", "avenida", "plaza", "glorieta", "paseo", "carretera", "camino", "barrio",
      "s", "n", "frente", "junto",
      "de", "del", "la", "el", "los", "las", "y", "a", "en",
    ],
  },
  cityNames: ["Salamanca"],
  // No stop is named after these places, so each one points to the street of the stops beside it. The first entry
  // contained in the query wins: longer names go first. Distances: docs/castilla-y-leon.md.
  placeAliases: {
    "Plaza Mayor": "Gran Vía",
    "Estación de autobuses": "Filiberto Villalobos",
    "Estación de buses": "Filiberto Villalobos",
    "Estación de trenes": "Paseo Estación",
    "Estación de tren": "Paseo Estación",
    "Estación de ferrocarril": "Paseo Estación",
    "Estación de Renfe": "Paseo Estación",
    Renfe: "Paseo Estación",
    "Hospital Santísima Trinidad": "Carmelitas",
    "Hospital de la Santísima Trinidad": "Carmelitas",
    "Hospital Universitario": "San Vicente",
    "Hospital Clínico": "San Vicente",
    "Hospital Virgen de la Vega": "San Vicente",
    Hospital: "San Vicente",
    "Campus Miguel de Unamuno": "Tomás y Valiente",
    "Campus Unamuno": "Tomás y Valiente",
    "Universidad de Salamanca": "Rector Esperabé",
    Universidad: "Rector Esperabé",
  },

  staticFeeds: [
    {
      id: "salamanca-urbanos",
      description: "Salamanca de Transportes GTFS (NAP dataset 1389, Mobility Database mirror mdb-2823)",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_SALAMANCA_GTFS_PATH" },
        { kind: "url", url: "https://files.mobilitydatabase.org/mdb-2823/latest.zip", auth: { kind: "none" } },
      ],
      // Bare numeric ids (stop 222, route 10011) would collide with other feeds.
      idPrefix: "SAL_",
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      // Nine special-service lines (26, 28, 93–96, 98, 99, 699) are published without any trip.
      reportTimetableGaps: true,
      filterRationale: null,
    },
  ],

  realtimeFeeds: [],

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
  ],

  fares: null,
  coverageNotes: [
    "Castilla y León: only the urban buses of the city of Salamanca so far.",
    "Not in this region's data: fares and live arrivals of Salamanca's buses, its metropolitan buses, and trains.",
  ],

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

  // Wording from NOTICE (entry 9).
  attribution: [
    {
      id: "mitrams",
      text: "Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal), datos explotados (procesados). Powered by MITRAMS.",
      url: "https://www.transportes.gob.es/",
      staticFeedIds: ["salamanca-urbanos"],
      realtimeOperatorIds: [],
    },
  ],
};
