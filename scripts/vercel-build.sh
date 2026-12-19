#!/bin/sh
# Vercel build (vercel.json buildCommand): compile, then build the store of every region this deployment serves:
# TRANSIT_MCP_REGIONS (comma-separated, docs/multi-region.md), else TRANSIT_MCP_REGION, else Catalonia.
# Any region failing fails the build: production keeps its last good deployment (every region's data).
set -eu
regions="$(printf '%s' "${TRANSIT_MCP_REGIONS:-${TRANSIT_MCP_REGION:-catalonia}}" | tr ',' ' ')"
# The runtime's own checks (regionIdsFromEnv), so a deployment that would refuse to start fails its build instead.
first="$(printf '%s' "${TRANSIT_MCP_REGIONS:-}" | cut -d, -f1 | tr -d ' ')"
if [ -n "$first" ] && [ -n "${TRANSIT_MCP_REGION:-}" ] && [ "$first" != "$TRANSIT_MCP_REGION" ]; then
  echo "TRANSIT_MCP_REGION '$TRANSIT_MCP_REGION' disagrees with TRANSIT_MCP_REGIONS '$TRANSIT_MCP_REGIONS': set one of them." >&2; exit 1
fi
dup="$(printf '%s\n' $regions | sort | uniq -d)"
if [ -n "$dup" ]; then echo "TRANSIT_MCP_REGIONS lists '$dup' twice." >&2; exit 1; fi
npm run build
for region in $regions; do
  if [ "$region" = "madrid" ]; then
    # Metro de Madrid stations and entrances (stops only) from CRTM's open ArcGIS layer M4_Red. Strict: unexpected data
    # fails the build rather than shipping a partial feed.
    node dist/src/regions/madrid-metro-stations.js data/downloads/madrid-metro-stations
    TRANSIT_MCP_MADRID_METRO_STATIONS_PATH="$(pwd)/data/downloads/madrid-metro-stations"
    export TRANSIT_MCP_MADRID_METRO_STATIONS_PATH
  fi
  node dist/src/ingest.js --region "$region"
done
# Several regions: a stop, route or trip id in two stores would let the router answer from the wrong region.
set -- $regions
if [ "$#" -gt 1 ]; then node dist/src/store/region-ids.js data "$@"; fi
