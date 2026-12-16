# OUIGO España and ALSA: what open data exists, and what Vialo serves

Checked on 2026-12-16 from public pages only: plain HTTP GET, with no login, no registration, no key and no
terms accepted. "Verified" below means a request made that day returned what is stated. Anything that is
not verified is marked so.

**Summary.** Each operator publishes one official open dataset: a static GTFS timetable on Spain's National
Access Point (NAP). Both downloads need a NAP API key. No open real-time source was found for either
operator. Vialo therefore lists both as timetable-only. Without `NAP_API_KEY` it loads neither, and
`coverage_report` says so.

## OUIGO España

| Capability | Available? | Source | Access condition | Verified | Blocker |
|---|---|---|---|---|---|
| 1. Static timetable | Yes, officially (current content unknown) | NAP GTFS, file **1766**: `https://nap.transportes.gob.es/api/Fichero/download/1766` | NAP API key (`ApiKey` header), which requires NAP registration. Licence: [MITRAMS open-data licence](https://nap.transportes.gob.es/licencia-datos) | Access condition verified: HTTP 401 without a key. File content **not** verified | No key. The newest copy listed by MobilityData ([mdb-2785](https://mobilitydatabase.org/feeds/gtfs/mdb-2785)) covers 2026-06-26 to **2026-12-12**, was last fetched on 2026-07-03, and has status `inactive` in MobilityData's catalogue. Whether the NAP now holds a current file is unknown without a key |
| 2. Live departures | Not found | — | — | Not found in MobilityData's catalogue (no GTFS-RT entry refers to the OUIGO feed). The NAP catalogue cannot be read without a key | No open source known |
| 3. Real-time delays | Not as data | OUIGO's site links an "INFO TIEMPO REAL" web page (`https://ventas.ouigo.com/es-ES/info-trafic`), a page for people on the ticketing domain | Web page only. No API or feed is documented | Link seen on [ouigo.com](https://www.ouigo.com/es/preguntas-frecuentes/como-informaran-caso-retraso). The page itself was **not** opened (ticketing domain) | No open data feed. Vialo does not scrape web pages |
| 4. Cancellations | Not as data | Same web page, plus notices on ouigo.com | As above | Not verified | As above |
| 5. Vehicle positions | Not found | — | — | Not found (MobilityData catalogue) | No open source known |
| 6. Alerts / disruptions | Not as data | ouigo.com notices and the INFO TIEMPO REAL page | Web pages only | Not verified as a feed | No open data feed |

**How services are identified.** OUIGO is a separate operator, not part of Renfe's feeds. Vialo would load
its trips, routes and stops under the `OUIGO_` prefix, separate from Renfe's `ROD_` stations. Whether the
GTFS `trip_short_name` holds the commercial train number is **not verified**: the current file needs a key,
and MobilityData's copy expired on 2026-12-12. For that reason Vialo does not read `trip_short_name` as an
OUIGO train number (`tripShortNameIsNumber` is not set). Check this on a current file before turning it on.

## ALSA

| Capability | Available? | Source | Access condition | Verified | Blocker |
|---|---|---|---|---|---|
| 1. Static timetable | Yes, officially | NAP GTFS, file **1133**: `https://nap.transportes.gob.es/api/Fichero/download/1133` | NAP API key (`ApiKey` header), which requires NAP registration. Licence: [MITRAMS open-data licence](https://nap.transportes.gob.es/licencia-datos) | Access condition verified: HTTP 401 without a key. File content **not** verified here. MobilityData's page ([mdb-2825](https://mobilitydatabase.org/feeds/gtfs/mdb-2825)) lists 1,792 bus routes and service from 2025-01-01 to 2028-01-01, fetched on 2026-12-16, status `active` | No key |
| 2. Live departures | Not as open data | ALSA's booking-code "real-time bus tracker" ([alsa.com](https://www.alsa.com/en/web/bus/faqs/real-time-bus-tracker), [localiza tu bus](https://www.alsa.com/a-bordo/localiza-tu-bus)) | Only for a ticket holder, who enters the booking code ("localizador"). Only buses running at the moment of the query | **Not verified** directly: alsa.com refused the automated GET (Incapsula). Content known from search-result snippets only | Per-passenger tool, not open data. Using booking codes or app traffic would mean private data: excluded |
| 3. Real-time delays | Not as open data | Same tracker and ALSA apps | As above | Not verified | As above |
| 4. Cancellations | Not found | — | — | Not found (MobilityData catalogue) | No open source known |
| 5. Vehicle positions | Not as open data | Same tracker (a bus's position while it runs) and ALSA apps | Booking code or app | Not verified | As in row 2 |
| 6. Alerts / disruptions | Not found as data | — | — | Not found (MobilityData catalogue) | No open source known |

No GTFS-RT, SIRI or other real-time entry refers to the ALSA feed in MobilityData's catalogue
(`https://files.mobilitydatabase.org/feeds_v2.csv`, read on 2026-12-16).

**How services are identified.** ALSA routes and stops would load under the `ALSA_` prefix. ALSA's
`trip_short_name` is not documented as a trip number, so Vialo does not read it as one.

## What Vialo does today

- `src/regions/networks/renfe.ts` declares both datasets as optional NAP feeds. They load from a local copy
  (`TRANSIT_MCP_OUIGO_GTFS_PATH`, `TRANSIT_MCP_ALSA_GTFS_PATH`) or from the NAP with `NAP_API_KEY`. A
  bundle whose calendar has ended is skipped (`skipIfExpired`).
- Without a key, ingest skips both (`no-usable-source`) and still builds Renfe. `coverage_report` then shows:
  - "OUIGO España: no verified live data source." (and the same line for ALSA);
  - "Timetable 'ouigo' NOT loaded" and "Timetable 'alsa' NOT loaded";
  - a note that says both are timetable-only, need `NAP_API_KEY`, and are never live.
- Neither operator has a real-time feed or a train model. When they are loaded, their times are labelled
  scheduled (SEGÚN HORARIO), never live.
- No price data for either (`fare_quote`: `no-official-price-data`).
- Credit when NAP data is loaded: "Powered by MITRAMS" with a link to transportes.gob.es, as the licence
  requires.
- Tests: `test/spain-rail/mcp-tools.test.ts` (coverage text and operator config) and
  `test/spain-rail/ingest.test.ts` (skip without a key, skip when expired, no train number from
  `trip_short_name`).

## What a NAP key would unlock (owner's decision)

The NAP API v2 description ([swagger](https://nap.transportes.gob.es/api/swagger/v2/swagger.json)) puts
every endpoint behind the `ApiKey` header, the catalogue included: dataset listings by operator or
organisation, file downloads and file history. Every metadata endpoint tried (`/api/v2/conjunto-dato/1766`,
`/api/v2/operador/nombre/OUIGO`, `/api/v2/tipo-fichero`) answered 401 without a key. A key would:

- let Vialo load the OUIGO and ALSA timetables, as scheduled-only data. This is already wired: set
  `NAP_API_KEY`;
- allow checking whether the current OUIGO file is in date, and whether its `trip_short_name` is the train
  number;
- allow listing all NAP datasets of both operators, to confirm or rule out other formats (NeTEx, SIRI,
  GTFS-RT). Today this cannot be checked, so their absence from the NAP is **not** verified.

No public page documents any real-time data that a key would unlock. A key is optional and never needed
for Renfe. Getting one means registering on the NAP and accepting its licence: that is for the owner to
decide.

## Licence terms that apply once NAP data is loaded

From [nap.transportes.gob.es/licencia-datos](https://nap.transportes.gob.es/licencia-datos):

- commercial and non-commercial reuse are allowed;
- MITRAMS must be cited as the source, stating whether the data is raw or processed;
- digital platforms must show "Powered by MITRAMS" with a link to https://www.transportes.gob.es/;
- the information shown must be kept up to date;
- you may not imply that MITRAMS endorses the product;
- MITRAMS monitors automated access.

## Pages read (2026-12-16)

- https://nap.transportes.gob.es/ (home page; links only to login and registration, with no public dataset pages)
- https://nap.transportes.gob.es/licencia-datos
- https://nap.transportes.gob.es/api/swagger/v2/swagger.json
- https://nap.transportes.gob.es/api/Fichero/download/1766 and …/1133 (HTTP 401, 25-byte body)
- https://mobilitydatabase.org/feeds/gtfs/mdb-2785 and https://mobilitydatabase.org/feeds/gtfs/mdb-2825
- https://files.mobilitydatabase.org/feeds_v2.csv (MobilityData catalogue, metadata only)
- https://www.ouigo.com/es/preguntas-frecuentes/como-informaran-caso-retraso and
  https://www.ouigo.com/es/preguntas-frecuentes/informacion-retrasos (only navigation text came through,
  including the INFO TIEMPO REAL link)
- https://www.alsa.com/en/web/bus/faqs/real-time-bus-tracker (refused the automated request; content
  taken from search-result snippets of this page and https://www.alsa.com/a-bordo/localiza-tu-bus)

Not used: Transitland (HTTP 403 to automated requests), third-party mirror copies of the NAP files (not
downloaded), and booking or ticketing systems.
