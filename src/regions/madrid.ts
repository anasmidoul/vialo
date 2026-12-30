import type { RealtimeCoverageBaseline, RegionConfig } from "../config/types.js";
import coverageBaseline from "./madrid.coverage-baseline.json" with { type: "json" };

/**
 * Comunidad de Madrid — the second region. Everything Madrid-specific lives here (and in the EMT adapter).
 * Sources, licences and the measurements behind each choice: docs/madrid.md (re-validated 2026-12-16).
 *
 * Not here, on purpose:
 * - Metro de Madrid trips: CRTM's Metro GTFS (version 20250527) expired on 2026-05-27 (Line 3 has no trips); never
 *   synthesized. Its stations and entrances come from CRTM's current ArcGIS layer instead (feed crtm-metro-stations).
 * - CRTM's copy of Cercanías: Renfe's own feed is used (it joins Renfe real-time).
 * - EMT Fuenlabrada: its licence is unresolved (docs/madrid.md).
 * - Fares: every CRTM fare file is empty and there is no GTFS-Fares v2.
 */
const CRTM_LICENCE = "https://www.crtm.es/licencia-de-uso/";
const arcgisItem = (id: string) => `https://www.arcgis.com/sharing/rest/content/items/${id}/data`;

/**
 * Read in CRTM's files on 2026-12-30: most lines keep a working day's service on these holidays (Metro Ligero 974 trips
 * on 1 January, 467 on a Sunday). To review when CRTM publishes its 2027 calendar.
 */
const HOLIDAYS_NOT_IN_CRTM = { dates: ["20270101", "20270106"] };

