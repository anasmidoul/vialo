# Madrid region

`TRANSIT_MCP_REGION=madrid`. Region config: [src/regions/madrid.ts](../src/regions/madrid.ts).

## What riders get

| Network | Timetable | Live | Disruptions |
|---|---|---|---|
| Cercanías Madrid (Renfe, C1–C10) | Renfe's own GTFS | **EN TIEMPO REAL / ESTIMACIÓN EN VIVO** from Renfe GTFS-RT (trip updates, cancellations, vehicle positions with platform hints) | Renfe alerts |
| EMT Madrid buses | EMT's GTFS, times **nominal** ("Horario aproximado": EMT runs by frequency) | None by default. Arrivals adapter built, **unverified**, used only with EMT credentials and even then never shown as live | EMT alerts (live, open feed) |
| Interurban buses (CRTM) | CRTM M89 | None: CRTM publishes no open real-time data | None: "could not be checked", never "no disruptions" |
| Urban buses of other towns (CRTM) | CRTM M9 | None | None (as above) |
| Metro Ligero / Tranvía de Parla | CRTM M10 | None | None (as above) |
| Metro de Madrid | **None**: CRTM's Metro GTFS expired on 2026-05-27 | None | None (as above) |
| Metro stations and entrances | CRTM ArcGIS `M4_Red` (static step-free data) | — | — |

Never in this region's data: fares (`fare_quote` and `recommend_fare_title` answer "no fare data"), BiciMAD, EMT
Fuenlabrada.

## Sources and licences (re-validated 2026-12-16)

