# Madrid coverage audit

- **Checked:** Thursday 2026-12-17. Every finding below was checked on this date unless its row says otherwise.
- **Status:** the baseline for completing Madrid. It is documentation only, and no behaviour changed with it.
- **Question:** if we wanted to say with confidence that Vialo supports the entire Comunidad de Madrid, what exactly would still be missing?

**Short answer.** Today Vialo is complete for **Cercanías Madrid only**. The rest falls into four groups:

1. **Metro de Madrid,** the main mode, has no valid timetable. It is also missing from journeys without the answer saying so.
2. **CRTM's published bus timetables contain gaps and anomalies.** The planner and boards present them as if they were complete:
   - 19 interurban and 5 town routes are published without trips;
   - 33 lines' Monday–Thursday calendars end on 2026-12-10;
   - more than 1,000 stop-to-stop times imply over 150 km/h.
3. **There are no fares at all.**
4. **No bus or light-rail network has live data,** apart from EMT's alerts.

Some of this Vialo can fix or contain itself. The rest depends on publishers or on decisions by the maintainer (§7). §10 answers the question point by point.

> **How to read the timetable findings.** The CRTM findings below describe **what CRTM's published files contain**. They do **not** claim that those buses do not run in reality. Whether the services operate was not checked: no operator pages or PDF timetables were consulted. A route "without trips" means the file has the route but no timetable for it. A calendar "ending" means the file stops listing those days.

## Contents

