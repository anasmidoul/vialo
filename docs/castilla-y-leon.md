# Castilla y León region

`TRANSIT_MCP_REGION=castilla-y-leon`. Region config: [src/regions/castilla-y-leon.ts](../src/regions/castilla-y-leon.ts).
It starts with the urban buses of Salamanca; other cities join this same region later. It is not on the public endpoint.

## What riders get

| Network | Timetable | Live | Disruptions | Fares |
|---|---|---|---|---|
| Salamanca urban buses (Salamanca de Transportes) | Official GTFS | None: no open real-time data. Every time is **SEGÚN HORARIO** | None: no alert source, so unknown, never "no disruption" | None: the file has no fares, and none is guessed |

Not in this region's data, because no open data was found: Salamanca's metropolitan buses, and the urban buses of León,
Palencia, Zamora and Ponferrada. Trains are not here either: national Renfe is being built in `feat/spain`.

## Source and licence

| Feed | Source | Licence and credit |
|---|---|---|
| `salamanca-urbanos` | Dataset 1389 of the Spanish National Access Point (NAP), through its Mobility Database mirror: `https://files.mobilitydatabase.org/mdb-2823/latest.zip`, no account or key. `TRANSIT_MCP_SALAMANCA_GTFS_PATH` uses a local copy instead | [NAP licence](https://nap.transportes.gob.es/licencia-datos). "Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal), datos explotados (procesados)" and "Powered by MITRAMS", linked to https://www.transportes.gob.es/ |

The operator's website excludes robots: it is never read by a program. No row of the real file is in this repository; the
test feed ([test/fixtures/region-castilla-y-leon](../test/fixtures/region-castilla-y-leon/README.md)) is invented.

## What the file contains (checked 2026-12-25, Last-Modified 2026-12-25)

- 349 stops, 109 routes for 27 lines, 60,736 trips, 1,231,609 stop times. The ingest rejects nothing and gives no warning.
- Service from 2026-12-24 to 2027-01-31, one service per date (`calendar_dates.txt` only).
- No repeated trips, no times that go backwards and no empty times.
- No `stop_code` and no `direction_id`. The stop number riders see in the route names ("Gran Vía (222)") is the `stop_id`, so
  "222" finds it.
- 20 routes have no trips: lines 26, 28, 93, 94, 95, 96, 98, 99 and 699. Answers report this as a gap in the published
  data, not as "no service" (`reportTimetableGaps`). Two stops have no service: Eco-Raya and Feria Monografica.
- The ingest report counts nearly every row in `stopTimesNonContiguous`: the file is sorted by stop sequence, not by trip.
  Nothing is lost.

## Places without a stop of their name

Stops are signed with a street address, so `placeAliases` sends each place to the street of the stops beside it. Straight-line
distances from the place (OpenStreetMap, used only for this check) to those stops:

| The rider says | Stops searched | Distance |
|---|---|---|
| Plaza Mayor | Gran Vía | 269 m (222), 302 m (301). San Julián (266, line 2 only) is slightly closer, 253 m |
| Estación de tren, Renfe | Paseo Estación | 154 m (32), 162 m (270). The street is long: its other stops are farther |
| Estación de autobuses | Filiberto Villalobos | 138 m (128) |
| Hospital, Hospital Universitario, Clínico, Virgen de la Vega | San Vicente | 46–196 m (39, 36, 334, 335) |
| Hospital Santísima Trinidad | Carmelitas | 107 m (35), 121 m (40) |
| Universidad (historic centre, Calle Libreros) | Rector Esperabé | 253 m (125), 276 m (102) |
| Campus Miguel de Unamuno | Tomás y Valiente | 84 m (356) |

## Known limitations

- **An alias names one street.** Vialo asks which stop, but it cannot put the nearest one first or join two streets:
  "hospital" does not list stop 336 (Paseo de la Transición Española, 110 m; lines 5, 7 and 11), "estación de autobuses" does
  not list the stops of La Alberca, Peña de Francia or Los Maristas, and "estación de tren" lists the whole Paseo de la
  Estación. Aliases with several stops would need a change in the common code.
- **Repeated lines.** The file has one route per direction and variant, so `lines_at_stop` lists a line several times.
  Grouping them is common code and a separate change.
- **False "timetable ends" note on line 5, 2–31 January 2027.** `expiredLines` (`src/store/horizon.ts`) checks each route but
  names the line. One rare variant of line 5 (route 50031) last runs on 2027-01-01, so a journey on line 5 after that date
  says that its timetable ended, although the line's other routes continue and the journey itself is right. Other lines can
  get the same note on 30 and 31 January. The fix is common code: a line has ended only when all its routes have.
- **Neighbourhoods** ("Garrido", "Pizarrales") are destinations, not stop names: they are not found as stops.
- **The timetable ends on 2027-01-31** unless the publisher renews it.
