# Madrid region

`TRANSIT_MCP_REGION=madrid`. Region config: [src/regions/madrid.ts](../src/regions/madrid.ts).

The full guide (sources, licences, decisions, limitations, deployment and cost) is completed in a later section of
this branch. This page starts with the data-quality pass.

## Data quality (CRTM, EMT, Renfe): measured 2026-12-16

Measured on the real feeds of 2026-12-11 (CRTM) and 2026-12-15/16 (EMT, Renfe), ingested with the Madrid config (store
`70aedd2c10ff`). Only aggregate outcomes are listed. No CRTM or EMT row is copied into this repository.

### Times that go backwards inside a trip

| Feed | Less than 60 s back (planned as zero-duration hops) | 60 s or more back (left out of planning) |
|---|---|---|
| crtm-urbanos | 2,021 hops in 2,021 trips | 29 hops in 29 trips |
| crtm-interurbanos | 39 hops in 39 trips | 131 hops in 129 trips |
| crtm-metro-ligero, emt, renfe-cercanias-madrid | none | none |

The sub-minute cases follow one pattern:
- All 2,060 are the trip's first hop.
- The first stop departs at hh:mm:01 and the second stop arrives at hh:mm:00, one second earlier.

Before this pass, ingest dropped those hops, so about 12% of urban trips could not be boarded at their first stop in
journey planning. Now ingest plans them as zero-duration hops (`SUBMINUTE_BACKWARD_TOLERANCE_S` in
`src/store/ingest.ts`).

The larger cases (about −1 h, e.g. 14:05 → 13:05 mid-trip) look like a clock shift in the source and cannot be
repaired without guessing. Those hops are left out of planning.

Both kinds appear as counted per-feed warnings in the ingest report. Published times are never changed: departure
boards show them as CRTM publishes them. Catalonia has 4 such hops, all 115 s or more back, so its planning is unchanged.

### Zero-duration hops

| Feed | Hops with arrival = previous departure | Trips with one |
|---|---|---|
| crtm-interurbanos | 9,820 of 1,373,049 (0.7%) | 582 |
| crtm-urbanos | 47,159 of 433,470 (10.9%) | 4,958 |
| other feeds | none | none |

These are minute-rounded timetables: consecutive stops share a minute. They are valid GTFS. The planner rides them
as published, and none of them is a stop repeated in a row.

### Interchanges

Metro is not in the data (the Metro timetable expired on 2025-05-27). Interchanges therefore rest on walking links
between the bus and Cercanías stops. The links below were measured between stops served by at least one line, within
350 m of the hub; values are the shortest walking time between two operators' stops.

| Hub | Stops within 350 m | Shortest walk between operators |
|---|---|---|
| Moncloa | 9 interurban, 20 EMT | interurban ↔ EMT 4 s |
| Plaza de Castilla | 4 interurban, 32 EMT | interurban ↔ EMT 11 s |
| Avenida de América | 4 interurban, 22 EMT | interurban ↔ EMT 14 s |
| Príncipe Pío | 1 Cercanías, 6 interurban, 12 EMT | Cercanías ↔ EMT 131 s, Cercanías ↔ interurban 139 s, interurban ↔ EMT 7 s |
| Aluche | 1 Cercanías, 3 interurban, 8 EMT | Cercanías ↔ EMT 56 s, Cercanías ↔ interurban 267 s, interurban ↔ EMT 7 s |

The walking links come from distance alone (400 m radius, 24 nearest stops). CRTM publishes no transfers. Inside
the underground interchanges (Moncloa, Plaza de Castilla, Avenida de América, Príncipe Pío), real walking times
differ from straight-line distance.

### Other checks

- **Shared CRTM stop registry.** The urban feed's `stops.txt` is byte-identical to the interurban one. Ingest keeps
  one row per stop and counts the rest as merged, with no warning.
- **Id collisions.** No route, service or trip id collides between feeds. Seven stop ids collide between EMT and
  Renfe, so both feeds are ingested under `EMT_` and `REN_`.
- **Fares.** CRTM's `fare_attributes.txt` is header-only and there is no GTFS-Fares v2, so the region has no fares.
  The header-only file raises no Fares v1 warning.
- **Accessibility.** EMT publishes no `wheelchair_boarding`. CRTM publishes it only as `0` or `2`, never `1`:
  - interurban: 5,956 stops are `2` and 2,452 are `0`;
  - Metro Ligero: 71 are `2` and 25 are `0`.

  In GTFS, `2` means "not accessible". That is implausible for most of the network and is not confirmed by CRTM, so
  the value is stored as published but not presented as an accessibility fact. Renfe publishes `1` and `2`.