export const madrid: RegionConfig = {
  id: "madrid",
  name: "Comunidad de Madrid (CRTM, EMT, Renfe Cercanías; Metro de Madrid stations only, no times)",
  timezone: "Europe/Madrid",
  // From every served stop of the ingested feeds (2026-12-16: lon -4.581…-2.825, lat 39.604…41.132; CRTM
  // interurban lines reach Guadalajara, Toledo, Segovia and Ávila), padded by about 5 km.
  bbox: [-4.65, 39.55, -2.75, 41.2],
  languages: ["es", "en"],
  stopNameVocabulary: {
    // CRTM writes names in upper case with abbreviations ("AV.ESPAÑA-VELÁZQUEZ", "PZA.MATADERO", "PºCHOPERA",
    // "CºNOBLEJAS", "EST.GETAFE"); "º" separates, so "Pº" is the token "p" and "Cº" the token "c".
    folds: {
      c: "calle", cl: "calle",
      av: "avenida", avda: "avenida", avd: "avenida",
      pza: "plaza", pl: "plaza", plz: "plaza",
      gta: "glorieta",
      p: "paseo", po: "paseo", pso: "paseo",
      ctra: "carretera", carr: "carretera",
      est: "estacion",
      urb: "urbanizacion",
      pol: "poligono", pg: "poligono",
      sta: "santa",
      s: "san",
      dr: "doctor",
    },
    // Optional in a query, rank-only: "Plaza de Castilla" also finds "Intercambiador de Plaza de Castilla".
    // "c" folds to calle although CRTM's "Cº" is camino: both are generic, so neither excludes a stop.
    genericTokens: [
      "calle", "avenida", "plaza", "glorieta", "paseo", "carretera", "estacion", "intercambiador", "camino",
      "de", "del", "la", "el", "los", "las", "y", "a", "en",
    ],
  },
  cityNames: ["Comunidad de Madrid", "Madrid"],
  // The stations are signed "Sol", "Aeropuerto T4", "Feria de Madrid". The full names only match two bus stops of a
  // street in another town and the airport's cargo terminal.
  placeAliases: {
    "Puerta del Sol": "Sol",
    "Aeropuerto Adolfo Suárez Madrid-Barajas": "Aeropuerto",
    "Aeropuerto Madrid-Barajas": "Aeropuerto",
    "Aeropuerto de Barajas": "Aeropuerto",
    "Aeropuerto Barajas": "Aeropuerto",
    "Barajas T1": "Aeropuerto T1",
    "Barajas T2": "Aeropuerto T2",
    "Barajas T3": "Aeropuerto T3",
    "Barajas T4": "Aeropuerto T4",
    IFEMA: "Feria de Madrid",
  },
  // est_90_…: interchanges, all with Metro entrances (checked 2026-12-30).
  networkWords: { metro: ["est_4_", "est_90_"], Renfe: ["REN_"] },

  staticFeeds: [
    {
      id: "renfe-cercanias-madrid",
      description: "Renfe Cercanías GTFS (national), filtered to the Cercanías Madrid núcleo (route_id 10T…)",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_RENFE_GTFS_PATH" },
        { kind: "url", url: "https://ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip", auth: { kind: "none" } },
      ],
      // Renfe stop ids are bare 5-digit numbers: 7 of them are also EMT stop ids (checked 2026-12-16).
      idPrefix: "REN_",
      trimFields: true,
      includeRouteIdPattern: "^10T",
      excludeAgencyIds: [],
      hasFares: false,
      // Coverage audit F10–F13: lines without trips and weekday lapses are reported in answers (store/gaps.ts).
      reportTimetableGaps: true,
      filterRationale: "Only the Cercanías Madrid núcleo (route_id prefix 10T) is in scope for this region. CRTM's copy of these trips is not used: Renfe's own feed joins Renfe real-time.",
    },
    {
      id: "crtm-interurbanos",
      description: "CRTM GTFS — red de autobuses interurbanos (M89), ArcGIS item 885399f83408473c8d815e40c5e702b7",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_MADRID_INTERURBANOS_GTFS_PATH" },
        { kind: "url", url: arcgisItem("885399f83408473c8d815e40c5e702b7"), auth: { kind: "none" } },
      ],
      // CRTM ids are mode-namespaced (routes 8__/8_N_, stops par_8_*, stations est_90_*): no prefix needed.
      idPrefix: null,
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      // Coverage audit F10–F13: lines without trips and weekday lapses are reported in answers (store/gaps.ts).
      reportTimetableGaps: true,
      holidaysNotInTimetable: HOLIDAYS_NOT_IN_CRTM,
      filterRationale: null,
      // Checked 2026-12-16: 5,787 trips repeat an earlier one field for field (route, service, headsign, direction, stops, times; only the
      // trip_id differs), so boards listed e.g. two 628 buses at Moncloa at 22:05.
      dropIdenticalTrips: true,
      // Coverage audit (docs/research/madrid-coverage-audit.md) F14–F16, checked 2026-12-17: most repeated departures are one run
      // published under two services that both run that day (times within 2 s), and some hops are impossible (e.g. about 31 km in
      // under 5 minutes). No CRTM real-time feed joins these trip ids, so trips may be narrowed and split (store/repair.ts).
      timetableRepair: { nearDuplicateSeconds: 2, implausibleHops: { minKm: 3, maxKmh: 150 } },
    },
    {
      id: "crtm-urbanos",
      description: "CRTM GTFS — autobuses urbanos de otros municipios (M9), ArcGIS item 357e63c2904f43aeb5d8a267a64346d8",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_MADRID_URBANOS_GTFS_PATH" },
        { kind: "url", url: arcgisItem("357e63c2904f43aeb5d8a267a64346d8"), auth: { kind: "none" } },
      ],
      // Its stops.txt is the interurban one (byte-identical on 2026-12-16): the stops are already there and are
      // counted as merged; the urban routes are attached to them.
      idPrefix: null,
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      // Coverage audit F10–F13: lines without trips and weekday lapses are reported in answers (store/gaps.ts).
      reportTimetableGaps: true,
      townInRouteId: "__(\\d{3})_$",
      holidaysNotInTimetable: HOLIDAYS_NOT_IN_CRTM,
      filterRationale: null,
      // As crtm-interurbanos: 1,008 repeated trips on 2026-12-16.
      dropIdenticalTrips: true,
      timetableRepair: { nearDuplicateSeconds: 2, implausibleHops: { minKm: 3, maxKmh: 150 } },
    },
    {
      id: "crtm-metro-ligero",
      description: "CRTM GTFS — Metro Ligero ML1–ML4 (M10; ML4 = Tranvía de Parla), ArcGIS item aaed26cc0ff64b0c947ac0bc3e033196",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_MADRID_METRO_LIGERO_GTFS_PATH" },
        { kind: "url", url: arcgisItem("aaed26cc0ff64b0c947ac0bc3e033196"), auth: { kind: "none" } },
      ],
      idPrefix: null,
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      // Coverage audit F10–F13: lines without trips and weekday lapses are reported in answers (store/gaps.ts).
      reportTimetableGaps: true,
      holidaysNotInTimetable: HOLIDAYS_NOT_IN_CRTM,
      filterRationale: null,
    },
    {
      // Stops only: stations and entrances generated from CRTM's open ArcGIS layer M4_Red by
      // src/regions/madrid-metro-stations.ts (the Vercel build runs it before ingest). No trips: see the header.
      id: "crtm-metro-stations",
      description:
        "Metro de Madrid stations and entrances, stops only (generated from CRTM ArcGIS M4_Red: run `npx tsx src/regions/madrid-metro-stations.ts <dir>` and set TRANSIT_MCP_MADRID_METRO_STATIONS_PATH)",
      sources: [{ kind: "local-env", envVar: "TRANSIT_MCP_MADRID_METRO_STATIONS_PATH" }],
      idPrefix: null,
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      filterRationale: null,
      stopAccess: "expose",
    },
    {
      id: "emt",
      description: "EMT Madrid GTFS (datos.emtmadrid.es)",
      sources: [
        { kind: "local-env", envVar: "TRANSIT_MCP_MADRID_EMT_GTFS_PATH" },
        {
          kind: "url",
          url: "https://datos.emtmadrid.es/dataset/9b23259a-4491-494b-9695-36a7709b2c12/resource/3cba2058-9833-422c-a704-bf992d31d2ee/download/gtfs_emt.zip",
          auth: { kind: "none" },
        },
        // CRTM's copy of the same file (red de EMT, M6): same ids and, on 2026-12-30, the same trips per day as EMT's
        // own file of 19 December. Older, so only used when EMT's own cannot be.
        { kind: "url", url: arcgisItem("868df0e58fca47e79b942902dffd7da0"), auth: { kind: "none" } },
      ],
      // EMT's file of 2026-12-30 had 1,208 trips on a working day (38,396 the week before) and 17,009 on a Sunday. A
      // normal file has at least half of the busiest day's trips on every day.
      minDayShare: 0.25,
      // Bare numeric ids (stop 72, route 001) would collide with other feeds.
      idPrefix: "EMT_",
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
      // Coverage audit F10–F13: lines without trips and weekday lapses are reported in answers (store/gaps.ts).
      reportTimetableGaps: true,
      // Checked 2026-12-16: every trip is also listed in frequencies.txt with an hourly band (e.g. line 1 weekdays
      // 09:00–13:59, 720 s) while stop_times.txt already lists each run with its own times (09:02, 09:14, 09:25…).
      // Expanding the bands would multiply the trips (about 1.9 M) and invent runs.
      frequencies: "ignore",
      // EMT runs by headway: the published times are nominal.
      scheduleKind: "headway-band",
      filterRationale:
        "EMT lists every run in stop_times.txt and also the headway band it belongs to in frequencies.txt; the bands are not expanded (each run is kept as published) and the times are nominal, because EMT runs its lines by frequency.",
    },
  ],

  realtimeFeeds: [
    {
      id: "renfe-madrid-trip-updates",
      operatorId: "renfe-cercanias-madrid",
      kind: "trip-updates",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://gtfsrt.renfe.com/trip_updates.pb" },
      auth: { kind: "none" },
      ttlSeconds: 15,
      staleAfterSeconds: 180,
      // Renfe's shared feed sometimes publishes a snapshot without the Madrid network (3 of 13 in 4 min on
      // 2026-12-16; docs/madrid.md): keep the last complete one, at most staleAfterSeconds old.
      holdLastCompleteSnapshot: { minTripsInLastComplete: 10, minShareOfLastComplete: 0.5 },
      sourceLabel: "Renfe GTFS-RT TripUpdates (gtfsrt.renfe.com)",
      // Renfe vehicle labels embed an informal platform, e.g. "C10-75348-PLATF.(8)" (non-standard).
      vehicleLabelPlatformPattern: "PLATF\\.\\(([^()]{1,8})\\)",
      replayFilePrefix: "renfe_trip_updates_",
    },
    {
      id: "renfe-madrid-alerts",
      operatorId: "renfe-cercanias-madrid",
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
      id: "renfe-madrid-vehicle-positions",
      operatorId: "renfe-cercanias-madrid",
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
      id: "emt-alerts",
      operatorId: "emt-madrid",
      kind: "alerts",
      adapter: "gtfs-rt",
      transport: { kind: "gtfs-rt-url", url: "https://openapi.emtmadrid.es/v1/bus/servicealerts/proto" },
      auth: { kind: "none" },
      // Observed 2026-12-16: the header was 3–14 s old when fetched (generated on request), 109 alerts, most of
      // them planned changes. On demand, one request per 120 s at most; older than 10 min = stale.
      ttlSeconds: 120,
      staleAfterSeconds: 600,
      sourceLabel: "EMT Madrid GTFS-RT ServiceAlerts (openapi.emtmadrid.es)",
      replayFilePrefix: "emt_alerts_",
    },
    {
      id: "emt-arrivals",
      operatorId: "emt-madrid",
      kind: "stop-arrivals",
      // UNVERIFIED (no real keyed response yet): its answers are never shown as live. See docs/emt-credentials.md.
      adapter: "emt-arrivals",
      transport: { kind: "rest", baseUrl: "https://openapi.emtmadrid.es" },
      auth: {
        kind: "login",
        sets: [
          [
            { name: "email", envVar: "EMT_EMAIL" },
            { name: "password", envVar: "EMT_PASSWORD" },
          ],
          [
            { name: "XClientId", envVar: "EMT_CLIENT_ID" },
            { name: "passKey", envVar: "EMT_PASS_KEY" },
          ],
        ],
        optional: [{ name: "XApiKey", envVar: "EMT_API_KEY" }],
      },
      ttlSeconds: 20,
      staleAfterSeconds: 120,
      sourceLabel: "EMT Madrid MobilityLabs bus arrivals (openapi.emtmadrid.es; source: EMT)",
      stopIdPrefixes: ["EMT_"],
    },
  ],

  operators: [
    {
      id: "renfe-cercanias-madrid",
      name: "Cercanías Madrid (Renfe)",
      // Audit T7 (F9): Renfe publishes C9 Cercedilla–Cotos as a bus (works; a seat reservation is needed, per its alert).
      labelBusRoutes: true,
      staticIdPrefixes: ["REN_"],
      realtimeFeedIds: ["renfe-madrid-trip-updates", "renfe-madrid-alerts", "renfe-madrid-vehicle-positions"],
      resolution: {
        tripIdPrefix: "REN_",
        stopIdPrefix: "REN_",
        stopMatchByCode: false,
        delaySemantics: "delay-field",
        strategy:
          "Direct id join: static trip/stop id = 'REN_' + RT id, against the Renfe Cercanías GTFS ingested under the REN_ namespace.",
        routeIdPrefix: "REN_",
        // The Renfe feed is national. Cercanías Madrid trips are exactly those whose trip_id starts with the núcleo
        // code "10" (⇔ static route_id 10T…; checked on the 2026-12-16 static feed: 130/130 trip updates joined).
        rtScope: { tripIdPattern: "^10", routeIdPattern: "^10T", stopOnlyOutsideStoreIsOutOfScope: true },
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "Renfe Cercanías / tarjeta transporte público", url: "https://www.renfe.com/es/es/cercanias/cercanias-madrid" },
      noRealtimeReason: null,
    },
    {
      id: "emt-madrid",
      name: "EMT Madrid buses (EMT)",
      staticIdPrefixes: ["EMT_"],
      realtimeFeedIds: ["emt-alerts", "emt-arrivals"],
      resolution: {
        // Alerts name lines (route_id) only; their stop ids are empty. Arrivals are keyed by stop code, which equals
        // stop_id for all 4,943 EMT stops (2026-12-15 GTFS); the match is limited to EMT's own stops (feed stopIdPrefixes).
        tripIdPrefix: null,
        stopIdPrefix: "EMT_",
        stopMatchByCode: true,
        delaySemantics: "delay-field",
        strategy:
          "Alerts: route join, static route id = 'EMT_' + RT route_id (EMT's own GTFS ingested under EMT_); EMT alerts name lines only (empty stop ids are ignored). Arrivals (MobilityLabs, keyed): stop-level only, by stop code (= EMT stop_id) among EMT stops, lines by short name; the response format is unverified, so they are never shown as live. No trip-level real-time: EMT publishes no open GTFS-RT TripUpdates.",
        routeIdPrefix: "EMT_",
        rtScope: null,
        minResolutionRate: 0.9,
      },
      purchaseChannel: { label: "EMT Madrid / tarjeta transporte público", url: "https://www.emtmadrid.es" },
      noRealtimeReason:
        "EMT Madrid: timetable times are nominal (EMT runs by frequency). Live service alerts come from EMT's open feed. Live bus arrival predictions need EMT MobilityLabs credentials on the server, and their format has not yet been verified against real responses, so they are never shown as live: departures are scheduled-only.",
    },
    {
      id: "crtm-interurbanos",
      name: "Autobuses interurbanos (CRTM)",
      // CRTM's GTFS names no operating company (agency is always CRTM): lines are attributed by route id.
      staticIdPrefixes: ["8_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Tarjeta transporte público (CRTM)", url: "https://www.crtm.es" },
      noRealtimeReason:
        "Interurban buses (CRTM): timetable only. CRTM publishes no open real-time data (its live data goes only to Google Maps).",
    },
    {
      id: "crtm-urbanos",
      name: "Autobuses urbanos de otros municipios (CRTM)",
      staticIdPrefixes: ["9_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Tarjeta transporte público (CRTM)", url: "https://www.crtm.es" },
      noRealtimeReason:
        "Urban buses outside Madrid city (CRTM): timetable only. CRTM publishes no open real-time data.",
    },
    {
      id: "metro-ligero",
      // "(Metro Ligero: …)" gives answers the short label "Metro Ligero", never "Metro" (audit F26: not Metro de Madrid).
      name: "Metro ligero y tranvía de Parla (Metro Ligero: ML1–ML4)",
      staticIdPrefixes: ["10__", "par_10_", "est_10_", "acc_10_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Tarjeta transporte público (CRTM)", url: "https://www.crtm.es" },
      noRealtimeReason: "Metro Ligero and Tranvía de Parla: timetable only. No open real-time source.",
    },
    {
      id: "metro-madrid",
      name: "Metro de Madrid",
      // Stations and entrances only (feed crtm-metro-stations); the prefixes of CRTM's Metro GTFS, so a valid one fits.
      staticIdPrefixes: ["4__", "par_4_", "est_4_", "acc_4_"],
      realtimeFeedIds: [],
      resolution: null,
      purchaseChannel: { label: "Tarjeta transporte público (CRTM)", url: "https://www.metromadrid.es" },
      noRealtimeReason:
        "Metro de Madrid: no valid timetable and no open real-time data. CRTM's Metro GTFS expired on 2026-05-27 and has not been republished, so Metro has no departures and no journey legs here; stations and entrances (with static step-free information) come from CRTM's open network data.",
    },
  ],

  fares: null,
  realtimeCoverageBaseline: coverageBaseline as RealtimeCoverageBaseline,
  // Audit T9: journeys warn about alerts on their legs (Madrid first; other regions unchanged).
  alertsInJourneys: true,
  coverageNotes: [
    "Metro de Madrid: no valid timetable (CRTM's Metro GTFS expired on 2026-05-27) and no open live data, so there are no Metro departures or journey legs; stations and entrances (static step-free data) only.",
    "EMT Madrid timetable times are nominal: EMT runs its lines by frequency.",
    "Not in this region's data: fares (CRTM publishes none), BiciMAD, EMT Fuenlabrada (licence unresolved).",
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

  // Wording from NOTICE, which quotes each publisher's terms (docs/data-licensing.md, docs/madrid.md).
  attribution: [
    {
      id: "crtm",
      text: "Powered by CRTM (www.crtm.es) — datos explotados (procesados).",
      url: CRTM_LICENCE,
      staticFeedIds: ["crtm-interurbanos", "crtm-urbanos", "crtm-metro-ligero", "crtm-metro-stations"],
      realtimeOperatorIds: [],
    },
    {
      id: "emt",
      text: "Powered by EMT de Madrid (www.emtmadrid.es).",
      url: "https://mobilitylabs.emtmadrid.es/sip/terms-of-use",
      staticFeedIds: ["emt"],
      realtimeOperatorIds: ["emt-madrid"],
    },
    {
      id: "renfe",
      text: "Origen de los datos: Renfe Operadora (CC BY 4.0).",
      url: "https://data.renfe.com/legal",
      staticFeedIds: ["renfe-cercanias-madrid"],
      realtimeOperatorIds: ["renfe-cercanias-madrid"],
    },
  ],
};
