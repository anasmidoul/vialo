import type { NetworkModule } from "./compose.js";
import type { RegionConfig, StopNameVocabulary } from "../config/types.js";
import { composeRegion } from "./compose.js";
import { cataloniaNetwork } from "./networks/catalonia.js";
import { madridNetwork } from "./networks/madrid.js";
import { renfeNetwork } from "./networks/renfe.js";

/**
 * Spain: one region for Catalonia, Madrid and national Renfe (docs/spain.md, stage 6). Renfe is read once, from
 * its national files (both under the ROD_ station namespace); Catalonia's and Madrid's own Cercanías slices
 * (rodalies.ts, cercanias-madrid.ts) are not part of it, and neither are ATM's copies of Renfe's AVE trains.
 */

/**
 * ATM's GTFS carries Renfe's high-speed trains as agency AVE_1071 (route LAV). On the 2026-12-17 service day, 115 of its 116 trips
 * were the same train in Renfe's own file (≥ 2 stop events in common) and the last was the same train number on
 * the previous timetable (1 min earlier); the route is in no ATM fare network. Renfe's copy is kept (it joins
 * Renfe live data); the AVE_ stops and their fare areas stay. ATM's REG_ regionals stay: their stops carry ATM
 * fare zones that Renfe's stations lack at 34 stations, and departure boards already list them once.
 */
const catalonia: NetworkModule = {
  ...cataloniaNetwork,
  staticFeeds: cataloniaNetwork.staticFeeds!.map((f) =>
    f.id !== "atm"
      ? f
      : {
          ...f,
          excludeAgencyIds: [...f.excludeAgencyIds, "AVE_1071"],
          filterRationale: `${f.filterRationale} High-speed trains (agency AVE_1071) excluded: Renfe's own AV/LD/MD file carries the same trains and joins Renfe real-time.`,
        },
  ),
};

/**
 * One vocabulary for Catalan, Spanish and Renfe names: each module's equivalences, folded to one token
 * (Catalan forms, so Catalan names index as before). Where the modules disagree, the larger network wins:
 * "pg" is passeig (1,020 Catalan stop names, none in Madrid; Madrid's polígono still folds from "pol") and
 * "s" stays generic (Catalan "s'", "S. Pere"; 2,005 Catalan names against 23 in Madrid).
 */
const vocabulary: StopNameVocabulary = {
  folds: {
    pl: "placa", pla: "placa", pza: "placa", plz: "placa", plaza: "placa",
    av: "avinguda", avda: "avinguda", avd: "avinguda", avenida: "avinguda",
    pg: "passeig", pso: "passeig", paseo: "passeig", p: "passeig", po: "passeig",
    c: "carrer", cl: "carrer", calle: "carrer",
    ctra: "carretera", carr: "carretera",
    st: "sant", sta: "santa", sto: "santo", stgo: "santiago",
    est: "estacio", estacion: "estacio",
    rbla: "rambla",
    gta: "glorieta", urb: "urbanizacion", pol: "poligono", dr: "doctor",
    lerida: "lleida", gerona: "girona", orense: "ourense", castellon: "castello", bilbo: "bilbao",
    seville: "sevilla", saragossa: "zaragoza", corunna: "coruna", alacant: "alicante",
  },
  genericTokens: [
    "placa", "carrer", "avinguda", "passeig", "carretera", "estacio", "glorieta", "intercambiador", "camino", "apeadero", "station",
    "de", "del", "dels", "la", "el", "les", "els", "los", "las", "l", "d", "i", "y", "a", "o", "en", "s",
  ],
};

const CATALAN = ["ca", "es", "en"];
const SPANISH = ["es", "en"];
const MADRID_OPERATORS = ["renfe-cercanias-madrid", ...madridNetwork.operators!.map((o) => o.id)];

/** The fares are ATM's (Catalonia): the other networks answer why they have none, as in their own region. */
const MADRID_NO_FARES = {
  code: "no-fare-data",
  reason: "No fare data for Madrid's networks: CRTM publishes none (its fare files are empty and there is no GTFS-Fares v2).",
};

export const spain: RegionConfig = composeRegion(
  {
    id: "spain",
    name: "Spain (Catalonia, Madrid and national Renfe)",
    timezone: "Europe/Madrid",
    // Peninsula and Balearics plus the French cross-border terminals (as spain-rail).
    bbox: [-10.0, 35.5, 6.0, 46.5],
    languages: ["es", "ca", "en"],
    // Each network's alerts keep the language order they had in their own region.
    operatorLanguages: Object.fromEntries([
      ...["renfe-rodalies", ...cataloniaNetwork.operators!.map((o) => o.id)].map((id) => [id, CATALAN]),
      ...MADRID_OPERATORS.map((id) => [id, SPANISH]),
    ]),
    fareUnavailableByOperator: Object.fromEntries([
      ...MADRID_OPERATORS.map((id) => [id, MADRID_NO_FARES]),
      ...["renfe-ld", "renfe-cercanias", "ouigo", "alsa"].map((id) => [id, renfeNetwork.fareUnavailable!]),
    ]),
    stopNameVocabulary: vocabulary,
    planner: {
      // Catalonia's and Madrid's settings, so their local searches answer as before.
      walkSpeedMps: 1.2,
      walkDetourFactor: 1.3,
      footpathRadiusM: 400,
      footpathMaxNeighbours: 24,
      minTransferSeconds: 120,
      accessRadiusM: 800,
      maxTransfers: 4,
      searchWindowSeconds: 3 * 3600,
      // Long searches (not within one area) read arrivals up to 16 h after the requested time.
      arrivalHorizonSeconds: 16 * 3600,
      areas: {
        // The regions' own boxes. localMaxKm spans each box, so every search inside one stays local, as in its region.
        list: [
          { id: "catalonia", bbox: [0.15, 40.5, 3.35, 42.9] },
          { id: "madrid", bbox: [-4.65, 39.55, -2.75, 41.2] },
        ],
        localMaxKm: 400,
      },
    },
    // Catalonia's and Madrid's lists keep their own order inside these (answers list them in config order).
    order: {
      staticFeeds: ["atm", "renfe-cercanias", "crtm-interurbanos", "crtm-urbanos", "crtm-metro-ligero", "crtm-metro-stations", "emt", "renfe-ld"],
      operators: [
        "renfe-rodalies", "fgc", "tmb", "tram", "amb", "sagales",
        "renfe-cercanias-madrid", "emt-madrid", "crtm-interurbanos", "crtm-urbanos", "metro-ligero", "metro-madrid",
      ],
      attribution: ["mitrams", "atm", "crtm", "emt", "renfe", "fgc", "amb", "tmb"],
    },
  },
  [renfeNetwork, catalonia, madridNetwork],
);
