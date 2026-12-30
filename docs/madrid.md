# Madrid region

`TRANSIT_MCP_REGION=madrid`. Region config: [src/regions/madrid.ts](../src/regions/madrid.ts).

What is still missing to cover the whole Comunidad de Madrid, with evidence, open questions and the roadmap, is in
the coverage audit of 2026-12-17, [research/madrid-coverage-audit.md](research/madrid-coverage-audit.md) (PR #31): the
baseline for the remaining Madrid work.

## What riders get

| Network | Timetable | Live | Disruptions |
|---|---|---|---|
| Cercanías Madrid (Renfe: C1–C5, C7, C8a/b, C9, C10; C9 is published as a bus) | Renfe's own GTFS | **EN TIEMPO REAL / ESTIMACIÓN EN VIVO** from Renfe GTFS-RT (trip updates, cancellations, vehicle positions with platform hints) | Renfe alerts |
| EMT Madrid buses | EMT's GTFS, times **nominal** ("Horario aproximado": EMT runs by frequency) | None by default. Arrivals adapter built, **unverified**, used only with EMT credentials and even then never shown as live | EMT alerts (live, open feed) |
| Interurban buses (CRTM) | CRTM M89 | None: CRTM publishes no open real-time data | None: no alert source. Stop answers say "no alert feed available — unknown, not 'no disruption'"; journey checks say "Alerts could not be checked for …" |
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
| `emt` | datos.emtmadrid.es GTFS | EMT MobilityLabs terms plus ODC-BY on the dataset. "Powered by EMT de Madrid (www.emtmadrid.es)." When EMT's file is incomplete (2026-12-30: 1,208 trips on a working day instead of 38,396), CRTM's copy of it (ArcGIS item M6, CRTM's licence) is used instead; if both are, the build fails and the last good data stays (`minDayShare`) | Last-Modified 2026-12-15 |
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
| D3 | Deployment | Production since 2026-12-25, with the maintainer's approval, in the same MCP as Catalonia; no DNS change. |
| D4 | Research report in the repository | Kept out of this branch. |
| D5 | Figures derived from non-Renfe data | Outcomes and aggregate counts only (as for AMB). |
| D6 | Metro in journey planning | No Metro legs. A Metro station is reached on foot through its walking links. |

## Known limitations

- **Metro:** no departures, no journey legs, and no alert source: disruptions are reported as unknown, never as "no
  disruption". Every `plan_journey` and `check_journey_disruptions` answer says that Metro de Madrid is not included
  and that a Metro journey may be faster (note `operator-excluded`), and `realtimeOperators` reports it `no-data`
  (`no-valid-timetable`), not scheduled-only. The check reads the store (an operator with stations but no trip), so the
  note disappears by itself once a valid Metro timetable is ingested. Stations, entrances and static step-free flags only, which say nothing about lifts working now.
- **CRTM interurban and urban buses, Metro Ligero / Tranvía de Parla:** timetable only (SEGÚN HORARIO), never live. No
  alert source, so disruptions are reported as unknown, never as "no disruption".
- **EMT:** times are nominal. EMT publishes no open trip updates or vehicle positions. Without MobilityLabs credentials
  no arrivals call is made (SEGÚN HORARIO); with them, arrivals are labelled SIN DATOS EN TIEMPO REAL until
  `npm run verify:emt` confirms their format. Service alerts are live (open feed).
- **Fares:** none (CRTM publishes empty fare files).
- **Geography:** CRTM interurban lines reach stops in Guadalajara, Toledo, Segovia and Ávila; the bbox includes them.
  Fuenlabrada's municipal buses (EMTF) are missing.
- **Metro Ligero station records:** CRTM's M10 feed links 1 of its 57 platforms to a station. The other 13 station
  records (`est_10_…`) have entrances but no line, and `resolve_stop` lists them next to their platform (`par_10_…`,
  same number and name). `stop_board` at such a station record names the platform and other stops with lines a short
  walk away (`walkTo`). The link is not inferred in the data.
- **Repeated CRTM runs:** some runs are published twice, under two trip ids or under two services that both run that
  day (see Data quality, "Timetable repairs"); they are listed once, so a real second bus published with the same stops
  and times (within 2 s) would also be listed once.
- **Gaps in the published timetables:** lines published without any trip, and lines whose service on some weekdays
  ends while other days continue, are named in `coverage_report` and in the boards and journeys they affect (see Data
  quality, "Timetable gaps"). Whether those buses really run is not known; answers never say there is no service.
- **Impossible CRTM times:** journeys are not planned across a hop whose published times are impossible; boards list
  the published times and say so. A `towards` filter on such a run only sees the stops before the impossible hop.
- **Stop names:** CRTM writes upper case with abbreviations; `resolve_stop` folds them, but a name shared by many stops
  (e.g. "Atocha") answers ambiguous. The best stop of each operator is listed among the first; pass `operator_id` to
  narrow it. Names riders use for places signed differently (Puerta del Sol, Aeropuerto de Barajas, IFEMA) are in
  `placeAliases`. "Metro Sol" and "Atocha Renfe" also search without the word (`networkWords`) and list that network's
  stations first; a bus stop with "Metro" in its name is listed, never picked.
- **`towards`:** matches stop names, so `towards: "Madrid"` finds nothing (no stop is named just "Madrid").

## Deployment

Madrid is served by the **same** deployment as Catalonia, not by a project of its own ([multi-region.md](multi-region.md)):

- **Enabled in Production** (2026-12-25) with `TRANSIT_MCP_REGIONS=catalonia,madrid`. The build
  (`scripts/vercel-build.sh`) generates the Metro stations feed and ingests Madrid after Catalonia. Without the
  variable, a deployment serves Catalonia alone: every Preview except `feat/multi-region`'s.
- **Self-hosted:** `TRANSIT_MCP_REGION=madrid` serves Madrid alone. It opens `data/store/madrid` or nothing: with only
  Catalonia's data it answers 503 and `/health` reports `region: "madrid"`, `unavailable` (`test/remote/stateless.test.ts`).
- **Live data switches:** `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` may name Madrid operators as `madrid:<id>`; the FGC
  default that `api/_defaults.js` applies concerns Catalonia only.
- **EMT credentials** (`EMT_EMAIL` + `EMT_PASSWORD`, or `EMT_CLIENT_ID` + `EMT_PASS_KEY`, + optional `EMT_API_KEY`): only
  after D1 and after deciding a personal key may serve the public. **Secret.**
- **Daily refresh is mandatory:** Renfe's timetable covers only 2–4 weeks. The existing daily deploy hook rebuilds every
  region. `/health` reports `degraded` past `TRANSIT_MCP_STORE_MAX_AGE_HOURS` and when a feed's timetable has run out,
  per region under `regions`.
- **The hook rebuilds Production only.** A Preview keeps the timetable of its own build. The monitor checks Production
  only, so nothing warns when a Preview's timetable runs out.

### Preview maintenance (Madrid)

| | |
|---|---|
| Preview | the latest ready deployment of `feat/multi-region` (each push rebuilds it; a failed build leaves the previous one serving) |
| Cercanías Madrid timetable ends | about four weeks after that deployment's build; the builds of 2026-12-16 end on **2027-01-14** (`/health` → `regions[madrid].store.feeds`, `renfe-cercanias-madrid`) |
| Rebuild deadline | a week before that end: **2027-01-07** for the builds of 2026-12-16, so a failed build can be retried |
| Other Madrid timetables | EMT 2027-12-31, Metro Ligero 2027-12-10, CRTM buses 2028-01-04/05: no action this winter |

- **How to rebuild:** push a commit to `feat/multi-region`, or use Redeploy on the latest Preview deployment of that
  branch in the Vercel dashboard. No setting, schedule or environment variable changes.
- **A rebuild extends Cercanías only if Renfe has published a newer file.** Renfe does not republish every day: the
  rebuild of 2026-12-17 07:25 UTC still ended on 2027-01-14, because `fomento_transit.zip` was still the one of
  2026-12-16 03:09 UTC. Before rebuilding near the deadline, check its `Last-Modified` header. Production's Rodalies
  (Catalonia) depends on the same file.
- **Check after the rebuild:** the deployment is Ready (not Error), `/health` of the new Preview is `ok` for both
  regions, and `renfe-cercanias-madrid` ends about four weeks after the build date.
- **A build can fail on one source:** on 2026-12-17 a Preview build stopped at "fetch failed" while downloading CRTM's
  Metro stations (the service answered again minutes later). The previous Preview kept serving; push or redeploy again.
- **If it is not rebuilt:** from 2027-01-15 the Preview's Cercanías boards and journeys have no trips, live updates
  answer `static-feed-expired`, and `/health` reports `degraded` for Madrid. Catalonia on the Preview and Production
  are not affected.
- **Production does not need this:** the daily deploy hook rebuilds both regions, and a failed build keeps the last
  good deployment.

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
roughly 0.6–0.8 s of Active CPU per `plan_journey` on Vercel. Measured on the Vercel preview (2026-12-16): 17 Madrid
calls used 3,766 ms of CPU in total; `plan_journey` 716–982 ms, `check_journey_disruptions` 787 ms
([multi-region.md](multi-region.md)).

**Risk to the other projects.** On 2026-12-16 the `vialo` project shares the Hobby team "Anas's Project" with
`vialo-web`, `portfolio`, `milo` and `nextjs-dashboard`. Madrid traffic draws on the **same** 4 CPU-hours a month, and
when they run out Hobby pauses **every** project in the team, the portfolio included. The current Active CPU use could
not be read through the API (Hobby has no billing records); check the team's Usage tab before enabling Madrid.

## Data quality (CRTM, EMT, Renfe): measured 2026-12-16

Measured on the real feeds of 2026-12-11 (CRTM) and 2026-12-15/16 (EMT, Renfe), ingested with the Madrid config (store
`40cb0df7fcd6`, after repeated trips are dropped). Only aggregate outcomes are listed. No CRTM or EMT row is copied into this repository.

### Times that go backwards inside a trip

| Feed | Less than 60 s back (planned as zero-duration hops) | 60 s or more back (left out of planning) |
|---|---|---|
| crtm-urbanos | 2,021 hops in 2,021 trips | 29 hops in 29 trips |
| crtm-interurbanos | 39 hops in 39 trips | 129 hops in 127 trips |
| crtm-metro-ligero, emt, renfe-cercanias-madrid | none | none |

The sub-minute cases follow one pattern:
- All 2,060 are the trip's first hop.
- The first stop departs at hh:mm:01 and the second stop arrives at hh:mm:00, one second earlier.

Before this pass, ingest dropped those hops, so about 12% of urban trips could not be boarded at their first stop in
journey planning. Now ingest plans them as zero-duration hops (`SUBMINUTE_BACKWARD_TOLERANCE_S` in
`src/store/ingest.ts`).

The larger cases (about −1 h, e.g. 14:05 → 13:05 mid-trip) look like a clock shift in the source and cannot be
repaired without guessing. Those hops are left out of planning; on the CRTM bus feeds the trip is also split there
(see "Timetable repairs"), so the planner cannot stay aboard across them.

Both kinds appear as counted per-feed warnings in the ingest report. Published times are never changed: departure
boards show them as CRTM publishes them. Catalonia has 4 such hops, all 115 s or more back, so its planning is unchanged.

### Timetable repairs (CRTM buses)

Coverage audit F14–F16 ([research/madrid-coverage-audit.md](research/madrid-coverage-audit.md)). `timetableRepair` on
`crtm-interurbanos` and `crtm-urbanos` (`src/store/repair.ts`); no other feed, and no Catalonia feed, sets it.
Published times are never changed, and no time, stop or connection is invented.

- **Repeated runs:** a trip with the same route, headsign, direction and stops as an earlier one, every time within
  2 s, is listed only on the dates the earlier one does not run (explicit dates), or not stored when none remain.
  Most repeats are one run published under two services that both run that day, so deleting either trip would lose
  the days only one of them runs.
- **Impossible hops:** a hop over 3 km (straight line) that takes no time or implies more than 150 km/h, or that goes
  back a minute or more. The trip is split there: the planner neither rides across the hop nor stays aboard past it.
  If the hops into and out of a stop are both impossible but the stops before and after fit together, only that stop's
  call (its time or its position is wrong; which one is unknown) is left out of planning and the run past it is kept.
  Every part keeps the run's headsign and last stop, so boards list each published departure; a board row carries
  `timetableRepair` and the summary says why journeys are not planned across that stretch (es/ca/en).

Measured on the audit's source files (CRTM 2026-12-11), counts only:

| Feed | Repeated runs: not stored / kept on fewer dates | Impossible hops cut (trips) | Stop calls left out of planning |
|---|---|---|---|
| crtm-interurbanos | 1,740 / 545 | 2,420 (1,024 trips, with the calls) | 218 |
| crtm-urbanos | 60 / 473 | 30 (30 trips, with the calls) | 3 |

Repeated departures on 2026-12-17 (same route, stop, headsign and minute; the audit's query Q5): interurban 51,931 →
15,231, town buses 5,295 → 3,165. The rest are not merged: runs whose times differ by more than 2 s somewhere, or that
call at different stops. They may be different buses. `plan_journey` Cercedilla → Atocha (audit F15) no longer rides
the 31 km hop. Rebuilding the store takes about 3 s more.

### Timetable gaps (lines without trips, lapsed weekdays)

Coverage audit F10–F13. `reportTimetableGaps` on Renfe Cercanías, CRTM interurban and town buses, Metro Ligero and EMT
(not set for Catalonia, whose answers do not change). At ingest, each route records which weekdays its calendars run
and the last date of each; a regular weekday whose last date is more than 14 days before the line's is a lapse. Days
added only by `calendar_dates` (holidays) are not regular, so they are never reported. A route without trips is not
reported when another route of its feed with the same short name has trips (Renfe's C8b variant).

| Feed | Lines without trips | Lines with a lapsed weekday (by 2026-12-31) |
|---|---|---|
| crtm-interurbanos | 19 | 51 |
| crtm-urbanos | 2 (5 routes; 3 share a name with a running line) | 13 |
| emt | 1 | 0 |
| renfe-cercanias-madrid | 0 (1 variant route) | 1 (Mondays after 2026-12-28) |
| crtm-metro-ligero | 0 | 0 |

How answers use it, without changing any time or trip:

- `coverage_report` lists both kinds per operator, with each weekday's last date (lapses already started or starting
  within 14 days), and the same in `timetableGaps`.
- `stop_board` on a lapsed weekday names the lines at the stop that have no service that day after their last date
  (F13's stop at Pozuelo now explains its empty Thursday board). A `line` filter for a line without trips says so.
- `plan_journey` and `check_journey_disruptions` add a `timetable-gap` note for lines at the origin, destination or on
  the legs, since the planner cannot use them on that date.

The audit's 28 interurban and 5 town lines (F12) are the Monday–Thursday cases; the counts above also include lines
whose Sunday or single weekday ends early. Line numbers are in the private evidence, not here. Rebuilding the store
takes about 5 s more.

### Town coverage (audit U4, measured 2026-12-17)

Each CRTM bus stop's municipality code (CRTM's open ArcGIS layers `M8_Red` and `M9_Red`, stops; `M5_Red` and
`M10_Red` for Cercanías and Metro Ligero stations), joined with the store and with INE's list of the Comunidad's 179
municipalities (1 January 2026):

| | Municipalities |
|---|---|
| With a timetabled stop (bus stop with trips, Cercanías or Metro Ligero station, or Madrid city) | 174 |
| With stops but no timetabled stop | 5 |
| With no CRTM stop at all | 0 |

The five are Soto del Real, Bustarviejo, Miraflores de la Sierra, Manzanares el Real and Anchuelo: they are served
only by interurban lines published without trips (F10, "Timetable gaps"), so no departure or journey can be given
there, and `resolve_stop` finds no timetabled stop for "Soto del Real". Of 8,567 active CRTM bus stops in ArcGIS,
7,736 have trips in the store and 516 are not in CRTM's GTFS at all; 134 municipalities outside the Comunidad also
have CRTM stops.

Not in the product yet: answers do not name a stop's town and a town name does not find its stops. That needs a
source for municipality names (INE's list; reuse allowed with attribution), which is a decision still open. The
measurement and its per-municipality detail are kept outside the repository.

### Zero-duration hops

| Feed | Hops with arrival = previous departure | Trips with one |
|---|---|---|
| crtm-interurbanos | 9,190 of 1,260,095 (0.7%) | 551 |
| crtm-urbanos | 41,495 of 407,929 (10.2%) | 4,761 |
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

### Repeated trips

CRTM publishes some runs twice: same route, service, headsign, direction, shape, stops and times; only the trip_id
differs (for example two line 628 runs leaving Moncloa at 22:05 on 2026-12-16).

| Feed | Repeated trips (stored once) |
|---|---|
| crtm-interurbanos | 5,787 |
| crtm-urbanos | 1,008 |
| other feeds | none |

Boards used to list such a run twice. The feed option `dropIdenticalTrips` (set on these two feeds only) stores the
first copy and counts the others (`identicalTripsDropped`, with an ingest warning). Two runs that differ in any stop
or time are both kept: at Moncloa two line 629 runs still leave at 22:05: same stops, but different times further along and
different calendars (daily and weekdays).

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
| Rider-facing | `resolve_stop` (`access` field and one summary line; `operator_id: "metro-madrid"` also finds the interchange stations `est_90_…`, through their entrances); `stop_board` says why Metro has no departures (es/en/ca), also at a bus interchange that is a Metro station (Moncloa), and at a Metro-only station names up to 3 stops with lines a short walk away (`walkTo`, from the ingest footpaths); `nearby` names the Metro stations within the radius and says why no departures are listed for them (`noTimetable`); `service_alerts` reports Metro as unknown, never "no disruption", also at bus interchanges that are Metro stations |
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

Watch: `npm run check:madrid-sources` (exit 2 = a GTFS item names Metro, or the expired item
`5c7f2951962540d69ffe8f640d94c246` is public again). It reads public metadata only, never a feed. NAP dataset 933 and
MobilityData catalogs issue #1776 are checked by hand (the NAP API needs an account). The watch runs by hand; a weekly
CI schedule needs the maintainer's approval.

Integration, in one PR, Madrid only:

1. **Inspect, outside the repository.** `curl -s 'https://www.arcgis.com/sharing/rest/content/items/<id>?f=json'`
   (title, owner `ConsorcioRegional`, modified, size). Download `…/items/<id>/data` into a private folder, never under
   `test/` or `data/`, and unzip it there.
2. **Validate the file** before any code change, and record the counts (not the rows) in the PR:
   - `feed_info.txt` / `calendar.txt` cover today and at least 60 days ahead; no service id ends before today;
   - route ids start with `4__`, stops use `par_4_`/`est_4_`/`acc_4_` (the prefixes `metro-madrid` already has), and
     at least 90% of `est_4_`/`est_90_` station ids of the current `crtm-metro-stations` feed exist in the new
     `stops.txt` (so stations, entrances and step-free data keep their ids);
   - every trip has times at every stop (no frequency-only trips: Vialo never generates Metro trips from
     `frequencies.txt` or station order); `scheduleKind` and `frequencies: "ignore"` as for EMT if both are present.
3. **Configure** in `src/regions/madrid.ts`: a static feed `crtm-metro` built like `crtm-metro-ligero` (sources: a
   `local-env` override `TRANSIT_MCP_MADRID_METRO_GTFS_PATH`, then `arcgisItem("<id>")`; `idPrefix: null`,
   `trimFields: true`, `reportTimetableGaps: true`; `timetableRepair` only if the hop and repeated-run checks of
   "Timetable repairs" find defects). Then:
   - remove `crtm-metro-stations` and its step in `scripts/vercel-build.sh`, unless the new file lacks entrances or
     `wheelchair_boarding`; in that case keep it and set `stopAccess: "expose"` only on the feed that carries them;
   - keep the operator `metro-madrid` and its prefixes; replace its `noRealtimeReason` with the timetable-only text
     (no open live data, B2) and the matching `coverageNotes` line.
   The journey note "Metro de Madrid is not included" disappears by itself: it is computed from the store
   (`operatorsWithoutTimetable`).
4. **Tests.** Extend the synthetic Metro fixture with a few invented trips (never CRTM rows); update the tests that
   assert Metro has no departures or journey legs (`madrid-metro.test.ts`, `madrid-journeys.test.ts`), and run the
   full suite, the Catalonia maintainer comparison and `npm run release:check`.
5. **Real data, locally.** Ingest with the private file, then check boards at Sol and Nuevos Ministerios, a journey
   that should use Metro (audit F5's pair), `coverage_report`, and `npx tsx scripts/planner-bench-madrid.ts` against
   the "Journey planner — Madrid" baseline.
6. **Preview, then Production** only with the maintainer's approval, as for any data source.

## Board wording (audit T7, T10; checked on the real store 2026-12-17)

- **C9 Cercedilla–Cotos is a bus.** Renfe's timetable publishes it as a bus route (`route_type 3`): the train service
  is suspended for works and Renfe runs a bus that needs a seat reservation (Renfe's alert text). Boards show
  `C9 (autobús) → Los Cotos` (`labelBusRoutes` on the Renfe operator) and journeys say `C9 (bus)`.
  Since 2026-12-30 Catalonia's Rodalies replacement buses are labelled the same way: that day 443 of R3's 477 trips
  were buses. The reservation requirement is only in Renfe's alert, which the board quotes (shortened, with the full text in `alerts`); Vialo does not read conditions out of
  free text. Renfe publishes live predictions for these buses (one ran 25 min late at 13:08 on 2026-12-17), so their
  times keep the usual live labels.
- **Metro Ligero is never called "Metro".** Its short label in answers is "Metro Ligero" (it was "Metro", which reads
  as Metro de Madrid, a different operator: F26).
- **Metro Ligero stations without lines.** CRTM links few Metro Ligero stations (`est_10_…`) to their platforms
  (`par_10_…`). Such a station's board used to say "no departure in the next 60 min" while ML1 ran every 6 min from
  its platform. It now says that no timetabled line is listed under that id and points to the stops a short walk away
  (the platform first). Catalonia has no station of this kind (0 stations with entrances and no platform), so its
  boards are unchanged.

## Live data and freshness: checks of 2026-12-16

- **Renfe snapshots without Madrid trips:** Renfe's trip-updates feed sometimes publishes a snapshot with no Madrid
  (`10…`) trips at all: 3 of 13 distinct snapshots in 4 minutes (82, 81 and 73 entities, against 125–138 with 54–57
  Madrid trips). For the 15–20 s such a snapshot is cached, Cercanías answers say "the feed is fresh but carries no trip
  updates" and label times SEGÚN HORARIO; the next snapshot is live again. Seen identically on two previews and locally.
  PR #29 (`holdLastCompleteSnapshot` on `renfe-madrid-trip-updates`) serves the last complete snapshot instead, at most
  180 s old and labelled with its own age. Until it is merged, the behaviour above applies.

- **Renfe Cercanías trip updates** carry one stop update per trip (plus a trip-level delay). For a train that has not
  started, it is usually "delay 0 at the 2nd stop" (46 of 49 such updates at 22:01, 53 of 56 at 17:36). `stop_board`
  carries a stop update forward to later stops and applies the trip-level delay to earlier ones, labelled
  ESTIMACIÓN EN VIVO with "Estimate: …" in `statusReason` (GTFS-RT propagation); EN TIEMPO REAL is only used for the
  stop the update names. In 15 snapshots (21:01–21:18 and 17:36, 1,479 Madrid trip updates) no update named a stop
  whose predicted time was more than 5 minutes in the past, so no stale "on time" was carried forward. The same feed
  did repeat such a stale update for one Rodalies (Catalonia) train; Catalonia's handling is unchanged by this work.
- **EMT alerts** are fetched on demand when an answer involves an EMT stop or line: about 0.4 s from Spain, cached
  120 s, failures cached briefly, fetch timeout 10 s. A first EMT `stop_board` on a fresh instance waits for that
  fetch (and for the first reads of the store), which is the wall time seen on the preview with little CPU. No other
  network call is made for EMT: the arrivals source needs credentials and is not called without them.
- **Alerts in journeys (audit T9, F24):** `plan_journey` lists the published alerts that name a leg of an
  alternative while that leg runs. A leg matches on its trip (on that service date), its line, its boarding or alighting
  stop or that stop's station, or the line at that stop. An alert matches if one of its active periods overlaps the leg:
  the boarding time for the boarding stop, the arrival time for the alighting stop, the whole ride for the line or the
  trip. The answer says "warnings: the plan is not changed by them". No leg is removed, because Renfe and EMT alerts
  carry no effect code. Operators without an open alert source are named ("Alerts could not be checked for
  crtm-interurbanos"). Notices that name no line or stop stay in `check_journey_disruptions`. Checked on the real store
  on 2026-12-17:
  - Aranjuez → Sol on 18 December at 18:00 warns about the Sol closure (17:00–20:30);
  - Móstoles → Atocha on 19 December warns about the C5 works.

  **Limit:** Renfe publishes these notices open-ended from the day it posts them and names whole lines (C3, C4a, C4b),
  not Sol. So the Sol notice also appears on today's C4 journeys, and only its text gives the real hours.
  When an open-ended notice's Spanish text gives its dates unambiguously ("durante los días 19 y 20 de diciembre",
  "del 15 al 21 de diciembre", "el lunes 21 de diciembre"), a journey on another date still lists it, on a line of its
  own: "Alerts on these lines whose text gives other dates than this journey's (still listed…) … [dates in its text:
  …]", with `textDates` and `onTravelDate: false` in `alerts[]`. Nothing is dropped. The text is not read (the notice
  stays with the journey's alerts) when it says the notice runs on ("a partir de", "desde el", "hasta el", "en vigor",
  "nuevos horarios"), has a numeric date, names a month outside a date it reads, or names a weekday that disagrees
  with its date; nor when the notice has a published end. A leg's next day counts as its date (trains past midnight).
  The hours in the text (17:00–20:30) are not read. Station accessibility notices (a lift, escalator or reduced-mobility
  access out of service; Renfe gives them no effect code, so the text must name one and nothing about the service) are
  listed on a line of their own, "Station accessibility notices on these journeys…", with `kind: "accessibility"`; a
  notice that also names trains, a closure, buses or works on the line stays with the service alerts.
  Only regions with `alertsInJourneys` fetch alerts when planning.
  Catalonia does not set it.
- **Coverage baseline:** `coverage_report` shows the store the Renfe baseline was measured on (`70aedd2c10ff`) next
  to the store in use; each operator summary adds that the rates describe that earlier store, while every live
  snapshot is checked against the open timetable when it is fetched. Catalonia works the same way.
- **Fares:** `fare_quote` and `recommend_fare_title` answer the error `no-fare-data` ("no price can be quoted or
  compared, and none is guessed"); `plan_journey` says "fare unknown: region has no fare data".

## Journey planner performance

`scripts/planner-bench-madrid.ts` runs the same method as the Catalonia bench (10 O/D pairs × 2 departures, full
store, Apple M1). Re-run on 2026-12-17 after the timetable repairs (main `217f435`, store `e6dc1afff485`), against the
code and store from before them (`bf2d1bb`, store `4267dc3de47f`), same machine, one after the other:

| | before repairs | after repairs |
|---|---|---|
| median / p95 latency | 175 / 197 ms | 164 / 179 ms |
| median CPU per query | 180 ms | 165 ms |
| median connections scanned | 1,705,093 | 1,449,242 |
| peak RSS | 374 MB | 353 MB |
| queries with a journey | 20 / 20 | 20 / 20 |

17 of the 20 best journeys are identical. The other 3 changed because they rode a hop the repairs removed:
- Pozuelo → Moncloa at 18:30 used bus 662 over three stops in 0 min;
- Villalba → Nuevos Ministerios used bus 671 reaching Moncloa 4 min after leaving the Villalba area, at 08:00 and at 18:30.

The new answers take 7–9 min longer, or keep the same time with one more transfer, and ride no such hop. Catalonia's
bench on the same day (store `7ec1feb737c0`): median 262 ms, p95 319 ms, peak RSS 370 MB, 20/20; its code is
unchanged. Details are in `docs/perf-baselines.md`, section "Journey planner — Madrid".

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
