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

Metro has no timetable in the data (CRTM's Metro GTFS, version 20250527, expired on 2026-05-27). Interchanges therefore rest on walking links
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

## Metro de Madrid: stations and entrances only (decision of 2026-12-16)

**No Metro timetable, no Metro departures, no Metro journey legs.** CRTM's Metro GTFS (version `20250527`) has a
calendar that ended on 2026-05-27, and its Line 3 has no trips. It has not been republished, so it is not ingested.
No Metro trip is ever generated from headways or station order.

What riders get instead, chosen among the three options of the plan:

- **A. Chosen.** A stops-only feed built from CRTM's current open ArcGIS layer `M4_Red`, edited 2026-12-14.
- **B. Rejected.** Stops from the expired file would be stale.
- **C. Not needed.** Deferring was unnecessary because A fits the existing architecture.

| Part | Where |
|---|---|
| Generator (strict: unexpected data fails the run and the Vercel build) | `src/regions/madrid-metro-stations.ts` |
| Feed | `crtm-metro-stations`, local source `TRANSIT_MCP_MADRID_METRO_STATIONS_PATH`. `scripts/vercel-build.sh` generates it before the Madrid ingest. |
| Operator | `metro-madrid` (prefixes of CRTM's Metro GTFS: `4__`, `par_4_`, `est_4_`, `acc_4_`) |
| Rider-facing | `resolve_stop` (`access` field and one summary line); `stop_board` says why there are no departures (es/en/ca) and names up to 3 stops with lines a short walk away (`walkTo`, from the ingest footpaths); `service_alerts` reports Metro as unknown, never "no disruption", also at bus interchanges that are Metro stations |
| Journeys | A Metro station has no platforms, so `plan_journey` starts or ends there on foot, through its walking links to the nearby Cercanías, bus and light-rail stops (for example Aranjuez → Chamartín: C3, then a walk). There is never a Metro leg. |

Real output on 2026-12-16:
- 277 stations, of which 13 are interchanges (`est_90_<code>`).
- 802 entrances.
- 2 placeholder records skipped (no name, no line, no entrance) and counted.
- 9 interchange stations were already in the interurban feed. Ingest kept those rows, for example
  "Intercambiador de Moncloa" with its bus lines.

### Ids and accessibility

Ids follow CRTM's GTFS scheme:

| Element | Id |
|---|---|
| Station | `est_4_<n>` (`IDESTACION` "4_<n>") |
| Member of interchange `<c>` (`MODOINTERCAMBIADOR` 90) | `est_90_<c>` |
| Entrance | `acc_<IDACCESO>` |

518 of the 520 entrances in the expired GTFS have the same parent under this rule. Platforms are left out, because no
trip uses them.

CRTM publishes no code list for the accessibility fields. They are read as follows, and shown only as static data:
the text says it does not tell whether lifts or escalators work now.

| Field | Code | Shown as |
|---|---|---|
| Station `GRADOACCESIBILIDAD` | T | accessible (1) |
| | N | not accessible (2) |
| | P | partial: no single answer (0) |
| Entrance `ACCESOMINUSVALIDOS` | S | step-free (1) |
| | N | not step-free (2) |
| | A | step-free (1). Undocumented: read as a lift entrance, because 190 of the 191 A entrances are named "Ascensor …" by CRTM. |
| | R, empty | no information (0). Undocumented, 3 + 1 entrances. |

Totals: 211 entrances are listed as step-free, 587 as not, and 4 without information.

### Not carried

- **Lines per station.** `LINEAS` is published, but lines come from trips in this architecture, and Metro has no trips.
  Stations therefore show "no lines in the timetable". A topology-only line field is deferred.
- **Entrance opening hours** (`HORAAPERTURA`/`HORACIERRE`). GTFS has no field for them, and a new table was not worth
  it.
- **Live lift or escalator status.** No open source exists.

### When CRTM republishes a valid Metro GTFS

1. Add a static feed for it, with source `https://www.arcgis.com/sharing/rest/content/items/5c7f2951962540d69ffe8f640d94c246/data`
   and no `idPrefix`.
2. Remove `crtm-metro-stations` and its step in `scripts/vercel-build.sh`. If CRTM's own `wheelchair_boarding`
   values prove meaningful, set `stopAccess: "expose"` on the new feed instead.
3. Keep the operator `metro-madrid` and its prefixes, and replace its `noRealtimeReason`.
4. Re-check the 90% join and the calendar before enabling it.

## Journey planner performance

`scripts/planner-bench-madrid.ts` runs the same method as the Catalonia bench (10 O/D pairs × 2 departures, full
store, Apple M1). On 2026-12-16 it measured:

- median 179 ms, p95 220 ms, peak RSS 364 MB, 20/20 queries with a journey;
- Catalonia's recorded baseline is median 250 ms, p95 289 ms, peak RSS 364 MB (2026-12-12).

Madrid fetches more connections per window (344k against 272k at 08:00), but its median query is faster. Details are in
`docs/perf-baselines.md`, section "Journey planner — Madrid".
