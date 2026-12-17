# iryo (Intermodalidad de Levante, S.A.)

**Status: not covered.** Vialo has no iryo timetable and no iryo live data. `coverage_report` for the
`spain-rail` region says so (coverage note in `src/regions/networks/renfe.ts`, tested in
`test/spain-rail/mcp-tools.test.ts`).

Only official sources count: iryo itself, the National Access Point (NAP), Adif, or government
open-data portals. The unofficial community GTFS (`deryclem.github.io/iryo-gtfs`, MobilityData
`mdb-3645`, marked `is_official = False`) is **not used**, by the owner's decision. Checked
2026-12-16 with public HTTP GET requests only: no login, registration, API key, form or private API.

## Capabilities

| Data | Available? | Official source | Access condition | Verified | Blocker |
|---|---|---|---|---|---|
| Static timetable | No | None found | – | 2026-12-16 | iryo is not in the NAP's list of collaborating entities (Ouigo, RENFE and ALSA are). datos.gob.es has no dataset with "iryo" in its title or keywords. Renfe's open AV/LD/MD GTFS on datos.gob.es is Renfe-only (one agency). iryo.eu answers `403` to automated requests, so no open-data page could be read there. |
| Live departures | No | None found | – | 2026-12-16 | No GTFS-RT or other open feed from iryo, the NAP (a catalogue of files, no real-time API) or datos.gob.es. |
| Delays | No | None found | – | 2026-12-16 | Same as live departures. Adif's station boards show every operator's trains, but they are web pages (`www.adif.es/estado-de-la-red`, `403` to automated requests) with no documented API and no open licence. |
| Cancellations | No | None found | – | 2026-12-16 | Same. iryo tells its own passengers directly. |
| Vehicle positions | No | None found | – | 2026-12-16 | Same. |
| Alerts / disruptions | No | None found | – | 2026-12-16 | Same. Adif incidents are web pages and press releases, not a machine-readable feed. |
| Fares | No | None open | B2B agency contract | not checked here | iryo sells through a B2B API for registered travel agencies. Out of scope: Vialo uses no booking systems. |

## Sources read

| URL | Result |
|---|---|
| https://nap.transportes.gob.es/entidades-colaboradoras | 200. Lists private collaborators including Ouigo, ALSA and public ones including RENFE; no iryo. |
| https://nap.transportes.gob.es/Home/MapaCobertura | 200. 172 open datasets. The file catalogue itself needs a login ("Identificarse / Registrarse"). |
| https://nap.transportes.gob.es/api/swagger/v2/swagger.json | 200. Every endpoint needs an `ApiKey` header, obtained by registering. |
| https://nap.transportes.gob.es/api/v2/operador/nombre/iryo | 401 without a key (not used further). |
| https://nap.transportes.gob.es/licencia-datos | 200. MITRAMS licence, applies to NAP files. |
| https://datos.gob.es/apidata/catalog/dataset/title/iryo.json and `/keyword/iryo.json` | 200, no datasets. |
| https://datos.gob.es/apidata/catalog/dataset/title/adif.json | 200. Adif publishes only network geometry ("Red de Transporte Ferroviario de Adif"), nothing about trains. |
| https://files.mobilitydatabase.org/feeds_v2.csv | 200. 112 feeds from the NAP; none is iryo. The only iryo feed is `mdb-3645`, `is_official = False`. |
| https://iryo.eu/, https://iryo.eu/es, https://iryo.eu/es/home, https://iryo.eu/robots.txt | 403 "Acceso denegado" (WAF). Not bypassed. |
| https://www.adif.es/estado-de-la-red, https://www.adif.es/viajeros/estaciones | 403. Undocumented web pages; would not count even if readable. |

## Re-checked 2026-12-17 with the NAP key

- The NAP lists iryo as operator 3501 ("Iryo", iryo.eu) with **no dataset** (`conjuntosDatos: []`).
- No iryo organisation exists on the NAP.
- None of the NAP's 172 datasets names iryo.
- datos.gob.es and data.renfe.com have no iryo dataset.
- Option 1 below has therefore been tried: there is no file to add.
- A UIC MERITS export found in OUIGO's NAP history contains iryo services. It expired on 2026-12-12 and is not openly
  licensed, so it is not a source.

Details: [national-coverage.md](national-coverage.md#iryo).

## What would change this (owner's decision)

Vialo never obtains credentials itself. Options:

1. **NAP key.** Register on the NAP and set `NAP_API_KEY`, then search the catalogue for an iryo file
   (`/api/v2/operador/busqueda`, `/api/v2/conjunto-dato/organizacion/{id}`). Nothing on the public pages
   suggests one exists, so this may find nothing. If a file appears, add it like OUIGO (`napFeed` in
   `src/regions/networks/renfe.ts`): timetable only.
2. **Wait for iryo to publish.** EU rules (Delegated Regulation 2017/1926) expect operators to give their
   static timetables to the NAP. Re-check the NAP collaborators page and datos.gob.es from time to time.
3. **Live data** has no route today. iryo publishes none, and Adif's boards are not an open,
   documented interface.

The community GTFS stays excluded unless the owner reverses that decision.
