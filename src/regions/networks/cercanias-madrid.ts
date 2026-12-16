import type { NetworkModule } from "../compose.js";

/**
 * Cercanías Madrid: Renfe's national Cercanías GTFS filtered to the Madrid núcleo (10T), under the REN_
 * namespace, and Renfe's national GTFS-RT scoped to it.
 */
export const cercaniasMadridNetwork: NetworkModule = {
  id: "cercanias-madrid",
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
      filterRationale: "Only the Cercanías Madrid núcleo (route_id prefix 10T) is in scope for this region. CRTM's copy of these trips is not used: Renfe's own feed joins Renfe real-time.",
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
  ],
  operators: [
    {
      id: "renfe-cercanias-madrid",
      name: "Cercanías Madrid (Renfe)",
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
  ],
  attribution: [
    {
      id: "renfe",
      text: "Origen de los datos: Renfe Operadora (CC BY 4.0).",
      url: "https://data.renfe.com/legal",
      staticFeedIds: ["renfe-cercanias-madrid"],
      realtimeOperatorIds: ["renfe-cercanias-madrid"],
    },
  ],
};
