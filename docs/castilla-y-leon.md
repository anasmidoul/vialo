# Castilla y León region

`TRANSIT_MCP_REGION=castilla-y-leon`. Region config: [src/regions/castilla-y-leon.ts](../src/regions/castilla-y-leon.ts).
One region for the whole community: city buses, regional buses and Cercanías. AVE, long and medium distance trains belong to
the national network (`feat/spain`), not here. It is not on the public endpoint.

## What riders get

| Network | Timetable | Live | Timetable ends |
|---|---|---|---|
| Salamanca city buses (Salamanca de Transportes) | Official GTFS | None | 2027-01-31 |
| Valladolid city buses (AUVASA) | Official GTFS | **Yes**: predictions, positions, alerts | 2027-03-28, but **no Monday–Friday service after 2027-01-08** |
| Ávila city buses (AvilaBus) | Official GTFS | None | **2026-12-31** |
| Soria city buses (Avanza) | Official GTFS | None | **2026-12-31** |
| Autocares Viagón (Salamanca province: Béjar, La Alberca, Ciudad Rodrigo, Vitigudino) | Official GTFS | None | **2026-12-31** |
| Autos Álvarez (Calabor–Zamora, Sanabria) | Official GTFS | None | **2026-12-31** |
| Ancebus (Villarino–Salamanca, Villar de Ciervo–Ciudad Rodrigo) | Official GTFS | None | **2026-12-31** |
| Cercanías León (Renfe, former FEVE: León–Cistierna–Guardo and the León shuttle bus) | Official GTFS | **Yes**, with limits (below) | 2027-01-21 |

No network has fares: no source publishes them, and none is guessed. After a timetable ends, answers say that it has ended and
that this is not evidence of no service (checked with real data and the clock set to 2027-01-11).

## What is missing, and why

| Network | Reason |
|---|---|
| Burgos city buses | **Licence unresolved.** The city publishes https://www.aytoburgos.es/GTFS/Google_transit.zip (470 stops, 29 lines, service into late January 2027) without licence terms, and its [legal notice](https://www.aytoburgos.es/aviso-legal) forbids copying the site's contents for public use without written permission. Same rule as EMT Fuenlabrada. With permission it is one more feed |
| Segovia city buses | The published file ended on 2025-12-31. Segovia is also inside Madrid's box |
| AISA (Madrid–Aranda–El Burgo de Osma) | The published file ended on 2024-12-31 |
| City buses of León, Palencia, Zamora, Ponferrada and Aranda de Duero; Salamanca's metropolitan buses | No open timetable found without a NAP account |
| ALSA and other coaches | ALSA is already in `feat/spain` |
| Arroyo de la Encomienda, Zaratán, Laguna de Duero | Only copies of unclear origin, not official ones |

## Sources and licences

