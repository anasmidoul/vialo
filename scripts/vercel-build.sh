#!/bin/sh
# Vercel build (vercel.json buildCommand): compile, then build the store of TRANSIT_MCP_REGION (Catalonia when unset; spain includes Madrid).
set -eu
region="${TRANSIT_MCP_REGION:-catalonia}"
npm run build
if [ "$region" = "madrid" ] || [ "$region" = "spain" ]; then
  # Metro de Madrid stations and entrances (stops only) from CRTM's open ArcGIS layer M4_Red. Strict: unexpected data
  # fails the build rather than shipping a partial feed.
  node dist/src/regions/madrid-metro-stations.js data/downloads/madrid-metro-stations
  TRANSIT_MCP_MADRID_METRO_STATIONS_PATH="$(pwd)/data/downloads/madrid-metro-stations"
  export TRANSIT_MCP_MADRID_METRO_STATIONS_PATH
fi
node dist/src/ingest.js --region "$region"