Terms as recorded on 2026-12-16 in the research report (VERIFIED from each publisher's page). Not legal advice.

| Feed | Source | Licence and credit | Checked 2026-12-16 |
|---|---|---|---|
| `renfe-cercanias-madrid` | `ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip`, route ids `10T…` | CC BY 4.0. "Origen de los datos: Renfe Operadora (CC BY 4.0)." | Last-Modified 2026-12-16; rolling horizon of 2–4 weeks |
| Renfe GTFS-RT | `gtfsrt.renfe.com` trip updates, alerts, vehicle positions (the national feeds Catalonia uses) | CC BY 4.0 | Live. 3 snapshots: 381/381 trips and 389/389 stop updates match the timetable; 97.6 % of running trips carry an update |
| `crtm-interurbanos`, `crtm-urbanos`, `crtm-metro-ligero` | CRTM open-data GTFS (ArcGIS items for M89, M9, M10) | CRTM "Licencia de datos abiertos y estáticos": reuse allowed, cite CRTM and say the data is processed, "Powered by CRTM" with a link, share-alike for redistributed data. "Powered by CRTM (www.crtm.es) — datos explotados (procesados)." | Last-Modified 2026-12-11 (M89, M9) and 2026-12-10 (M10); calendars valid |
| CRTM Metro GTFS (M4) | CRTM open data | as above | **Not ingested**: calendar ended 2026-05-27, Line 3 has no trips |
| `crtm-metro-stations` | CRTM ArcGIS FeatureServer `M4_Red` (layers Estaciones, Accesos) | as above | Edited 2026-12-14; 277 stations, 802 entrances |
| `emt` | datos.emtmadrid.es GTFS | EMT MobilityLabs terms plus ODC-BY on the dataset. "Powered by EMT de Madrid (www.emtmadrid.es)." | Last-Modified 2026-12-15 |
| `emt-alerts` | `openapi.emtmadrid.es/v1/bus/servicealerts/proto`, no key | MobilityLabs terms plus ODbL on the dataset; answers are produced works with attribution | Live: 109 alerts, 109/109 selectors match the timetable |
| `emt-arrivals` | MobilityLabs REST (`openapi.emtmadrid.es`), login | MobilityLabs terms: a personal identifier that EMT may block; data deleted when the agreement ends (Vialo keeps live data in memory only) | No credentials: **not verified** ([emt-credentials.md](emt-credentials.md)) |
| EMT Fuenlabrada | Optibus GTFS + GTFS-RT | **No licence published** (the NAP copy falls under the NAP licence) | Not used (D2) |

Not used, by rule: CRTM's widgets service, Metro de Madrid's app backend, any scraping. No account was created and no key
requested for this work.

## Decisions (defaults of 2026-12-16; none answered yet)

| | Question | Applied default |
|---|---|---|
| D1 | EMT MobilityLabs credentials | None. The arrivals adapter is built and tested on synthetic responses; it makes no call without credentials and is never labelled live until real responses are captured with your credentials (`npm run verify:emt`). |
| D2 | EMT Fuenlabrada | Off: its licence is unresolved. |
| D3 | Deployment | Prepared up to a preview; nothing created on Vercel, no DNS change. |
| D4 | Research report in the repository | Kept out of this branch. |
| D5 | Figures derived from non-Renfe data | Outcomes and aggregate counts only (as for AMB). |
| D6 | Metro in journey planning | No Metro legs. A Metro station is reached on foot through its walking links. |

## Known limitations

- **Metro:** no departures, no journey legs, no disruptions. Stations, entrances and static step-free flags only, which
  say nothing about lifts working now.
- **Interurban, urban and light-rail buses:** timetable only, never live, no alert source.
- **EMT:** times are nominal; no live arrivals without verified credentials.
- **Fares:** none (CRTM publishes empty fare files).
- **Geography:** CRTM interurban lines reach stops in Guadalajara, Toledo, Segovia and Ávila; the bbox includes them.
  Fuenlabrada's municipal buses (EMTF) are missing.
- **Stop names:** CRTM writes upper case with abbreviations; `resolve_stop` folds them, but a name shared by many stops
  (e.g. "Atocha") answers ambiguous and lists EMT stops before Renfe's station. Pass `operator_id` to narrow it.
- **`towards`:** matches stop names, so `towards: "Madrid"` finds nothing (no stop is named just "Madrid").

## Deployment (prepared, not done)

Nothing below has been created. Each step needs the maintainer's approval.

- **Build.** `scripts/vercel-build.sh` (the project's `buildCommand`) reads `TRANSIT_MCP_REGION`. With `madrid` it
  generates the Metro stations feed, then ingests Madrid. Each build starts clean, so `includeFiles: data/store/**` holds
  only Madrid's store. A Madrid deployment opens `data/store/madrid` or nothing: with only Catalonia's data it answers
  503 and `/health` reports `region: "madrid"`, `unavailable` (`test/remote/stateless.test.ts`).
- **Project environment variables:**

  | Variable | Value | Secret |
  |---|---|---|
  | `TRANSIT_MCP_REGION` | `madrid` (build and runtime) | no |
  | `TRANSIT_MCP_HTTP_ALLOWED_HOSTS` | the Madrid host | no |
  | `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` | empty, or Madrid operator ids only (an unknown id stops startup) | no |
  | `VERCEL_SUPPORT_LARGE_FUNCTIONS` | `1` if the project is not enrolled automatically (store about 383 MB) | no |
  | `EMT_EMAIL` + `EMT_PASSWORD`, or `EMT_CLIENT_ID` + `EMT_PASS_KEY` (+ optional `EMT_API_KEY`) | only after D1 and after deciding a personal key may serve the public | **yes** |

  `api/_defaults.js` applies no default to Madrid.
- **Daily refresh is mandatory:** Renfe's timetable covers only 2–4 weeks. Repository secret
  `VERCEL_MADRID_DEPLOY_HOOK_URL` (the refresh workflow calls it when set). `/health` reports `degraded` past
  `TRANSIT_MCP_STORE_MAX_AGE_HOURS` and when a feed's timetable has run out.
- **Monitoring:** repository variable `VIALO_MADRID_HEALTH_URL`. The monitor fails when `/health` is not ok, older than
  48 h, or reports another region than `madrid`. The Catalonia check now asserts `region: "catalonia"` too.
- **Firewall:** a per-IP rate-limit rule like Catalonia's (Hobby: one custom rule per project, [vercel.md](vercel.md)).

## Cost

CPU per call on the Madrid store, measured locally (Apple M1, offline, median of 5) against Catalonia on the same
machine:

| Tool | Madrid | Catalonia |
|---|---|---|
| `plan_journey` | 297 ms | 407 ms |
| `check_journey_disruptions` | 174 ms | 344 ms |
| `lines_at_stop` | 21 ms | 29 ms |
| `nearby` | 11 ms | 13 ms |
| `stop_board` | 8 ms | 9 ms |
| `resolve_stop` | 6 ms | 6 ms |
| `service_alerts`, `coverage_report`, `fare_quote` | ≤ 4 ms | ≤ 1 ms |

Madrid costs about 0.7× Catalonia per call. Vercel bills about 2.5× the laptop time ([vercel.md](vercel.md)), so expect
roughly 0.6–0.8 s of Active CPU per `plan_journey` on Vercel. Not measured on a Vercel preview yet.

**Risk to the other projects.** On 2026-12-16 the `vialo` project shares the Hobby team "Anas's Project" with
`vialo-web`, `portfolio`, `milo` and `nextjs-dashboard`. A Madrid project in that team draws on the **same** 4 CPU-hours a
month, and when they run out Hobby pauses **every** project in the team, the portfolio included. The current Active CPU
use could not be read through the API (Hobby has no billing records); check the team's Usage tab before creating the
project. Prefer a separate Hobby team for the Madrid project, and keep the firewall rule.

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

## Renfe snapshots without Madrid trips

Renfe publishes one national trip-updates feed, and some of its snapshots leave the Madrid network out entirely: 3 of 13
distinct snapshots in 4 minutes on 2026-12-16 (73–82 entities and no Madrid trip, against 125–138 entities with 54–57
Madrid trips). Without a guard, Cercanías answers said "the feed carries no trip updates" and showed SEGÚN HORARIO for
the 15–20 s such a snapshot was cached.

`renfe-madrid-trip-updates` sets `holdLastCompleteSnapshot` (`minTripsInLastComplete: 10`, `minShareOfLastComplete:
0.5`). A fresh snapshot with fewer than half the Madrid trips of the last complete one (which had at least 10) is not
used. Answers come from that last complete snapshot while it is at most `staleAfterSeconds` (180 s) old:

- it keeps its own `fetchedAt`, feed timestamp and `ageSeconds`, so every answer shows its real age (`stop_board`: "Live
  feed: Renfe 120 s old"; `plan_journey` and `check_journey_disruptions`: "120 s old, cached");
- `heldOver` names the latest snapshot and its trip count. It is in the snapshot's provenance (`stop_board`
  `realtimeProvenance`), in `plan_journey` `realtimeOperators[]` and in `check_journey_disruptions`
  `report.provenance[]`, and only while a snapshot is held: other answers have no such key;
- the coverage detail (`detail` of the operator's feed status) ends with a sentence that starts "Held snapshot:" and gives
  both trip counts and the held snapshot's age. Text summaries do not mention the hold; they show the age;
- past 180 s the latest snapshot is used as fetched, so answers say "no trip updates" again; a stale snapshot is never
  served as live.

The guard needs a recent complete snapshot in the same server process, so it does nothing, and an incomplete snapshot is
used as fetched (as before the guard), when:

- **traffic is low:** the last Madrid trip-updates request was more than 180 s ago, so the last complete snapshot is
  already too old;
- **an instance has just started** (a cold start on Vercel, or a new instance under load): it has no complete snapshot
  yet, and each instance keeps its own;
- **the timetable store has just been refreshed:** a new store gets a new live-data service, and the last complete
  snapshot is not carried over.

In each case the answer is the honest fallback: SEGÚN HORARIO with "the feed carries no trip updates" until the next
complete snapshot.

A gradual drop, such as the end of the service day, is not held: each snapshot keeps at least half the previous one's trips,
and a last complete snapshot with fewer than 10 trips is never held. No other feed or region sets the option, so
Catalonia's Renfe feeds behave as before (`test/realtime/renfe-madrid-hold.test.ts`).