| Feed | Source | Licence and credit |
|---|---|---|
| `salamanca-urbanos`, `avila-urbanos`, `soria-urbanos`, `viagon`, `autos-alvarez`, `ancebus` | Spanish National Access Point (NAP), through its Mobility Database mirrors `mdb-2823`, `mdb-2772`, `mdb-2818`, `mdb-2786`, `mdb-2787`, `mdb-2795`: `https://files.mobilitydatabase.org/<id>/latest.zip`, no account or key | [NAP licence](https://nap.transportes.gob.es/licencia-datos). "Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal), datos explotados (procesados)" and "Powered by MITRAMS", linked to https://www.transportes.gob.es/ |
| `valladolid-urbanos` and AUVASA's three GTFS-RT feeds | [AUVASA open data](https://www.auvasa.es/empresa/datos-abiertos/), no key. AUVASA publishes them at a plain `http://` address | CC BY 3.0 ES. "Fuente: AUVASA" |
| `renfe-cercanias-leon` and Renfe's three GTFS-RT feeds | Renfe's national Cercanías files, filtered to núcleo 47, as Madrid's region does with núcleo 10 | CC BY 4.0. "Origen de los datos: Renfe Operadora" |

Each feed has a `TRANSIT_MCP_…_GTFS_PATH` variable to use a local copy (`.env.example`). The website of Salamanca de Transportes
excludes robots: it is never read by a program. No row of a real file is in this repository; the test feeds
([test/fixtures/region-castilla-y-leon](../test/fixtures/region-castilla-y-leon/README.md)) are invented.

## Live data (measured 2026-12-25, about 19:30, a holiday evening)

`src/regions/castilla-y-leon.coverage-baseline.json`, three snapshots 20 s apart. One short evening sample: measure again on a
working day.

| | AUVASA | Cercanías León |
|---|---|---|
| Live trips found in the timetable | 125 of 125 | 2 of 2 |
| Stop predictions matched | 100% (778–970 per snapshot) | 100% (1 per train) |
| Running trips with live data | 97.9% | 2 of 3 |
| Alert entities matched | 13 of 13 | none published |

- **AUVASA names a stop by its sequence in the trip, without a `stop_id`.** Departure boards use it. Journey planning does not:
  the overlay (`src/realtime/overlay.ts`) skips updates without a `stop_id`, so Valladolid's journeys show timetable times and
  say so. Filling the id from the matched stop time in `normalize.ts` would fix it: common code, not changed here.
- **AUVASA predictions can be very early.** Of 1,015 compared with the timetable, half were within about 2.5 minutes, but 123 were
  more than 5 minutes early. AUVASA publishes only arrivals: at a line's first stop that is when the bus reaches the terminus from
  its previous trip, not when it leaves (median 11 minutes early there, 0.2 at the second stop, 91 trips on 2026-12-30). An early
  arrival at the first stop is therefore not used; the timetable time is shown.
- **AUVASA's trip-updates address answered HTTP 500 once in 9 manual requests.** The timetable is then shown, never called live.
- **Renfe gives one stop per León train, and it can be old** (one was 18 minutes past). An outdated prediction is not shown as live.

## The region's box and Soria

`bbox` is one rectangle and two regions may not overlap, so it stops at Madrid's western edge. Every served place is inside
except Soria, which is east of Madrid's box. Soria's stops, boards and journeys work by name or stop id, but `nearby` with a
location in Soria answers that it is outside the area covered. Covering Soria and Burgos needs regions with several boxes:
common code. The box also reaches into Portugal, Galicia, Asturias and Extremadura: a future region there needs a change here.

## Salamanca's file (checked 2026-12-25, Last-Modified 2026-12-25)

- 349 stops, 109 routes for 27 lines, 60,736 trips, 1,231,609 stop times. The ingest rejects nothing and gives no warning.
- Service from 2026-12-24 to 2027-01-31, one service per date (`calendar_dates.txt` only).
- No repeated trips, no times that go backwards and no empty times.
- No `stop_code` and no `direction_id`. The stop number riders see in the route names ("Gran Vía (222)") is the `stop_id`, so
  "222" finds it.
- 20 routes have no trips: lines 26, 28, 93, 94, 95, 96, 98, 99 and 699. Answers report this as a gap in the published
  data, not as "no service" (`reportTimetableGaps`). Two stops have no service: Eco-Raya and Feria Monografica.
- The ingest report counts nearly every row in `stopTimesNonContiguous`: the file is sorted by stop sequence, not by trip.
  Nothing is lost.

## The other files (ingested 2026-12-25, no rows rejected, no id collisions)

- **Valladolid:** 579 stops with a `stop_code`, 54 routes, 6,194 trips. Services are listed by date only, so the missing weekdays
  after 8 January are reported as an ended timetable. Lines U1 and U8 have no trips.
- **Ávila:** 194 stops, 9 routes, 795 trips. **Soria:** 82 stops, 7 routes, 165 trips.
- **Viagón:** 62 stops, 11 routes, 22 trips. Four stops have rounded coordinates (El Casarito, Los Santos, Molinillo,
  Valderrodrigo; Los Santos and Molinillo are tens of km off). They are kept as published: times are right, locations are not.
- **Autos Álvarez:** 65 stops, 2 routes, 10 trips. **Ancebus:** 26 stops, 2 routes, 6 trips; Parada de Ledesma's longitude is rounded.
- **Cercanías León:** 44 stations, 4 routes, 1,581 trips.

## Places without a stop of their name

Stops are signed with a street address, so `placeAliases` sends each place to the street of the stops beside it. Straight-line
distances from the place (OpenStreetMap, used only for this check) to those stops. The same names exist in several cities, so
these aliases need the city ("Plaza Mayor, Salamanca", "hospital de Ávila"). Without a city, the stops of every city are searched.

| The rider says (Salamanca) | Stops searched | Distance |
|---|---|---|
| Plaza Mayor | Gran Vía | 269 m (222), 302 m (301). San Julián (266, line 2 only) is slightly closer, 253 m |
| Estación de tren, Renfe | Paseo Estación | 154 m (32), 162 m (270). The street is long: its other stops are farther |
| Estación de autobuses | Filiberto Villalobos | 138 m (128) |
| Hospital, Hospital Universitario, Clínico, Virgen de la Vega | Paseo San Vicente s/n | 46–196 m (334 and 335 first, then 36 and 39) |
| Hospital Santísima Trinidad | Carmelitas | 107 m (35), 121 m (40) |
| Universidad (historic centre, Calle Libreros) | Rector Esperabé | 253 m (125), 276 m (102) |
| Campus Miguel de Unamuno | Tomás y Valiente | 84 m (356) |

| The rider says (other cities) | Stops searched | Distance |
|---|---|---|
| Plaza Mayor, Valladolid | Plaza Fuente Dorada | 181 m (192) |
| Estación de tren, Valladolid | Estación del Norte | 19 m (220), 26 m (408) |
| Universidad, Valladolid | Plaza Universidad | 49 m (206) |
| Mercado Chico, Ávila | Puerta del Rastro | 240 m (109, 170) |
| Catedral, Ávila | San Segundo | 93 m (101) |
| Estación de tren, Ávila | Renfe | 106 m (47), 111 m (36) |
| Hospital, Ávila | Hospital Nuestra Señora de Sonsoles | by name (2, 42) |
| Hospital Santa Bárbara, Soria | Fuente del Rey | 112 m (40) |
| Estación de autobuses, Soria | Avenida Valladolid / Estación Autobuses | 38 m (18), 45 m (71) |

## Known limitations

- **Journeys are searched over 12 hours** (3 in Madrid), because regional lines run a few times a day. A journey that ends later than
  12 hours after the time asked is not found.
- **A city in a query does not filter the stops**, nor always put the right city first: "hospital, Salamanca" also lists Paseo San
  Vicente in Valladolid and San Vicente in Ávila. `operator_id` narrows it. A bare stop number that two cities use ("222") asks which one.
- **An alias names one street.** Vialo asks which stop, but it cannot put the nearest one first or join two streets:
  "hospital" does not list stop 336 (Paseo de la Transición Española, 110 m; lines 5, 7 and 11), "estación de autobuses" does
  not list the stops of La Alberca, Peña de Francia or Los Maristas, and "estación de tren" lists the whole Paseo de la
  Estación. Aliases with several stops would need a change in the common code.
- **Neighbourhoods** ("Garrido", "Pizarrales") are destinations, not stop names: they are not found as stops.
- **Timetables end** on the dates in the first table unless the publishers renew them: check the NAP files in January.

## Before turning it on

The code is in `main` and the region is off: the public endpoint serves only the regions in `TRANSIT_MCP_REGIONS`. Before adding
`castilla-y-leon` there:

1. **Timetables.** Five of the eight end on 2026-12-31 and Valladolid's has no weekday service after 2027-01-08. Wait for the 2027
   files, and check that each covers at least the next 14 days.
2. **Names without a region.** "Estación de autobuses" then answers only with this region's stops, because one is called exactly so
   (`regionsNamed` in `src/mcp/router.ts`). It must keep the other regions' stops and ask.
3. **A failed download.** Each file is tried once, and any failure stops the build, so Catalonia and Madrid would also keep the day
   before's data. Add a retry (`resolveFeedSource` in `src/store/source.ts`).
4. **A location in Soria** is answered "no stops are known there", which is false: say that the stop's name works instead.
5. **Try it on the Preview** with somebody who rides these buses.
