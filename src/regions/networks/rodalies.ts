import type { NetworkModule } from "../compose.js";

/**
 * Rodalies de Catalunya: Renfe's national Cercanías GTFS filtered to the Catalan núcleo (51T), under the ROD_
 * namespace, and Renfe's national GTFS-RT scoped to it.
 */
export const rodaliesNetwork: NetworkModule = {
  id: "rodalies",
  staticFeeds: [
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
  ],
  operators: [
    {
      id: "renfe-rodalies",
      name: "Rodalies de Catalunya (Renfe)",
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
  ],
  attribution: [
    {
      id: "renfe",
      text: "Origen de los datos: Renfe Operadora (CC BY 4.0).",
      url: "https://data.renfe.com/legal",
      staticFeedIds: ["renfe-cercanias"],
      realtimeOperatorIds: ["renfe-rodalies"],
    },
  ],
};
