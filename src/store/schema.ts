/**
 * SQLite schema of a built store. Integer surrogate keys (stop_idx, trip_idx, route_idx,
 * service_idx) are dense and 0-based; the router works on them directly.
 *
 * Bump SCHEMA_VERSION whenever the layout or derivation changes: it is part of storeVersion, so a
 * code change produces a new store directory instead of silently reusing an old build.
 */
export const SCHEMA_VERSION = "ws-a.12";

/** Block ids per service in connection_blocks: one per hour after the service day's midnight; the last takes the rest. */
export const CONNECTION_BLOCK_IDS = 64;

/** Ingest-only (TEMP): connections row by row in their final order, then packed into connection_blocks. */
export const CONNECTIONS_STAGING_DDL = `
CREATE TEMP TABLE connections (
  service_idx INTEGER NOT NULL, dep_time INTEGER NOT NULL, arr_time INTEGER NOT NULL,
  dep_stop_idx INTEGER NOT NULL, arr_stop_idx INTEGER NOT NULL, trip_idx INTEGER NOT NULL, dep_seq INTEGER NOT NULL,
  pd INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (service_idx, dep_time, trip_idx, dep_seq)
) WITHOUT ROWID;
`;

/** Tables created before loading. Secondary indexes are created after bulk load (see POST_LOAD_DDL). */
export const BASE_DDL = `
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE agencies (agency_id TEXT PRIMARY KEY, name TEXT, feed_id TEXT NOT NULL);

CREATE TABLE routes (
  route_idx INTEGER PRIMARY KEY,
  route_id TEXT NOT NULL UNIQUE,
  agency_id TEXT NOT NULL,
  short_name TEXT,
  long_name TEXT,
  route_type INTEGER NOT NULL,
  color TEXT,
  feed_id TEXT NOT NULL
);

CREATE TABLE services (service_idx INTEGER PRIMARY KEY, service_id TEXT NOT NULL UNIQUE, feed_id TEXT NOT NULL);
-- days: bitmask Monday=1 ... Sunday=64; dates as integers YYYYMMDD.
CREATE TABLE calendar (service_idx INTEGER PRIMARY KEY, days INTEGER NOT NULL, start_date INTEGER NOT NULL, end_date INTEGER NOT NULL);
CREATE TABLE calendar_dates (
  service_idx INTEGER NOT NULL, date INTEGER NOT NULL, exception_type INTEGER NOT NULL,
  PRIMARY KEY (service_idx, date)
) WITHOUT ROWID;

-- Kept trips of a feed before they are numbered (trip_idx is assigned in stop_times order so that
-- stop_times inserts are append-only). Dropped after load.
CREATE TEMP TABLE trips_stage (
  trip_id TEXT PRIMARY KEY, route_idx INTEGER NOT NULL, service_idx INTEGER NOT NULL,
  headsign TEXT, direction_id INTEGER, short_name TEXT
) WITHOUT ROWID;

CREATE TABLE trips (
  trip_idx INTEGER PRIMARY KEY,
  trip_id TEXT NOT NULL UNIQUE,
  route_idx INTEGER NOT NULL,
  service_idx INTEGER NOT NULL,
  headsign TEXT,
  direction_id INTEGER,
  last_seq INTEGER,
  feed_id TEXT NOT NULL,
  -- public trip number (trip_short_name, or read from trip_id by the feed's tripShortNamePattern)
  short_name TEXT
);

CREATE TABLE stop_times (
  trip_idx INTEGER NOT NULL, stop_seq INTEGER NOT NULL, stop_idx INTEGER NOT NULL,
  arr INTEGER NOT NULL, dep INTEGER NOT NULL,
  -- 1 = arr/dep are ESTIMATES interpolated at ingest (source row had empty times); never present
  -- them as published timetable times.
  interp INTEGER NOT NULL DEFAULT 0,
  -- GTFS timepoint as published (0 approximate, 1 exact), NULL if absent.
  timepoint INTEGER,
  -- GTFS pickup_type + 4 × drop_off_type as published (0 regular, 1 none, 2 phone agency, 3 tell the driver;
  -- empty/invalid = 0). See PD_* in src/store/types.ts.
  pd INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (trip_idx, stop_seq)
) WITHOUT ROWID;

CREATE TABLE stops (
  stop_idx INTEGER PRIMARY KEY,
  stop_id TEXT NOT NULL UNIQUE,
  stop_code TEXT,
  name TEXT NOT NULL,
  lat REAL,
  lon REAL,
  location_type INTEGER NOT NULL,
  parent_station TEXT,
  feed_id TEXT NOT NULL,
  -- GTFS wheelchair_boarding as published (0 no info / inherit, 1 accessible, 2 not), NULL if absent.
  wheelchair_boarding INTEGER,
  -- distinct routes serving the stop (for a parent: serving it or any child); ranks name search
  n_routes INTEGER NOT NULL DEFAULT 0
);
CREATE VIRTUAL TABLE stops_rtree USING rtree(id, min_lat, max_lat, min_lon, max_lon);
-- Contentless FTS over the normalized (accent-free, abbreviation-expanded) name; rowid = stop_idx.
CREATE VIRTUAL TABLE stops_fts USING fts5(name_norm, content='', tokenize='unicode61 remove_diacritics 2');

-- Elementary connections packed per service and hour of departure, so a time window of one service is one rowid
-- range of a few blobs (read row by row, a connection cost about 0.4 µs: most of a long search's CPU).
-- id = service_idx * CONNECTION_BLOCK_IDS + floor(dep_time / 3600), the last block holding every later departure. data = the block's n connections in
-- (dep_time, trip_idx, dep_seq) order, column after column: dep_time, arr_time, dep_stop_idx, arr_stop_idx, trip_idx,
-- dep_seq as little-endian int32, then pd as uint8 (CONN_NO_PICKUP 1: no boarding at dep_stop; CONN_NO_DROP_OFF 2: no
-- alighting at arr_stop; src/store/types.ts). The store exposes them row by row as the virtual table "connections".
CREATE TABLE connection_blocks (id INTEGER PRIMARY KEY, n INTEGER NOT NULL, data BLOB NOT NULL);

-- published = 1: seconds is an operator min_transfer_time (transfers.txt; a station's applies to its child stops); 0: a generated walk estimate.
CREATE TABLE footpaths (
  from_idx INTEGER NOT NULL, to_idx INTEGER NOT NULL, seconds INTEGER NOT NULL, published INTEGER NOT NULL,
  PRIMARY KEY (from_idx, to_idx)
) WITHOUT ROWID;

-- Station register joined at ingest (RegionConfig.placeCatalogue): one row per matched stop.
CREATE TABLE stop_places (
  stop_id TEXT PRIMARY KEY, catalogue_code TEXT NOT NULL, catalogue_name TEXT,
  municipality TEXT, province TEXT, commercial_group TEXT
) WITHOUT ROWID;

CREATE TABLE stop_routes (stop_idx INTEGER NOT NULL, route_idx INTEGER NOT NULL, PRIMARY KEY (stop_idx, route_idx)) WITHOUT ROWID;

-- GTFS-Fares v2 (ids as ingested).
CREATE TABLE areas (area_id TEXT PRIMARY KEY, area_name TEXT);
CREATE TABLE stop_areas (area_id TEXT NOT NULL, stop_id TEXT NOT NULL, PRIMARY KEY (stop_id, area_id)) WITHOUT ROWID;
CREATE TABLE networks (network_id TEXT PRIMARY KEY, network_name TEXT);
CREATE TABLE route_networks (network_id TEXT NOT NULL, route_id TEXT NOT NULL, PRIMARY KEY (route_id, network_id)) WITHOUT ROWID;
CREATE TABLE fare_media (fare_media_id TEXT PRIMARY KEY, fare_media_name TEXT, fare_media_type INTEGER);
CREATE TABLE rider_categories (
  rider_category_id TEXT PRIMARY KEY, rider_category_name TEXT NOT NULL, is_default INTEGER NOT NULL, eligibility_url TEXT
);
CREATE TABLE fare_products (
  fare_product_id TEXT NOT NULL, fare_product_name TEXT, rider_category_id TEXT, fare_media_id TEXT,
  amount_cents INTEGER NOT NULL, currency TEXT NOT NULL
);
CREATE TABLE fare_leg_rules (
  leg_group_id TEXT, network_id TEXT, from_area_id TEXT, to_area_id TEXT,
  from_timeframe_group_id TEXT, to_timeframe_group_id TEXT, fare_product_id TEXT NOT NULL, rule_priority INTEGER
);
CREATE TABLE fare_leg_join_rules (from_network_id TEXT NOT NULL, to_network_id TEXT NOT NULL, from_stop_id TEXT, to_stop_id TEXT);
CREATE TABLE fare_transfer_rules (
  from_leg_group_id TEXT, to_leg_group_id TEXT, transfer_count INTEGER, duration_limit INTEGER,
  duration_limit_type INTEGER, fare_transfer_type INTEGER NOT NULL, fare_product_id TEXT
);
CREATE TABLE timeframes (timeframe_group_id TEXT NOT NULL, start_time INTEGER, end_time INTEGER, service_id TEXT);

-- One physical train published by two feeds (StaticFeedConfig.trainIdentity): one row per direction.
-- preferred = 1: twin_idx is the preferred representation where both serve a stop; shared = stop events in common.
-- Whether both run on a given day is read from their services when answering.
CREATE TABLE trip_twins (
  trip_idx INTEGER NOT NULL, twin_idx INTEGER NOT NULL, preferred INTEGER NOT NULL, shared INTEGER NOT NULL,
  PRIMARY KEY (trip_idx, twin_idx)
) WITHOUT ROWID;

-- First and last connection departure of each service, so a window fetch skips services that cannot reach it.
-- area_mask: bit i = the service has a stop in PlannerConfig.areas.list[i]; bit list.length = a stop elsewhere (0 without
-- areas). national = 1: its feed is in the national layer.
CREATE TABLE service_spans (
  service_idx INTEGER PRIMARY KEY, min_dep INTEGER NOT NULL, max_dep INTEGER NOT NULL,
  area_mask INTEGER NOT NULL DEFAULT 0, national INTEGER NOT NULL DEFAULT 0
);
`;

/** Indexes built after bulk load (sort-based build is much faster than incremental maintenance). */
export const POST_LOAD_DDL = `
CREATE INDEX stop_times_stop_dep ON stop_times (stop_idx, dep, arr, interp);
CREATE INDEX calendar_dates_date ON calendar_dates (date, exception_type);
CREATE INDEX calendar_start ON calendar (start_date);
CREATE INDEX stops_code ON stops (stop_code);
CREATE INDEX trips_short_name ON trips (short_name) WHERE short_name IS NOT NULL;
CREATE INDEX stops_parent ON stops (parent_station);
CREATE INDEX stop_areas_area ON stop_areas (area_id);
CREATE INDEX fare_leg_rules_product ON fare_leg_rules (fare_product_id);
`;
