import type { NetworkModule } from "../compose.js";

/**
 * Madrid's own networks (CRTM interurban and urban buses, Metro Ligero, Metro stations, EMT) and the Spanish
 * stop-name vocabulary. Cercanías comes from the Renfe network (cercanias-madrid.ts).
 * Sources, licences and the measurements behind each choice: docs/madrid.md (re-validated 2026-12-16).
 *
 * Not here, on purpose:
 * - Metro de Madrid trips: CRTM's Metro GTFS (version 20250527) expired on 2026-05-27 (Line 3 has no trips); never
 *   synthesized. Its stations and entrances come from CRTM's current ArcGIS layer instead (feed crtm-metro-stations).
 * - CRTM's copy of Cercanías: Renfe's own feed is used (it joins Renfe real-time; cercanias-madrid.ts).
 * - EMT Fuenlabrada: its licence is unresolved (docs/madrid.md).
 * - Fares: every CRTM fare file is empty and there is no GTFS-Fares v2.
 */
const CRTM_LICENCE = "https://www.crtm.es/licencia-de-uso/";
const arcgisItem = (id: string) => `https://www.arcgis.com/sharing/rest/content/items/${id}/data`;
export const madridNetwork: NetworkModule = {
  id: "madrid",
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

  staticFeeds: [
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
      filterRationale: null,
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
      filterRationale: null,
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
      ],
      // Bare numeric ids (stop 72, route 001) would collide with other feeds.
      idPrefix: "EMT_",
      trimFields: true,
      includeRouteIdPattern: null,
      excludeAgencyIds: [],
      hasFares: false,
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
      name: "Metro Ligero / Tranvía de Parla (ML1–ML4)",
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

  coverageNotes: [
    "Metro de Madrid: no valid timetable (CRTM's Metro GTFS expired on 2026-05-27) and no open live data, so there are no Metro departures or journey legs; stations and entrances (static step-free data) only.",
    "EMT Madrid timetable times are nominal: EMT runs its lines by frequency.",
    "Not in this region's data: fares (CRTM publishes none), BiciMAD, EMT Fuenlabrada (licence unresolved).",
  ],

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
  ],
};