- [0. Scope, method and evidence](#0-scope-method-and-evidence)
- [1. Findings register](#1-findings-register)
- [2. Operator and network inventory](#2-operator-and-network-inventory)
- [3. Coverage matrix](#3-coverage-matrix)
- [4. Integration status per network](#4-integration-status-per-network)
- [5. Missing capabilities and their impact](#5-missing-capabilities-and-their-impact)
- [6. Remaining tasks](#6-remaining-tasks)
- [7. Decisions for the maintainer](#7-decisions-for-the-maintainer)
- [8. Dependencies, credentials, licences, blockers](#8-dependencies-credentials-licences-blockers)
- [9. Prioritised roadmap](#9-prioritised-roadmap)
- [10. Definition of "Madrid complete" and what is missing](#10-definition-of-madrid-complete-and-what-is-missing)
- [11. Madrid compared with Catalonia](#11-madrid-compared-with-catalonia)
- [12. Assumptions and open questions](#12-assumptions-and-open-questions)
- [13. Reproducing the checks](#13-reproducing-the-checks)

## 0. Scope, method and evidence

**What was tested:**
- **Code:** PR #13 (`feat/multi-region` at `0005dcc`), the Madrid region of `main` behind the multi-region router. Madrid is enabled on Vercel Preview only; Production serves Catalonia only.
- **How it ran:** locally, in router mode (`TRANSIT_MCP_REGIONS=catalonia,madrid`).
  - Madrid store `40cb0df7fcd6`, built 2026-12-16 21:14 UTC from these source versions:
    - CRTM files Last-Modified 2026-12-10/11;
    - EMT 2026-12-15;
    - Renfe 2026-12-16.
  - Catalonia store `7ec1feb737c0`.
  - Live feeds on, no credentials.

**Three kinds of evidence:**
1. **MCP calls:** 210 tool calls through the server on 2026-12-17, 08:59–09:15 Madrid time, covering all 10 tools.
2. **Public sources,** checked 2026-12-17, 07:55–08:10 UTC, with some rechecked later that day:
   - CRTM's ArcGIS items and feature services;
   - the Comunidad's and EMT's CKAN catalogues;
   - the national access point (NAP), read without logging in;
   - the Mobility Database catalogue;
   - one fetch of each open Renfe, EMT and EMTF feed;
   - the official fares bulletin (BOCM 2025-12-31).
3. **Aggregate SQL** against the Madrid and Catalonia stores, plus line counts on CRTM's own interurban files (M89, Last-Modified 2026-12-11). The key figures were rerun independently after the two research passes.

**What was not done:**
- no account, login, key, terms acceptance, or contact with any operator or authority;
- no use of the CRTM widgets service or Metro de Madrid's app backend;
- no scraping;
- metromadrid.es showed a security page to the automated reader, so nothing on it was read;
- no change to code, regional behaviour, Catalonia, Production, Vercel or DNS.

**Status labels** used in the register and tables:

| Label | Meaning |
|---|---|
| **Verified** | Fetched, measured or called on the stated date. The figures are first-hand. |
| **Observed** | Read in a secondary source (press, a third-party repository, a search summary). Not confirmed independently. |
| **Not found** | Searched for in the sources named, and absent. Absence elsewhere is not proven. |
| **Unverified** | Plausible, but not checked. It needs confirmation before anyone relies on it. |

**Integration classes:**

| Class | Meaning |
|---|---|
| **Integrated** | Fully integrated, and checked to work through the MCP server. |
| **Partial** | Ingested, but limited, or working with known defects. |
| **Available** | An official open source exists, but Vialo does not use it. |
| **None** | No official open data source was found. |
| **Blocked** | Needs credentials, permission, a licence decision or further investigation. |

**Evidence files.** Evidence that contains real operator data is kept **outside the repository** on the maintainer's machine. It is not committed, following the rule that CRTM, EMT and EMTF data stays out of public paths. Each file is referred to below as `evidence:<path>`.

| Path | Contents |
|---|---|
| `mcp-calls/NN-*.json` | Each MCP call: request, text answer and structured output. |
| `mcp-calls/raw-m89/` | CRTM interurban `calendar.txt`, `calendar_dates.txt`, `routes.txt`, `trips.txt` (2026-12-11 version). |
| `mcp-calls/madrid-mcp-audit.md` | The testing write-up. |
| `sources/madrid-sources-audit.md` | The source research write-up, with every URL. |
| `sources/nap_*.html` | NAP dataset pages as read. |
| `sources/bocm_precios.pdf` | The official 2026 price tables. |

This document quotes only short excerpts of MCP answers, plus aggregate counts, line numbers and stop ids. It copies no GTFS rows or feed responses. None of the sources contains personal or passenger data: they are timetables, stop lists, alerts and vehicle predictions. §13 explains how to reproduce every check from the public sources.

## 1. Findings register

Every major finding, with its status, source, evidence and date. The rest of the document refers to findings by id, for example (F8).

### Metro de Madrid

| Id | Finding | Status | Source | Evidence | Checked |
|---|---|---|---|---|---|
| F1 | CRTM's Metro GTFS expired on 2026-05-27 and has not been republished. | Verified | NAP dataset 933 (validity 2025-01-01 → 2026-05-27); Mobility Database `mdb-794` inactive; MobilityData issue #1776 open | `evidence:sources/nap_933.html`, `feeds_v2.csv` | 2026-12-17 |
| F2 | CRTM's Metro GTFS item (`arcgis.com/…/items/5c7f2951962540d69ffe8f640d94c246`) answers `403 GWM_0003` and is no longer in the owner's public item list (5 GTFS items left: M5, M6, M9, M10, M89). The reason is unknown. | Verified | ArcGIS REST item and owner search | Recorded in `evidence:sources/madrid-sources-audit.md` (C1) | 2026-12-17, 07:58 and 08:08 UTC, rechecked later the same day |
| F3 | No open live arrivals, incidents or lift-status feed exists for Metro. | Not found | CRTM ArcGIS (151 public items), datos.comunidad.madrid CKAN, NAP | `evidence:sources/madrid-sources-audit.md` (b.2) | 2026-12-17 |
| F4 | **Metro de Madrid's legal notice requires written permission to reuse its website or app data.** | **Unverified** | Only a third-party repository (`anti-miguel/datamad-2026-datos`) says so. The legal notice itself could not be read: metromadrid.es blocked the automated reader. | none first-hand | 2026-12-17 (attempt) |
| F5 | `plan_journey` routes around Metro without saying so. Plaza de Castilla → Sol (`est_90_21` → `est_90_58`) answers `174 → C4b, 1 transfer`. The structured output lists Metro as `coverage: "scheduled-only"`, although it has no timetable. | Verified | MCP | `evidence:mcp-calls/07-plan1.json` | 2026-12-17 |
| F6 | Boards, `nearby` and `service_alerts` do state the Metro limitation: "Metro de Madrid: no valid timetable and no open live data…". Alerts are answered as "unknown, not 'no disruption'". | Verified | MCP | `evidence:mcp-calls/04-board-bus.json`, `06-nearby.json`, `09-disrupt.json` | 2026-12-17 |

### Cercanías (Renfe)

| Id | Finding | Status | Source | Evidence | Checked |
|---|---|---|---|---|---|
| F7 | Live Cercanías trip updates join the timetable: 143 Madrid trips, with 143/143 trip ids and 152/152 stop ids matched. Cancellations and alerts reach the answers. | Verified | `gtfsrt.renfe.com/{trip_updates,alerts}.pb`; MCP | `evidence:sources/madrid-sources-audit.md` (b.1); `mcp-calls/03-board-cerc.json`, `14-cancel.json` | 2026-12-17 |
| F8 | Renfe's Cercanías file is not republished daily. Last-Modified was still 2026-12-16 03:09 UTC on 2026-12-17 07:26 UTC. The current file ends on 2027-01-14. | Verified | `ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip` (HTTP headers) | Headers noted in PR #13 `docs/madrid.md` | 2026-12-17 |
| F9 | Renfe publishes C9 (Cercedilla–Cotos) as a bus route (`route_type 3`). A live Renfe alert says the train service is suspended and replaced by buses that need a seat reservation. The board shows the row as `ESTIMACIÓN EN VIVO` without saying it is a bus. | Verified | Renfe GTFS and alerts; MCP | `evidence:mcp-calls/03-board-cerc.json`, `09-disrupt.json` | 2026-12-17 |

### CRTM buses (feed-data findings)

| Id | Finding | Status | Source | Evidence | Checked |
|---|---|---|---|---|---|
| F10 | **Feed data:** CRTM's interurban file has 354 routes, of which **19 have no trips**: 196, 223, 224, 224A, 226, 227, 229, 720–728, 819, N702 and N908. | Verified | CRTM M89 `routes.txt` / `trips.txt`; store `40cb0df7fcd6` | `evidence:mcp-calls/raw-m89/`; query Q1 (§13) | 2026-12-17 |
| F11 | **Feed data:** CRTM's town-bus file has 117 routes, of which **5 have no trips**: Colmenar Viejo 1 and 2, Algete I1, Tres Cantos 5, Valdemoro SE. 33 municipalities have trips. | Verified | CRTM M9; store | Query Q1 | 2026-12-17 |
| F12 | **Feed data:** for 28 interurban lines (560–567, 650A–659, 815, N901, N902, N906, 414) and 5 town lines (Pozuelo 1/2/3, and lines 1 and 2 of municipality code 080), the Monday–Thursday calendars end between 2026-12-07 and 2026-12-10. Their Friday–Sunday calendars run into 2027/2028. Example: line 563's Wednesday–Thursday services are valid only 2026-12-09 → 2026-12-10. The store has 302 interurban routes with service on Thu 2026-12-17, against 330 on Fri 2026-12-18. | Verified (file contents); **real-world service not checked** | CRTM M89 `calendar.txt`; store | `evidence:mcp-calls/raw-m89/calendar.txt`; query Q2 | 2026-12-17 |
| F13 | Because of F12, the board at Pozuelo station (`par_8_06296`, lines 3, 563, 658) answers "No departure in the next 240 min" at 09:00 on a Thursday. The server checks expiry per feed, not per route, so it does not detect the gap. | Verified | MCP | `evidence:mcp-calls/05-pio.json` | 2026-12-17 |
| F14 | **Feed data:** in the stored interurban timetable, **1,025 consecutive-stop hops over 3 km, in 529 trips, imply more than 150 km/h.** A further **1,702 hops over 3 km, in 378 trips, take zero seconds**, and 15 go backwards. Town buses: 6 fast hops and 1 zero-length hop. EMT, Metro Ligero and Renfe: none. The store keeps published times unchanged (PR #13 `docs/madrid.md`, "Data quality"), so these are CRTM's published times. The upstream `stop_times.txt` rows were not re-read. | Verified (store) | Store `40cb0df7fcd6` | Query Q3 | 2026-12-17 |
| F15 | The planner uses such hops. Line 671 is stored as Collado Villalba (Zoco) 06:28:05 → Ciudad Universitaria (Escuela de Estadística) 06:32:38, about 33 km in 4.5 minutes, every hour. `plan_journey` Cercedilla → Atocha (`REN_12006` → `REN_18000`) recommends `684 → 671 → 133 → 146 → C4b, 4 transfers` through it. | Verified | Store; MCP | Query Q4; `evidence:mcp-calls/07-plan1.json` | 2026-12-17 |
| F16 | Near-duplicate departures: on 2026-12-17, 35,931 of 625,440 interurban departures (5.7%) and 2,980 of 174,384 town-bus departures (1.7%) repeat another departure of the same route, stop, headsign and exact time (last stops excluded). Example: `par_8_15797` lists `6 → REAL-EST.VILLALBA 09:19` twice; the two trips differ by 1 s at the last stop. | Verified (rerun independently) | Store; MCP | Query Q5; `evidence:mcp-calls/04-board-bus.json` | 2026-12-17 |
| F17 | CRTM live bus data exists but is not open. It has fed Google Maps since April 2026 and 555 stop panels since August 2026. There are 0 real-time items among CRTM's 151 public ArcGIS items, 0 CKAN results for "tiempo real", and on the NAP only Renfe, EMT and EMTF have Madrid live feeds. | Existence: Observed (CRTM press 2026-04-17, 2026-08-14). No open feed: Verified | ArcGIS, CKAN, NAP; press | `evidence:sources/madrid-sources-audit.md` (b.5, C13) | 2026-12-17 |
| F18 | The interurban timetable names `CRTM` as the agency on every route. Operator files on the NAP need a login and cover about 78 of 354 routes. | Verified | CRTM M89; NAP pages 1677, 1679, 1680, 1744 | `evidence:sources/nap_*.html` | 2026-12-17 |
| F19 | The Comunidad has 36 municipalities with town buses: CRTM's GTFS (35 coded, 33 with trips) together with its ArcGIS network (35, including Fuenlabrada). | Union: Verified. CRTM's 2024 annual-report figure of 36: Observed (press summary) | CRTM M9; ArcGIS `M9_Red` | `evidence:sources/madrid-sources-audit.md` (C3, C4) | 2026-12-17 |

### EMT, EMT Fuenlabrada, fares and other networks

| Id | Finding | Status | Source | Evidence | Checked |
|---|---|---|---|---|---|
| F20 | EMT's alerts feed is open (no key, ODbL): 109 alerts, all line-level. Vialo shows them. | Verified | `openapi.emtmadrid.es/v1/bus/servicealerts/proto`; MCP | `evidence:mcp-calls/04-board-bus.json`, `09-disrupt.json` | 2026-12-17 |
| F21 | EMT live arrivals need MobilityLabs credentials. The terms allow commercial reuse. They state **no** quota and say nothing either way about one personal key serving a public audience. | Terms: Verified. Quota and public-serving policy: Unverified (visible only after registering) | `mobilitylabs.emtmadrid.es/sip/terms-of-use` | `evidence:sources/madrid-sources-audit.md` (b.4) | 2026-12-17 |
| F22 | EMT Fuenlabrada's Optibus feeds work: 51/51 trip updates joined, 27 vehicles, 2 alerts. No licence is stated on the feeds or in the GTFS. The NAP copy falls under the NAP licence but needs a login. EMTF's own legal pages could not be read (site timed out). | Feeds: Verified. Licence: Unverified | Optibus endpoints; NAP 1628 | `evidence:sources/nap_1628.html` | 2026-12-17 |
| F23 | Official 2026 prices exist only as a PDF: BOCM 2025-12-31. Stops in CRTM's files carry a fare zone (`zone_id`), and the 8 zone polygons are on ArcGIS. No operator publishes GTFS-Fares. No 2027 bulletin was found. A new payment system for 2027 is reported in the press. | PDF, zones, no GTFS-Fares: Verified. 2027 bulletin: Not found. Payment change: Observed | BOCM PDF; CRTM GTFS; ArcGIS `CoronasTarifarias_Vigentes_CRTM` | `evidence:sources/bocm_precios.pdf` | 2026-12-17 |
| F24 | `plan_journey` ignores service alerts. Aranjuez → Sol on 2026-12-18 at 18:00 arrives at Sol, which a Renfe alert announces as closed 17:00–20:30 that day. Móstoles → Atocha on 2026-12-19 uses the C5 section under announced works. `check_journey_disruptions` does show these alerts. | Verified | MCP | `evidence:mcp-calls/09-disrupt.json`, `10-misc.json` | 2026-12-17 |
| F25 | Name resolution: `Soto del Real` is not found. `Collado Villalba` silently resolves to the bus station. `Puerta del Sol` finds only two Móstoles stops. `Chamartn` and `Atocha Renfe` find nothing. CRTM stop names carry no town. 316 CRTM stops in the store are served by no route. | Verified | MCP; store | `evidence:mcp-calls/01-resolve.json`, `02-resolve2.json` | 2026-12-17 |
| F26 | Metro Ligero ML1 is run by Metros Ligeros de Madrid S.A. (not Metro de Madrid). Line 9B is run by TFM, with its own fares. | ML1: Observed (the BOCM names the company separately). 9B/TFM: Verified (BOCM, ArcGIS line list) | BOCM; ArcGIS `M4` | `evidence:sources/madrid-sources-audit.md` (C5, C6) | 2026-12-17 |
| F27 | On-demand services exist: Sierra Norte (42 municipalities) and a weekend pilot on lines 911/912. No dataset was found for either. | Services: Observed (press). Data: Not found | CKAN, NAP, ArcGIS, Mobility Database | `evidence:sources/madrid-sources-audit.md` (b.8) | 2026-12-17 |
| F28 | BiciMAD licence conflict: CC BY-NC on EMT's portal against CC BY 4.0 in the Mobility Database. | Verified (both read) | EMT CKAN; Mobility Database | `evidence:sources/madrid-sources-audit.md` (b.10) | 2026-12-17 |

### Catalonia (comparison)

| Id | Finding | Status | Source | Evidence | Checked |
|---|---|---|---|---|---|
| F29 | Catalonia's ATM timetable has the same kinds of anomaly: 1,695 fast hops and 456 zero-length hops over 3 km, and 28 of 2,436 routes without trips. | Verified (store) | Store `7ec1feb737c0` | Queries Q1, Q3 | 2026-12-17 |

## 2. Operator and network inventory

Every public transport network in the Comunidad, whether or not Vialo covers it. "CRTM system" means CRTM's integrated fares and planning apply.

| # | Network | Operator | Size (source) | CRTM system | Vialo today |
|---|---|---|---|---|---|
| 1 | **Cercanías Madrid** C1–C10 (C4a/b, C8a/b; C9 currently a replacement bus, F9) | Renfe Viajeros | 38 routes (Renfe GTFS, 2026-12-16) | Yes (Abono); Renfe sells its own singles | Live |
| 2 | **Metro de Madrid** L1–L12 + Ramal, incl. MetroSur/Norte/Este | Metro de Madrid S.A. | 293 station records (ArcGIS `M4_Estaciones`, edited 2026-12-16) | Yes | Stations only (F1, F5) |
| 2b | **Metro line 9B** | TFM (concession, own fares, F26) | part of L9 | Yes | Stations only |
| 3 | **ML1** Metro Ligero | Metros Ligeros de Madrid S.A. (Observed, F26) | 1 route | Yes | Timetable |
| 4 | **ML2, ML3** | Metro Ligero Oeste S.A. | 2 routes | Yes | Timetable |
| 5 | **ML4 Tranvía de Parla** | Tranvía de Parla S.A. | 1 route (M10: 4 routes, 96 stops, 3,001 trips) | Yes | Timetable |
| 6 | **EMT Madrid** city buses (day, 32 night lines, airport 203/200/101, zero-fare 001/002) | EMT (Ayuntamiento) | 238 routes, 4,943 stops (GTFS 2026-12-15) | Yes | Nominal timetable + live alerts |
| 7 | **CRTM interurban buses** (day + N) | about 26–27 concessionaires (ALSA, Avanza, Arriva, Martín, Ruiz, Autoperiferia, Samar, AISA, Interbus…) | 354 routes, 335 with trips in the file (F10) | Yes | Timetable, with feed anomalies |
| 8 | **Municipal town buses** outside Madrid city | urban concessions, EMTF and interurban concessionaires | 36 municipalities (F19); 33 with trips in CRTM's file (F11) | Yes | Timetable for 33 |
| 9 | **EMT Fuenlabrada** | EMT Fuenlabrada (municipal) | 8 routes, 173 stops (NAP 1628) | Yes | Off: licence (F22) |
| 10 | **On-demand, Sierra Norte** | Mancomunidad Valle Norte del Lozoya (Observed) | 42 municipalities | Comunidad-funded | None (F27) |
| 11 | **Weekend on-demand pilot,** lines 911/912 | CRTM concession (Observed) | 2 lines | Yes | None (F27) |
| 12 | **Renfe Media Distancia / Regional / AVANT / AVE / AVLO** at Comunidad stations | Renfe | national file: 671 routes | No (state) | National workstream |
| 13 | **Ouigo, Iryo** | private | NAP 1515 (login); Iryo unofficial only | No | National workstream |
| 14 | **State long-distance coaches** | ALSA, AISA… | NAP | No | National workstream |
| 15 | **Airport access** (Metro L8 + supplement, C1/C10, EMT 203/200/101/N27/N32, interurban 822/824/827/828) | mixed | — | Mixed fares | Everything except Metro |
| 16 | **Teleférico de Madrid** | EMT | Closed; reopening reported for about Q1 2027 (Observed) | No | None |
| 17 | **Tourist trains** (Tren de la Fresa…) | Renfe / Museo del Ferrocarril (Observed) | seasonal | No | None |
| 18 | **Bike share:** BiciMAD, BicinRivas, bibo (Boadilla) | EMT, Rivas council, nextbike | GBFS live (Verified) | Complementary | None (F28) |

No river transport, funicular or other rail system was found in the CRTM and Comunidad catalogues (Not found).

## 3. Coverage matrix

### 3.1 Network × capability

| Network | Static timetable | Live departures | Delays / cancellations | Alerts | Vehicle positions | Stops / stations | Lines / trips | Fares |
|---|---|---|---|---|---|---|---|---|
| Cercanías | Integrated (F7) | Integrated (F7) | Integrated (F7) | Integrated (F7) | Integrated, used for platform hints only | Integrated | Integrated | None open for singles; Abono zones Available (F23) |
| Metro de Madrid (+ TFM 9B) | **None** (F1, F2) | None (F3) | None (F3) | None (F3) | None | Partial: stations, entrances, static step-free (F6) | Available: topology only | Available: PDF (F23) |
| ML1–ML3, Tranvía de Parla | Integrated | None | None | None | None | Integrated | Integrated | Available: PDF |
| EMT Madrid | Partial: nominal times | Blocked: credentials (F21) | None open | **Integrated (F20)** | Blocked: per-arrival only | Integrated | Integrated | Available: PDF |
| CRTM interurban | **Partial:** feed gaps and anomalies (F10, F12, F14, F16) | None (F17) | None (F17) | None (F17) | None | Integrated | Partial: operator per line Blocked (F18) | Available: PDF + `zone_id` |
| Town buses, 33 municipalities | Partial: 5 lines' Mon–Thu calendars end (F12) | None | None | None | None | Integrated | Integrated | Available: PDF |
| Colmenar Viejo 1/2, Algete I1, Tres Cantos 5, Valdemoro SE | **None in the feed** (F11) | None | None | None | None | Available: ArcGIS topology | Available: topology | Available: PDF |
| EMT Fuenlabrada | Blocked: licence (F22) | Blocked (F22) | Blocked | Blocked | Blocked | Available: CRTM topology | Blocked | Available: PDF |
| On-demand | None (F27) | None | None | None | None | None | None | None |

### 3.2 Per network, with sources

#### Cercanías Madrid (Renfe): the one complete network

| Capability | Status | Source and evidence |
|---|---|---|
| Timetable | Integrated | Renfe `fomento_transit.zip` (CC BY 4.0), routes `^10T`, valid to 2027-01-14 (F8). |
| Live departures | Integrated | `trip_updates.pb` (F7). Example: `stop_board REN_18000` → `C5 → Móstoles-El Soto · 3 min (09:03) · EN TIEMPO REAL (3 min de retraso)`. The feed gives one stop update per trip, so most times are labelled "live estimate". |
| Cancellations | Integrated | `C4b → Parla · 09:25 · CANCELADO`; the planner skipped that train (F7). |
| Alerts | Integrated, but not in `plan_journey` | 4 Madrid alerts on 2026-12-17. Quoted by boards, `service_alerts` and `check_journey_disruptions`; ignored by `plan_journey` (F24). Renfe gives no cause or effect codes. |
| Vehicle positions | Integrated (internal) | Used for platform hints. No position tool, by product scope. |
| Snapshot gaps | Guarded by PR #29 (under review) | Renfe sometimes publishes snapshots with no Madrid trips. PR #29 holds the last complete snapshot for up to 180 s. |
| Fares | None open | Renfe single prices are not in the BOCM, and no open source has them. |

#### Metro de Madrid: the largest gap

| Capability | Status | Source and evidence |
|---|---|---|
| Timetable | **None** | F1, F2. Generating trips from headways is ruled out by decision D6 (`docs/madrid.md`). |
| Stations, entrances | Partial | ArcGIS `M4_Red`. Example: `SOL [est_90_58] — … 9 entrance(s), 1 listed as step-free`. Entrance hours and line order are not carried. |
| Live, incidents, lifts | **None open** | F3. Whether Metro would allow reuse with permission is **unverified** (F4). |
| Boards, nearby, alerts | Honest | F6. |
| Journeys | **Silently missing** | F5. |
| Fares | Available (PDF) | Zone A single €1.50–2.00 by station count (the counting rule was not found), 10 trips €7.30, airport supplement €3.00. TFM has its own fares (F23, F26). |

#### Metro Ligero and Tranvía de Parla

| Capability | Status | Source and evidence |
|---|---|---|
| Timetable | Integrated | CRTM M10 (= NAP 1226), valid to 2027-12-10. Example: `ML4 → VENUS SUR · <1 min (09:01) · SEGÚN HORARIO`. |
| Live, alerts, positions | None | No open source (Not found). Alerts are answered as "unknown". |
| Wording | Minor defect | The footer says "Metro" for Metro Ligero. |

#### EMT Madrid

| Capability | Status | Source and evidence |
|---|---|---|
| Timetable | Partial | `gtfs_emt.zip` (ODC-BY), valid to 2027-12-31. Times are nominal because EMT runs by frequency, and answers say so. |
| Alerts | **Integrated** | F20. |
| Live arrivals | **Blocked** | F21. Vialo's adapter has never run against real responses, so it never labels times live. |
| Accessibility, zones | None | The GTFS has no `wheelchair_boarding` and no `zone_id`. |

#### CRTM interurban and town buses

| Capability | Status | Source and evidence |
|---|---|---|
| Timetable | **Partial** | CRTM M89 / M9 (= NAP 1160). Feed-data findings F10–F16. |
| Live, alerts | **None open** | F17. |
| Operator per line | Blocked | F18. |
| Fares | Available | €3.00 interurban single; 10 trips by zone pair €5.10–22.40; €1.50 town-bus single; zones per stop (F23). |

#### EMT Fuenlabrada

Blocked on its licence (F22). Vialo has the feeds configured but switched off, and the feeds themselves work.

## 4. Integration status per network

| Network | Status | Riders get today |
|---|---|---|
| Cercanías | **Integrated** | Live departures, delays, cancellations, alerts, journeys. |
| Metro de Madrid | **None** (timetable); Partial (stations) | Station and entrance information, with stops a short walk away suggested. No departures, no journey legs. |
| Metro Ligero, Parla tram | **Partial** | Timetable departures and journeys. |
| EMT | **Partial** (nominal times, live alerts); arrivals **Blocked** | Approximate times and live alerts. |
| CRTM interurban | **Partial**, with feed anomalies | Timetable departures and journeys. Empty or implausible where the file is (F10–F16). |
| Town buses | **Partial** (33 of 36 municipalities) | Timetable. Nothing for the 5 routes without trips or for Fuenlabrada. |
| EMT Fuenlabrada | **Blocked** | Nothing. |
| On-demand | **None** | Nothing. |
| Fares | **Available** (PDF); use **Blocked** on a policy decision | An honest refusal: "Region 'madrid' has no fare data…". |
| Teleférico, tourist trains, bike share | **None** / out of scope | Nothing. |
| National rail and coaches | National workstream | Cross-region journeys are refused with `several-regions`. |

## 5. Missing capabilities and their impact

Ranked by impact on riders. Every item can be reproduced (§13).

### 5.1 Metro is absent, and journeys don't say so (F1, F2, F5)

- **Impact:** the highest. Metro is the backbone of travel inside Madrid city, so city journeys come out roundabout, and the rider is never told why.
- **Vialo can fix:** the honesty gap. Journeys can name the excluded operator, and the JSON can stop calling Metro `scheduled-only`.
- **Vialo cannot fix:** the missing timetable itself.

### 5.2 Gaps and anomalies in CRTM's published timetables (F10–F16)

These are **feed-data findings**: they describe CRTM's files, not the buses on the street.

- **Routes without trips (F10, F11).** The routes' own names show which corridors the file leaves without a timetable:
  - Colmenar Viejo / Sierra Norte (720–728, N702);
  - Madrid–Alcalá (223, 227, 229);
  - Madrid–Torrejón (224, 224A, 226);
  - La Acebeda (196) and Rascafría–Cotos (819).

  Whether other lines still give each town some timetabled service was not computed (§12). This is also why "Soto del Real" is not found (F25).
- **Monday–Thursday calendars that end (F12, F13).** Boards say "No departure" on four days a week for 33 lines, and journeys avoid those lines. The server cannot tell this apart from a real absence of service.
- **Implausible times (F14, F15).** The planner recommends connections no bus could make.
- **Near-duplicates (F16).** Boards list the same bus twice and overstate frequency.

**Impact:** riders on these corridors get empty, missing or impossible answers, with the same confidence as good data.
**Vialo can:** detect these patterns, contain them, and say so in answers.
**Only CRTM can:** correct the files.

### 5.3 No fares (F23)

- **Impact:** high for "which ticket should I buy", which works in Catalonia.
- **The data:** prices exist only as a PDF, zones are machine-readable, 2027 prices are not published, and a payment change is reported for 2027.
- **Why it is a decision:** Vialo's rule is that prices come from a feed (`docs/fares.md`), so using the PDF needs the maintainer's decision (§7, M3).

### 5.4 `plan_journey` ignores announced closures (F24)

- **Impact:** high on disruption days.
- **Scope:** the behaviour is shared with Catalonia, so a fix is shared code.

### 5.5 No live data for buses or light rail (F17, F21, F22)

In Madrid only Cercanías times are live. Every bus answer is a timetable time, and for EMT a nominal one.

### 5.6 Stop search (F25)

- **Impact:** wrong origins planned, and agents have to ask riders to rephrase.
- **Possible fix:** ArcGIS `M8_Red` has a municipality code per stop (Available, not integrated), which could add the town.

### 5.7 Smaller defects

| Defect | Repro | Shared with Catalonia |
|---|---|---|
| C9 replacement bus shown as a train, and called "live-verified" by `check_journey_disruptions` (F9) | `stop_board {"stop_id":"REN_12006"}` | No |
| `line: "C4"` excludes C4a/C4b | `stop_board {"stop_id":"REN_18000","line":"C4"}` | Yes |
| "late at an earlier stop" at a train's first stop (`src/stops/board.ts`) | `stop_board {"stop_id":"REN_17000"}` | Yes |
| A cancelled row carries `dataStatus: "EN TIEMPO REAL"` in JSON | `evidence:mcp-calls/14-cancel.json` | Likely (shared code; not checked in Catalonia) |
| `lines_at_stop` repeats a line once per route variant | `lines_at_stop {"stop_id":"REN_18000"}` → 26 entries | Yes |
| Metro Ligero footer says "Metro"; circular lines show their own stop as destination; `nearby` is English-only; `stop_board` takes no future time | §3.2 | Partly |

### 5.8 Operational dependencies

- **Renfe timetable horizon:**
  - The Renfe file ends 2027-01-14 and is not republished daily (F8).
  - The Preview needs a rebuild by 2027-01-07 (PR #13 `docs/madrid.md`).
  - The production refresh workflow ran 11 hours late on 2026-12-16.
- **Metro republication recipe:** the recipe in `docs/madrid.md` points at the CRTM item that is now private (F2).

## 6. Remaining tasks

None of these is implemented in this PR. "Shared" marks code that Catalonia also uses. Since Catalonia's ATM file has the same anomalies (F29), the data filters (T2–T5) must be **switched on per region**. Applied everywhere, they would change Catalonia's answers, and that is a separate decision (§7, M7).

| # | Task | Area | Size | Done when |
|---|---|---|---|---|
| T1 | Journeys name an operator that has no timetable and was excluded ("Metro de Madrid is not included: no valid timetable"). `realtimeOperators` reports it as having no timetable. | `src/journey` (shared mechanism) | S | Plaza de Castilla → Sol names the exclusion; Catalonia's golden answers are unchanged. |
| T2 | Detect routes published without trips at ingest. Report them in `coverage_report`, `resolve_stop` and `lines_at_stop` ("CRTM's timetable has no trips for line 728"). | ingest + `src/stops` | M | The 19 + 5 routes are listed. |
| T3 | Detect per-route calendar gaps: a route that has some weekdays but not others over the next 14 days, while its feed is still valid. Say so in boards and journeys: "the published timetable for line 563 lists no Monday–Thursday service after 10 Dec; this is a gap in CRTM's data". | ingest + board and journey notes | M | The Pozuelo Thursday board explains the gap. |
| T4 | Plausibility filter: keep hops over 3 km that imply more than 150 km/h, or take zero seconds, out of routing. Flag them on boards. Published times are never changed. | ingest (flag) + planner | M | Cercedilla → Atocha no longer uses the 671 hop. **Decision M6:** drop the hop, or the whole trip. |
| T5 | Remove near-duplicate trips: same route, headsign and stops, every time within 2 s. | ingest | S | `par_8_15797` lists line 6 at 09:19 once. |
| T6 | Stop search by town, using ArcGIS municipality codes. Offer both a bus station and a train station instead of silently picking one. | Madrid source + `src/stops` (shared) | M | "Soto del Real" and "Collado Villalba" return candidates with towns. |
| T7 | Present Renfe's C9 replacement as a bus that needs a reservation, and never call it "live-verified". | `src/stops/board.ts`, disruption check | S | The Cercedilla row reads as a bus. |
| T8 | Line families: `line: "C4"` also matches C4a/C4b, and the answer says so. | `src/stops` (shared; also Rodalies R2N/R2S) | S | "Next C4" at Atocha gives the 6-minute train. |
| T9 | `plan_journey` checks active alerts on its legs. At minimum it warns; it drops a leg only when the alert's selector and time window are exact. | `src/journey` (shared) | M | Aranjuez → Sol at 18:00 on 2026-12-18 warns about Sol. |
| T10 | Small fixes: the cancelled row's `dataStatus`, "at an earlier stop" at the first stop, the Metro Ligero wording, `nearby` language, `lines_at_stop` variants. | shared | S each | Each has a test. |
| T11 | Update the Metro republication recipe: watch for a new CRTM item (owner search `ConsorcioRegional`), NAP 933 dates and MobilityData #1776. | `docs/madrid.md` (PR #13) | XS | — |

Each task goes in its own PR, kept separate from PR #13 and PR #29. Every PR that touches shared code must show Catalonia's golden answers unchanged.

## 7. Decisions for the maintainer

These need the maintainer. Vialo's developers must not make them, and nothing here has been started.

| # | Decision | Options | What depends on it | Notes |
|---|---|---|---|---|
| M1 | **EMT live arrivals** | (a) Register a MobilityLabs key yourself and accept that the terms are silent on quota and on public serving; (b) wait. | Live EMT arrivals: run `npm run verify:emt`, fix the adapter, then label times live. | F21. The key is personal; EMT may monitor and block it. |
| M2 | **EMT Fuenlabrada licence** | (a) Ask EMTF for a written licence; (b) log in to the NAP and use its copy under the NAP licence; (c) leave it off. | Fuenlabrada timetable plus live data, which would be Madrid's second live bus network. | F22. Contacting EMTF and logging in to the NAP are both your call. |
| M3 | **Fares** | (a) Encode the BOCM tables by hand as a dated, versioned table, an exception to "prices come from a feed"; (b) wait for CRTM GTFS-Fares (no announced date). | `fare_quote`, `recommend_fare_title`, journey fares. | F23. Under (a), wait for the 2027 bulletin and the payment-system change. Metro's station-count rule was not found; Renfe singles would stay unknown. |
| M4 | **Metro and CRTM live data by permission** | (a) Ask Metro de Madrid and/or CRTM for permission or a feed; (b) wait for open publication. | Metro departures, live interurban buses. | F3, F4, F17. Whether Metro requires written permission is itself **unverified** (F4). |
| M5 | **NAP login** | Log in (yes/no). | Operator per line (F18), the EMTF NAP copy (M2), Ouigo (national). | The account would be yours. |
| M6 | **Plausibility filter strength** | Drop only the implausible hop, or the whole trip. | T4. | Dropping the trip is safer but loses valid parts of the trip. |
| M7 | **Data filters in Catalonia** | Madrid only, or also Catalonia. | T2–T5. | F29: Catalonia's answers would change. |
| M8 | **Scope of complementary services** | Bike share, the Teleférico, on-demand services as static descriptions. | — | The MCP-first scope suggests no. BiciMAD's licence is in conflict (F28). |
| M9 | **Madrid in Production** | Enable now, after Level 1, or later. | Public availability. | Madrid is on Preview only. This audit recommends Level 1 first (§10). |

## 8. Dependencies, credentials, licences, blockers

| # | Blocker | Kind | What unblocks it | Who | Finding |
|---|---|---|---|---|---|
| B1 | Metro timetable expired; its CRTM item is private | Publisher | CRTM republishes | CRTM | F1, F2 |
| B2 | Metro live data, incidents, lifts are on Metro's web and app only. Whether reuse needs written permission is **unverified**. | Permission (unverified) | An open feed, or written permission | Metro / maintainer (M4) | F3, F4 |
| B3 | CRTM live data and alerts exist but are not open. The CRTM licence covers static data only, and the widgets service is excluded by rule. | Publisher / permission | GTFS-RT or SIRI on the NAP, or a data agreement | CRTM / maintainer (M4) | F17 |
| B4 | EMT arrivals need credentials | Credentials | M1 | Maintainer | F21 |
| B5 | EMTF has no stated licence | Licence | M2 | Maintainer / EMTF | F22 |
| B6 | Operator per interurban line | Credentials / data | M5, or a code table from CRTM | Maintainer / CRTM | F18 |
| B7 | Fares are PDF-only, and Vialo's rule is feed-only | Policy + data | M3 | Maintainer | F23 |
| B8 | CRTM routes without trips, calendars that end, implausible times | Publisher data | CRTM corrects its files; T2–T5 contain the effects meanwhile | CRTM | F10–F16 |
| B9 | BiciMAD licence conflict | Licence | EMT clarifies | EMT / maintainer | F28 |
| B10 | On-demand services: no data | Publisher | Any dataset (GTFS-Flex would fit) | CRTM / Mancomunidad | F27 |
| B11 | Renfe horizon about 4 weeks; the refresh workflow runs late | Operations | A reliable daily rebuild; the Preview rebuilt by 2027-01-07 | Maintainer | F8 |

**Licences of the sources already in use:**
- Renfe: CC BY 4.0.
- CRTM: the CRTM licence ("Powered by CRTM").
- EMT GTFS: ODC-BY plus the MobilityLabs terms.
- EMT alerts: ODbL.

Every Madrid answer already carries these credits in its `attribution`.

## 9. Prioritised roadmap

The ordering rule: first stop giving wrong or silent answers, then add what is open, then what needs decisions, then what needs publishers.

| Phase | Contents | Depends on | Outcome |
|---|---|---|---|
| **0. In flight** | PR #29 (Renfe snapshot guard, under review). PR #13 docs: Preview rebuild by 2027-01-07, Metro recipe (T11). | Maintainer review | Madrid on Preview stays correct through the Renfe horizon. |
| **1. Honest Madrid** | T1, T2, T3, T4, T5, T7. | M6, M7 | Every answer is right, or says why it cannot be. **Meets Level 1** (§10), together with B11. |
| **2. Usable Madrid** | T6, T8, T9, T10. | Shared-code review | Agents find the right stop and avoid announced closures. |
| **3. Decisions** | M1 (EMT arrivals), M2 (Fuenlabrada), M3 (fares, after the 2027 bulletin). | Maintainer; EMT/EMTF terms; 2027 BOCM | Live data for the largest bus network, and fares. With phase 2, **meets Level 2** for everything open. |
| **4. Publishers** | Metro timetable as soon as CRTM republishes (ingest is ready, T11 recipe). CRTM live data if published, or by permission (M4). CRTM file corrections (T2/T3 surface them automatically). | CRTM, Metro | Metro in journeys; live interurban buses. Needed for **Level 3**. |
| **5. Out of scope unless decided** | On-demand services, the Teleférico, tourist trains, bike share (M8). National rail and coaches belong to the national workstream. | — | — |

None of these phases needs a Production change until M9.

## 10. Definition of "Madrid complete" and what is missing

Three levels. Vialo should claim only the level it meets.

| Level | Name | Definition | Met today? |
|---|---|---|---|
| **1** | **Madrid supported** | Every network in the CRTM system is either served from official open data, or named as not covered, with the reason, in **every** tool's answer, including journeys. No answer presents a feed gap or an implausible time as fact. Live data appears only where verified, with its age. | **No** |
| **2** | **Madrid complete (open data)** | Level 1, plus everything that is officially open, or obtainable through the maintainer's decisions, is integrated: EMT arrivals, EMT Fuenlabrada, fares, stop search by town, alerts in journeys, and the Metro timetable if and when CRTM republishes it. | **No** |
| **3** | **Parity with the official apps** | Level 2, plus live Metro, live CRTM buses and light rail, Metro incidents and lift status, and on-demand services. This depends entirely on publishers or permissions (B1–B3, B10). It cannot be planned as Vialo work. | **No** |

**Level 1 checklist:**

- [x] Every timetable that Renfe, EMT and CRTM publish openly is ingested (Renfe, EMT, M89, M9, M10).
- [x] Boards, `nearby` and `service_alerts` name operators without data (F6).
- [x] Live data only where verified, with its age shown (Renfe; EMT alerts; PR #29 guards Renfe gaps).
- [ ] Journeys name excluded operators: **T1**.
- [ ] Routes published without trips are detected and named: **T2**.
- [ ] Per-route calendar gaps are detected and stated: **T3**.
- [ ] Implausible times are kept out of journeys: **T4**.
- [ ] Near-duplicate departures are removed: **T5**.
- [ ] Replacement services are shown as what they are: **T7**.
- [ ] The timetable horizon is kept ahead of expiry by a reliable rebuild: **B11** (the workflow runs late; the Preview needs a manual rebuild by 2027-01-07).

**Level 2 checklist:**

- [ ] Level 1.
- [ ] EMT live arrivals (M1).
- [ ] EMT Fuenlabrada (M2).
- [ ] Fares from the official tables (M3).
- [ ] Stop search by town (T6).
- [ ] Alerts in journeys (T9).
- [ ] Line families (T8).
- [ ] The Metro timetable, once CRTM republishes it (B1).

**What is missing today, to say "Vialo supports the entire Comunidad de Madrid" with confidence:**

1. **Metro de Madrid:** no valid timetable, so no departures and no journey legs. Journeys do not say that Metro was excluded. The timetable is CRTM's to publish (B1); the honesty fix is Vialo's (T1).
2. **Containment of CRTM's feed gaps and anomalies:**
   - 19 interurban and 5 town routes without trips;
   - 33 lines with no listed Monday–Thursday service;
   - 1,025 implausibly fast hops and 1,702 zero-length hops;
   - 5.7% near-duplicate departures (F16).

   The data is CRTM's (B8); detecting and stating it is Vialo's (T2–T5).
3. **Five town-bus networks without a timetable:** Colmenar Viejo, Algete I1, Tres Cantos 5 and Valdemoro SE are not in the feed (B8). Fuenlabrada depends on a licence decision (M2).
4. **Fares:** none. Needs a policy decision and the 2027 bulletin (M3).
5. **Live data beyond Cercanías:** EMT needs a key (M1) and Fuenlabrada a licence (M2). CRTM buses, Metro Ligero, the Parla tram and Metro have no open source (B2, B3).
6. **Journeys that respect announced closures** (T9).
7. **Stop search by town,** with no silent wrong picks (T6).
8. **On-demand services:** no data exists (B10).
9. **A reliable timetable refresh** before 2027-01-14 (B11).

**Honest status:**
- Vialo supports **Cercanías Madrid** fully.
- It supports **EMT, Metro Ligero and most CRTM buses** as timetable-only, with the feed anomalies above passed through unflagged.
- It does **not** support Metro de Madrid, the region's main mode, or fares.

That is not "the entire Comunidad". It should not be described that way until at least Level 1 is met.

## 11. Madrid compared with Catalonia

Catalonia is the reference because it is in Production. It was observed through the same server in the same minute (`evidence:mcp-calls/11-cat1.json`, `12-cat2.json`) and checked against its region config.

| Capability | Catalonia | Madrid | Can Madrid get it? |
|---|---|---|---|
| Suburban rail live | Rodalies: live | Cercanías: live, equivalent | Done |
| Second rail operator live | FGC feed configured (off by default on Vercel) | None (Metro Ligero has no feed) | No open source |
| Metro timetable and metro legs in journeys | Yes (TMB metro in ATM's integrated GTFS) | No | Only when CRTM republishes (B1) |
| Metro live | TMB with a key (key not on Vercel) | None open | Only with permission (B2, unverified) |
| Live bus arrivals | AMB live (open); TMB with a key | EMT with a key (M1); EMTF blocked (M2); CRTM none (B3) | Partly |
| Bus alerts | AMB (open); TMB with a key | **EMT live (open):** Madrid is ahead here | — |
| Fares | GTFS-Fares v2 (`€3.47 (T-Casual)`, zones, passes) | None | Only by hand-encoding (M3) |
| Transfers | Operator-published transfer times | Straight-line walking estimates (CRTM publishes none) | No open source |
| Timetable anomalies | ATM's file has the same kinds (F29) | CRTM's (F10–F16) | Containment is per region (M7) |
| Shared behaviour | Alerts ignored by journeys; exact line filter; no future time on boards | Same | Shared fixes (T8–T10) |

**Where parity is not possible from open data:** Metro live data and alerts, CRTM live data, operator transfer times, and fares as a feed. These belong in "Madrid complete" only as stated limits, not as work Vialo can finish.

## 12. Assumptions and open questions

Kept apart from the verified findings. Nothing in this section should be relied on until it is confirmed.

| # | Assumption or question | Why it matters | How to confirm |
|---|---|---|---|
| U1 | **Whether the CRTM routes without trips (F10, F11), and the lines whose Monday–Thursday calendars end (F12), actually run.** This audit assumes nothing either way; the findings describe the files only. | Decides whether answers should say "CRTM lists no timetable" or "no service". T3 uses the first wording for this reason. | CRTM's published PDF timetables or operator pages, read by a person. Not scraped. |
| U2 | **Metro de Madrid's reuse terms** (F4). The claim that written permission is required comes from a third-party repository. The legal notice was not inspected. | Decides whether asking for permission (M4) is the route at all. | A person reads metromadrid.es's legal notice in a browser. |
| U3 | Why CRTM's Metro item became private (F2): withdrawn, replaced, or temporary. | A new item id would need the T11 recipe. | Recheck the owner search and NAP 933 weekly. |
| U4 | Whether any of the 179 municipalities is left with no timetabled stop at all after F10. | Measures F10's real reach. | Join stops to ArcGIS municipality codes (part of T6). |
| U5 | The CRTM upstream `stop_times.txt` rows behind F14/F15 were not re-read; the store is documented to keep published times unchanged. | Rules out an ingest artefact. | Re-read the 671 trip in M89 `stop_times.txt` (74 MB). |
| U6 | EMT MobilityLabs quota and public-serving policy (F21). | Whether one key can serve the public. | Visible only after registering (M1). |
| U7 | EMTF's licence terms (F22): emtf.es timed out. | M2. | A person reads emtf.es legal pages. |
| U8 | 2027 fares and the reported 2027 payment change (F23). | M3 timing. | The BOCM, expected around year end. |
| U9 | ML1's operator (F26), the Teleférico reopening, the C9 reopening date, the on-demand details (F27), and CRTM's 2024 annual-report figures (F19). | Inventory accuracy. | Primary sources. |
| U10 | Real street walking times: the server uses straight-line estimates. | Journey accuracy. | Not planned. |
| U11 | Whether EMT live arrivals work at all: never seen, because no credentials were used. | M1. | `npm run verify:emt` after M1. |

## 13. Reproducing the checks

A developer can repeat every check from public sources, without credentials and without copying real operator data into the repository.

### 13.1 Rules while reproducing

- Keep all downloads, stores and outputs **outside the repository**, in a scratch directory. `data/` is git-ignored, but a separate directory is safer.
- Run the SQL below as written. It returns **counts or a single named example**, not row dumps.
- Paste only counts and short excerpts into issues and PRs. **Never commit CRTM, EMT or EMTF rows or responses** to `test/fixtures/` or any other path. Renfe data is CC BY 4.0 and already allowed in fixtures.
- None of these sources contains personal or passenger data. The care above is about operator data licences and keeping the repository small.
- No credentials, logins or terms acceptance are needed for any check here. Do not use the CRTM widgets service or Metro de Madrid's app backend.

### 13.2 Build a Madrid store

From a checkout of `main`, which has the Madrid region:

```sh
npm ci && npm run build
# Metro stations feed (CRTM ArcGIS, public); the same step scripts/vercel-build.sh runs
node dist/src/regions/madrid-metro-stations.js "$SCRATCH/madrid-metro-stations"
TRANSIT_MCP_MADRID_METRO_STATIONS_PATH="$SCRATCH/madrid-metro-stations" \
  npm run ingest -- --region madrid --data-dir "$SCRATCH/data"
# same for Catalonia, for the comparison (F29)
npm run ingest -- --region catalonia --data-dir "$SCRATCH/data"
```

The ingest report prints each feed's version and Last-Modified. Record them, because CRTM's files change; this audit used the 2026-12-10/11 versions.

### 13.3 Store queries

`DB="$SCRATCH/data/store/madrid/<version>/transit.sqlite"`.

**Q1:** routes without trips, per feed (F10, F11, F29):

```sql
SELECT feed_id, count(*) AS routes,
       sum(NOT EXISTS (SELECT 1 FROM trips t WHERE t.route_idx = r.route_idx)) AS without_trips
FROM routes r GROUP BY feed_id;
-- names only:
SELECT short_name FROM routes r
WHERE feed_id = 'crtm-interurbanos' AND NOT EXISTS (SELECT 1 FROM trips t WHERE t.route_idx = r.route_idx);
```

**Q2:** interurban routes with service on a Thursday and on a Friday (F12). `calendar.days` is a bitmask with Monday as bit 0, so Thursday = 8 and Friday = 16:

```sql
WITH d(date, bit) AS (VALUES (20261217, 8), (20261218, 16)),
active(date, service_idx) AS (
  SELECT d.date, c.service_idx FROM d JOIN calendar c
    ON d.date BETWEEN c.start_date AND c.end_date AND (c.days & d.bit) != 0
  WHERE NOT EXISTS (SELECT 1 FROM calendar_dates x
                    WHERE x.service_idx = c.service_idx AND x.date = d.date AND x.exception_type = 2)
  UNION
  SELECT x.date, x.service_idx FROM calendar_dates x JOIN d ON x.date = d.date WHERE x.exception_type = 1)
SELECT a.date, count(DISTINCT t.route_idx) AS routes_with_service
FROM active a JOIN trips t ON t.service_idx = a.service_idx JOIN routes r ON r.route_idx = t.route_idx
WHERE r.feed_id = 'crtm-interurbanos' GROUP BY a.date;
-- 2026-12-17: 302, 2026-12-18: 330 (store 40cb0df7fcd6)
```

**Q3:** implausible hops over 3 km, per feed (F14, F29):

```sql
WITH h AS (
  SELECT a.trip_idx, r.feed_id AS f, (b.arr - a.dep) AS dt,
    6371000*2*asin(sqrt(power(sin(radians(sb.lat-sa.lat)/2),2)
      + cos(radians(sa.lat))*cos(radians(sb.lat))*power(sin(radians(sb.lon-sa.lon)/2),2))) AS d
  FROM stop_times a
  JOIN stop_times b ON b.trip_idx = a.trip_idx
   AND b.stop_seq = (SELECT min(stop_seq) FROM stop_times c WHERE c.trip_idx = a.trip_idx AND c.stop_seq > a.stop_seq)
  JOIN stops sa ON sa.stop_idx = a.stop_idx JOIN stops sb ON sb.stop_idx = b.stop_idx
  JOIN trips t ON t.trip_idx = a.trip_idx JOIN routes r ON r.route_idx = t.route_idx
  WHERE a.interp = 0 AND b.interp = 0 AND d > 3000)
SELECT f,
  sum(dt > 0 AND d/dt*3.6 > 150) AS fast_hops,
  count(DISTINCT CASE WHEN dt > 0 AND d/dt*3.6 > 150 THEN trip_idx END) AS fast_trips,
  sum(dt = 0) AS zero_hops,
  count(DISTINCT CASE WHEN dt = 0 THEN trip_idx END) AS zero_trips,
  sum(dt < 0) AS backward_hops
FROM h GROUP BY f;
```

It needs SQLite 3.35 or later for the maths functions, and takes a few minutes on the Madrid store.

**Q4:** the 671 example (F15):

```sql
SELECT sa.name, time(a.dep,'unixepoch'), sb.name, time(b.arr,'unixepoch')
FROM trips t JOIN routes r USING (route_idx)
JOIN stop_times a ON a.trip_idx = t.trip_idx
JOIN stop_times b ON b.trip_idx = t.trip_idx AND b.stop_seq = a.stop_seq + 1
JOIN stops sa ON sa.stop_idx = a.stop_idx JOIN stops sb ON sb.stop_idx = b.stop_idx
WHERE r.short_name = '671' AND sa.name LIKE '%ZOCO%' AND sb.name LIKE '%ESTAD%' LIMIT 1;
```

**Q5:** near-duplicate departures on one service day (F16): same route, stop, headsign and exact time, last stops excluded:

```sql
WITH active(service_idx) AS (
  SELECT c.service_idx FROM calendar c
  WHERE 20261217 BETWEEN c.start_date AND c.end_date AND (c.days & 8) != 0
    AND NOT EXISTS (SELECT 1 FROM calendar_dates x
                    WHERE x.service_idx = c.service_idx AND x.date = 20261217 AND x.exception_type = 2)
  UNION SELECT service_idx FROM calendar_dates WHERE date = 20261217 AND exception_type = 1),
dep AS (
  SELECT r.feed_id AS f, t.route_idx, st.stop_idx, coalesce(t.headsign, '') AS h, st.dep
  FROM trips t JOIN active USING (service_idx) JOIN routes r ON r.route_idx = t.route_idx
  JOIN stop_times st ON st.trip_idx = t.trip_idx
  WHERE st.stop_seq < t.last_seq AND r.feed_id IN ('crtm-interurbanos', 'crtm-urbanos'))
SELECT f, sum(n) AS departures, sum(n - 1) AS repeats
FROM (SELECT f, count(*) AS n FROM dep GROUP BY f, route_idx, stop_idx, h, dep) GROUP BY f;
-- crtm-interurbanos 625,440 / 35,931; crtm-urbanos 174,384 / 2,980 (store 40cb0df7fcd6)
```

Grouping by minute instead of exact second gives more repeats (49,676 interurban), because it also catches trips a few seconds apart.

### 13.4 Upstream file checks

- **Routes without trips (F10)** in CRTM M89: compare the route ids in `routes.txt` with the distinct route ids in `trips.txt`. Both files are small; only `stop_times.txt` is large.
- **Calendars (F12)** in M89 `calendar.txt`: select the line-563 service ids with Monday–Thursday flags set and read their end dates.
- **Metro item (F2):** `curl -s 'https://www.arcgis.com/sharing/rest/content/items/5c7f2951962540d69ffe8f640d94c246?f=json'`. A 403 body means it is still private.
- Every other public URL is listed in the research write-up (`evidence:sources/madrid-sources-audit.md`, "Sources"). The NAP pages can be read without logging in.

### 13.5 MCP checks

Run the server over stdio with the store above:

- **One region:** `TRANSIT_MCP_REGION=madrid TRANSIT_MCP_DATA_DIR="$SCRATCH/data"`.
- **Router mode, as in this audit:** PR #13 with `TRANSIT_MCP_REGIONS=catalonia,madrid`.

Then call the tools from any MCP client. The calls behind each finding:

| Finding | Call |
|---|---|
| F5 | `plan_journey {"from_stop_id":"est_90_21","to_stop_id":"est_90_58"}` |
| F7 | `stop_board {"stop_id":"REN_18000","language":"es"}` |
| F9 | `stop_board {"stop_id":"REN_12006"}` |
| F13 | `stop_board {"stop_id":"par_8_06296","window_minutes":240}` on a Monday–Thursday |
| F15 | `plan_journey {"from_stop_id":"REN_12006","to_stop_id":"REN_18000"}` |
| F16 | `stop_board {"stop_id":"par_8_15797"}` |
| F24 | `plan_journey {"from_stop_id":"REN_60200","to_stop_id":"REN_18101","date":"2026-12-18","time":"18:00"}` (only while that alert is active) |
| F25 | `resolve_stop {"query":"Soto del Real"}`, `{"query":"Collado Villalba"}`, `{"query":"Chamartn"}` |
| Fares | `fare_quote {"from_stop_id":"REN_18000","to_stop_id":"REN_70103"}` |

Live answers depend on the moment, and CRTM findings depend on the file version. Rerunning later may legitimately give different results. Record the date, time and store version with every result.
