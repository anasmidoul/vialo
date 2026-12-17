# Madrid coverage audit

- **Date:** Thursday 2026-12-17.
- **Question:** if we wanted to say with confidence that Vialo supports the entire Comunidad de Madrid, what exactly would still be missing?
- **Short answer:** a lot. Today Vialo is complete for **Cercanías only**. Every other network is timetable-only or partly missing:
  - **Metro de Madrid,** the main mode, has no timetable and is silently missing from journeys.
  - **CRTM's own bus files have holes:**
    - 19 interurban routes have no trips;
    - 28 interurban and 5 town lines have no Monday–Thursday service after 2026-12-10;
    - 5 town lines have no trips;
    - about 1,000 bus hops have times that cannot physically be driven.
  - **No fares anywhere.**
  - **No live data for any bus or light rail** outside EMT's alerts.

  Some of this Vialo can fix on its own. Most of it is blocked on publishers or on your decisions. Section 9 lists exactly what is missing.

## 0. Scope, method, evidence

- **What was audited:** PR #13 (`feat/multi-region`, head `0005dcc`, Madrid enabled on Preview only).
  - It was run locally in router mode (`TRANSIT_MCP_REGIONS=catalonia,madrid`) on Madrid store `40cb0df7fcd6`, built 2026-12-16 21:14 UTC.
  - Live feeds were on, with no credentials.
  - Production does not serve Madrid.
- **Three kinds of evidence:**
  1. **MCP calls:** 210 calls through the server on 2026-12-17, 08:59–09:15 Madrid time, covering all 10 tools. Each call's request, text and structured output is saved.
  2. **Sources:**
     - CRTM's ArcGIS items and feature services;
     - the Comunidad's CKAN, EMT's CKAN, the national access point (NAP, read without logging in) and the Mobility Database;
     - Renfe, EMT and EMTF feeds, fetched once each;
     - the official fares bulletin (BOCM 2025-12-31).
     All were checked 2026-12-17, 07:55–08:10 UTC.
  3. **Store and upstream file checks:** SQL against the Madrid store and against CRTM's own interurban files (M89, Last-Modified 2026-12-11). These were re-run by me after the two research passes, to confirm the most important numbers.
- **Evidence files:** they are kept **outside the repository**, at `~/Desktop/vialo-madrid-audit-evidence/`. They are not committed, because they contain real CRTM/EMT data, which must stay out of public paths.
  - `mcp-calls/NN-*.json`: every MCP call, request and response.
  - `mcp-calls/madrid-mcp-audit.md`: the testing write-up.
  - `mcp-calls/raw-m89/`: CRTM calendar, route and trip files used to confirm findings.
  - `sources/madrid-sources-audit.md`: the source research write-up, with every URL.
  - `sources/nap_*.html`: NAP detail pages as read.
  - `sources/bocm_precios.pdf`: the official 2026 price tables.
- **Evidence labels:**

  | Label | Meaning |
  |---|---|
  | **Verified** | Fetched, measured or called on 2026-12-17. |
  | **Observed** | From the press or a third-party source, not confirmed independently. |
  | **Not found** | Searched for and absent. |
  | **Unverified** | Plausible, but not checked. |

- **What was not done:** no accounts, logins, keys, terms acceptance or contact with any operator. No CRTM widgets API, no Metro app backend, no scraping. metromadrid.es blocked the automated reader, so nothing was read from it. No production, Vercel, DNS or Catalonia change. Nothing was merged.

Integration status uses the five classes you asked for:

| Class | Meaning |
|---|---|
| **Integrated** | Fully integrated and working through the MCP server. |
| **Partial** | Partially integrated: ingested but limited, or working with known defects. |
| **Available** | An official open source exists, but Vialo does not use it. |
| **None** | No official open data source was found. |
| **Blocked** | Requires credentials, permission, a licence decision or further investigation. |

## 1. Operator and network inventory

Every public transport network in the Comunidad, whether or not Vialo covers it. "In the CRTM system" means CRTM's integrated fares and planning apply.

| # | Network | Operator | Size (source) | In the CRTM system | Vialo today |
|---|---|---|---|---|---|
| 1 | **Cercanías Madrid** C1–C10 (C4a/b, C8a/b; C9 currently a replacement bus) | Renfe Viajeros | 38 routes in Renfe's file (2026-12-16) | Yes (Abono); Renfe sells its own singles | Live |
| 2 | **Metro de Madrid** L1–L12 + Ramal, incl. MetroSur/Norte/Este | Metro de Madrid S.A. | 293 station records (CRTM `M4_Estaciones`, edited 2026-12-16) | Yes | Stations only |
| 2b | **Metro line 9B** (Puerta de Arganda – Arganda) | TFM (concession, own fares) | part of L9 | Yes | Stations only |
| 3 | **ML1** Metro Ligero | Metros Ligeros de Madrid S.A. (observed) | 1 route | Yes | Timetable |
| 4 | **ML2, ML3** Metro Ligero Oeste | Metro Ligero Oeste S.A. | 2 routes | Yes | Timetable |
| 5 | **ML4 Tranvía de Parla** | Tranvía de Parla S.A. | 1 route (M10: 4 routes, 96 stops, 3,001 trips) | Yes | Timetable |
| 6 | **EMT Madrid** city buses (day, 32 night lines, 203 airport, zero-fare 001/002) | EMT (Ayuntamiento) | 238 routes, 4,943 stops (GTFS 2026-12-15) | Yes | Nominal timetable + live alerts |
| 7 | **CRTM interurban buses** (day + N) | about 26–27 private concessionaires (ALSA, Avanza, Arriva, Martín, Ruiz, Autoperiferia, Samar, AISA, Interbus…) | 354 routes; **335 with trips** (CRTM M89, verified) | Yes | Timetable, with gaps (§4) |
| 8 | **Municipal town buses** outside Madrid city | 6 urban concessions + EMTF + interurban concessionaires | **36 municipalities**; 33 have trips in CRTM's file (verified) | Yes | Timetable for 33 |
| 9 | **EMT Fuenlabrada** | EMT Fuenlabrada (municipal) | 8 routes, 173 stops (NAP 1628) | Yes | Off (licence) |
| 10 | **On-demand transport, Sierra Norte** | Mancomunidad Valle Norte del Lozoya (observed) | 42 municipalities | Comunidad-funded | None |
| 11 | **Weekend on-demand pilot,** lines 911/912 | CRTM concession (observed) | 2 lines | Yes | None |
| 12 | **Renfe Media Distancia / Regional / AVANT / AVE / AVLO** in the Comunidad | Renfe | national file: 671 routes | No (state) | Out of scope (national workstream) |
| 13 | **Ouigo, Iryo** | private | NAP 1515 (login); Iryo unofficial only | No | Out of scope (national) |
| 14 | **State long-distance coaches** from Madrid | ALSA, AISA… | NAP | No | Out of scope (national) |
| 15 | **Airport access** (Metro L8 + supplement, C1/C10, EMT 203/200/101/N27/N32, interurban 822/824/827/828) | mixed | — | Mixed fares | Partial: everything but Metro |
| 16 | **Teleférico de Madrid** | EMT | closed; reopening reported for about Q1 2027 (observed) | No (tourist) | None |
| 17 | **Tourist trains** (Tren de la Fresa…) | Renfe / Museo del Ferrocarril (observed) | seasonal | No | None |
| 18 | **Bike share:** BiciMAD, BicinRivas, bibo (Boadilla) | EMT, Rivas council, nextbike | GBFS live (verified) | Complementary | None |

No river transport, funicular or other rail system was found (not found in the CRTM and Comunidad catalogues).

Two corrections to the 2026-12-16 research report:
- ML1 is not run by Metro de Madrid.
- Town buses cover 36 municipalities, of which 33 have timetables (not "117 routes in 35 municipalities").

## 2. Coverage matrix with evidence

### 2.1 Summary: network × capability

"MCP" means the capability was tested through the server today.

| Network | Static timetable | Live departures | Delays / cancellations | Alerts | Vehicle positions | Stops / stations | Lines / trips | Fares |
|---|---|---|---|---|---|---|---|---|
| Cercanías | Integrated (MCP) | Integrated (MCP) | Integrated (MCP) | Integrated (MCP) | Integrated, used for platform hints only | Integrated (MCP) | Integrated | None open (singles); Available (Abono zones) |
| Metro de Madrid (+ TFM 9B) | **None** (expired 2026-05-27; item now private) | None | None | None | None | Partial (MCP: stations, entrances, static step-free) | Available (topology only) | Available (PDF) |
| ML1–ML3, Tranvía de Parla | Integrated (MCP) | None | None | None | None | Integrated | Integrated | Available (PDF) |
| EMT Madrid | Partial (MCP: nominal times, frequencies not modelled) | Blocked (credentials) | None open | **Integrated (MCP)** | Blocked (per arrival only) | Integrated (MCP) | Integrated | Available (PDF) |
| CRTM interurban | **Partial** (MCP: 19 routes with no trips; Mon–Thu lapse; impossible hops) | None | None | None | None | Integrated | Partial (operator per line: Blocked) | Available (PDF + zone ids) |
| Town buses, 33 municipalities | Partial (MCP: 5 town lines with a Mon–Thu lapse) | None | None | None | None | Integrated | Integrated | Available (PDF) |
| Town buses: Colmenar Viejo L1/L2, Algete I1, Tres Cantos L5, Valdemoro SE | **None** (routes published without trips) | None | None | None | None | Available (topology) | Available (topology) | Available (PDF) |
| EMT Fuenlabrada | Blocked (licence) | Blocked (licence) | Blocked | Blocked | Blocked | Available (CRTM topology) | Blocked | Available (PDF) |
| On-demand (Sierra Norte, 911/912) | None | None | None | None | None | None | None | None |
| Fares, all networks | — | — | — | — | — | — | — | **None machine-readable**; Available as PDF tables + `zone_id` |

### 2.2 Per network, with evidence

#### Cercanías Madrid (Renfe): the one complete network

| Capability | Status | Evidence |
|---|---|---|
| Timetable | Integrated | Renfe `fomento_transit.zip` (CC BY 4.0), `^10T`, 38 routes, valid 2026-12-16 → **2027-01-14**. The file is not republished daily (Last-Modified still 2026-12-16 03:09 UTC at 2026-12-17 07:26). |
| Live departures | Integrated | `gtfsrt.renfe.com/trip_updates.pb`: 143 Madrid trips, 143/143 trips and 152/152 stop ids joined to the timetable. MCP: `stop_board REN_18000` → `C5 → Móstoles-El Soto · 3 min (09:03) · EN TIEMPO REAL (3 min de retraso)`. The feed gives one stop update per trip, so most times are labelled "live estimate". |
| Cancellations | Integrated | MCP: `C4b → Parla · 09:25 · CANCELADO` at Nuevos Ministerios, Atocha and Chamartín; the planner skipped that train. |
| Alerts | Integrated | 4 Madrid alerts today: C7/C10 breakdown, Sol closed 18 Dec 17:00–20:30, C5 works 19–20 Dec, C9 suspended. Quoted by `stop_board`, `service_alerts` and `check_journey_disruptions`. **Not used by `plan_journey`** (§4.4). Renfe gives no cause/effect codes. |
| Vehicle positions | Integrated (internal) | 143 vehicles; used for platform hints, no position tool (MCP-first scope). |
| Stations, accessibility | Integrated | `wheelchair_boarding` as published. No open lift-status data (Adif: not found). |
| Snapshot gaps | Guarded (PR #29) | Renfe sometimes publishes snapshots with zero Madrid trips. PR #29 holds the last complete one for up to 180 s. |
| Fares | None open | Renfe single prices are not in the BOCM and have no open source. The Abono applies by CRTM zone. |

#### Metro de Madrid (incl. TFM 9B): the largest gap

| Capability | Status | Evidence |
|---|---|---|
| Timetable | **None** | CRTM's Metro GTFS expired 2026-05-27. **New today:** its ArcGIS item `5c7f2951962540d69ffe8f640d94c246` answers `403 GWM_0003` (verified twice by the research pass and again by me) and has left CRTM's public item list. Only 5 GTFS items remain public: M5, M6, M9, M10, M89. NAP 933 still describes the expired file. MobilityData issue #1776 is open. Reason unknown. |
| Stations, entrances, static step-free | Partial | ArcGIS `M4_Red` (293 stations, accesses, platforms). MCP: `SOL [est_90_58] — Metro de Madrid: no lines in the timetable (… 9 entrance(s), 1 listed as step-free …)`. Entrance hours and line order are not carried. |
| Live arrivals, incidents, lift status | **None open** | Shown only on Metro's website and app. A third-party repository reports that Metro's legal notice requires written permission (observed; metromadrid.es blocked the reader). The CRTM widgets service and Metro's app backend are excluded by rule. |
| Boards, nearby, alerts | Honest | MCP: `Metro de Madrid: no valid timetable and no open live data, so its departures cannot be listed`, with stops a short walk away suggested. Alerts are answered `unknown, not "no disruption"`. |
| **Journeys** | **Silently missing** | MCP: `plan_journey est_90_21 → est_90_58` (Plaza de Castilla → Sol, Metro L1 direct) → `174 → C4b, 1 transfer`. Arganda → Sol (L9) → 3 transfers by bus and train. Neither answer's text mentions Metro. The JSON lists Metro as `coverage: "scheduled-only"` (verified in `07-plan1.json`), although it has no timetable at all. |
| Fares | Available (PDF) | BOCM: zone A single €1.50–2.00 by station count (the counting rule was not found), 10 trips €7.30, airport supplement €3.00. TFM has its own fares. |

#### Metro Ligero ML1–ML3 and Tranvía de Parla

| Capability | Status | Evidence |
|---|---|---|
| Timetable | Integrated | CRTM M10 (= NAP 1226), valid 2026-12-10 → 2027-12-10. MCP: `ML4 → VENUS SUR · <1 min (09:01) · SEGÚN HORARIO`. |
| Live, alerts, positions | None | No open source (not found). MCP answers `unknown` for alerts. |
| Defects | Minor | The footer says "Metro" for Metro Ligero. 13 station records have no lines (documented; the board points to the platform). |
| Fares | Available (PDF) | ML1 = Metro zone A; MLO €2.00; Parla €1.30 / €5.10. |

#### EMT Madrid

| Capability | Status | Evidence |
|---|---|---|
| Timetable | Partial | `gtfs_emt.zip` (ODC-BY), valid to 2027-12-31. Times are nominal because EMT runs by frequency, and they are labelled so. MCP: `14 → Conde de Casal · <1 min · SEGÚN HORARIO … Approximate times`. |
| Alerts | **Integrated** | Open GTFS-RT `openapi.emtmadrid.es/v1/bus/servicealerts/proto` (ODbL), no key: 109 alerts today, all line-level. MCP: `Traslado de Parada: calle de la Oca … (líneas N16, N26)`. |
| Live arrivals | **Blocked (credentials)** | MobilityLabs needs a login. Vialo has an adapter that has never run against real responses and never labels times live. The terms allow commercial reuse. They are silent on a quota and on one personal key serving a public audience. |
| GTFS-RT trip updates | None open | EMT supplies Google (observed); nothing open. |
| Accessibility, zones | None | The GTFS has no `wheelchair_boarding` and no `zone_id`. |
| Fares | Available (PDF) | €1.50 single, €7.30 for 10 trips, €5.00 airport express 203. |

#### CRTM interurban buses: present, but CRTM's own data has holes

| Capability | Status | Evidence |
|---|---|---|
| Timetable | **Partial** | CRTM M89 (= NAP 1160), modified 2026-12-11. Four defects, all verified in CRTM's own file or the store, are described in §4: 19 routes without trips, the Mon–Thu lapse, impossible hop times, and near-duplicate trips. |
| Live, alerts | **None open** | The data exists: Google Maps since April 2026 and 555 stop panels since August 2026 (observed, CRTM press). Nothing is open: 0 real-time items among CRTM's 151 public ArcGIS items, 0 CKAN results for "tiempo real", and on the NAP only Renfe, EMT and EMTF have Madrid live feeds (verified). MCP: `Alerts could not be checked for crtm-interurbanos`. |
| Operator per line | Blocked | CRTM's GTFS names `CRTM` as the agency on every route. Operator files are on the NAP behind a login and cover about 78 of 354 routes. ArcGIS has 64 company codes but no table of names. |
| Fares | Available | BOCM: €3.00 single; 10 trips by zone pair €5.10–22.40. Every stop carries a `zone_id`, and the 8 zone polygons are on ArcGIS. |

#### Municipal town buses

| Capability | Status | Evidence |
|---|---|---|
| Timetable | Partial | CRTM M9: 117 routes, 33 municipalities with trips. Lines without trips: **Colmenar Viejo L1/L2, Algete I1, Tres Cantos 5, Valdemoro SE** (verified in the store). Colmenar Viejo has no town-bus timetable in any open source found. Pozuelo 1/2/3 and two lines of municipality 080 have the Mon–Thu lapse (§4.2). |
| Fuenlabrada | Blocked | Not in CRTM's GTFS. It is in CRTM's network topology (8 lines). See EMTF below. |
| Live, alerts | None open | As for interurban. |

#### EMT Fuenlabrada (EMTF)

| Capability | Status | Evidence |
|---|---|---|
| Timetable, trip updates, positions, alerts | **Blocked (licence)** | Optibus open endpoints work: 51 trip updates with 51/51 trips joined, 27 vehicles, 2 alerts (verified). Vialo has them configured but off. No licence is stated on the feeds. The NAP copy is under the NAP licence but needs a login. emtf.es timed out, so its legal pages were not read. |

#### On-demand services

None. No dataset was found on CKAN, the NAP, ArcGIS or the Mobility Database. The service facts come from the press only.

#### Fares (all networks)

| Item | Status | Evidence |
|---|---|---|
| 2026 price tables | Available, PDF only | BOCM 2025-12-31 (`sources/bocm_precios.pdf`). Abono 30 días A €32.70 … E2 €79.00; Joven €10; over-65s and under-15s free; singles and 10-trip tickets per operator. |
| Zones per stop | Available | CRTM GTFS `zone_id` (A, B1–B3, C1–C2, E1–E2, SZ). EMT stops have none, but all of Madrid city is zone A. |
| GTFS-Fares | None | CRTM's fare files are header-only; no other operator publishes any. |
| 2027 prices | **Not published** | No 2027 bulletin found yet. A new payment system is announced for 2027 (observed). |
| MCP today | Honest refusal | `fare_quote` / `recommend_fare_title` → `Region 'madrid' has no fare data: no price can be quoted or compared, and none is guessed.` |

## 3. Integration status per network (one line each)

| Network | Status | Riders get today |
|---|---|---|
| Cercanías | **Integrated** | Live departures, delays, cancellations, alerts, journeys. |
| Metro de Madrid | **None** (timetable), Partial (stations) | Station and entrance information; the board points to stops nearby. **No departures, no journey legs.** |
| Metro Ligero, Parla tram | **Partial** (timetable only) | Timetable departures and journeys. |
| EMT | **Partial** (nominal times + live alerts); arrivals **Blocked** | Approximate times, live alerts. |
| CRTM interurban | **Partial**, with data defects | Timetable departures and journeys; wrong or empty on some lines. |
| Town buses | **Partial** (33 of 36 municipalities) | Timetable; nothing for Colmenar Viejo, Algete I1, Tres Cantos 5, Valdemoro SE or Fuenlabrada. |
| EMT Fuenlabrada | **Blocked** (licence) | Nothing. |
| On-demand | **None** | Nothing. |
| Fares | **Available** (PDF) / **Blocked** (policy) | Honest refusal. |
| Teleférico, tourist trains | **None** | Nothing (closed or seasonal). |
| Bike share | **Available** (licence conflict for BiciMAD) | Nothing (out of MCP scope today). |
| National rail and coaches | Out of scope here | Cross-region journeys are refused with `several-regions`. |

## 4. Missing capabilities and their impact

Ranked by impact on riders. Each item has a reproduction that runs against PR #13 in router mode.

### 4.1 Metro is absent, and journeys don't say so

- **Impact:** the highest. Metro is the backbone of travel inside Madrid city, so most city journeys are wrong or roundabout.
- **Example:** Plaza de Castilla → Sol is planned as `174 → C4b`, and Arganda → Sol as a 3-transfer bus and train chain. The rider is never told that Metro was left out.
- **Repro:** `plan_journey {"from_stop_id":"est_90_21","to_stop_id":"est_90_58"}`.
- **What Vialo can fix:**
  - The journey text can say that Metro was excluded.
  - `realtimeOperators` can report Metro as having no timetable rather than `scheduled-only`.
- **What it cannot fix:** the timetable itself. It needs CRTM to republish (§6 B1). Synthesising trips from headways is ruled out (decision D6).

### 4.2 CRTM's bus files have holes that the server cannot see

All four are verified against CRTM's own file (M89, 2026-12-11) or the store.

1. **19 interurban routes are published without any trips.** CRTM's file has 354 routes, and only 335 have trips. The routes:
   - Madrid–Alcalá 223, 227 and 229;
   - Madrid–Torrejón 224, 224A and 226;
   - the whole **Colmenar Viejo / Sierra Norte family** 720–728 and N702;
   - 196 Madrid–La Acebeda, 819 Rascafría–Cotos and N908.

   The routes' own names show what this cuts off: Colmenar Viejo, Tres Cantos, Soto del Real, Manzanares el Real, Miraflores, Bustarviejo, Guadalix, San Agustín, La Acebeda and Rascafría. Some of these towns may still be reached by other lines; I did not check that per municipality.

   This is why `resolve_stop "Soto del Real"` finds nothing. 316 CRTM stops in the store have no route at all.
2. **Monday–Thursday service lapsed on 2026-12-10 for 28 interurban and 5 town lines,** while their Friday–Sunday calendars run to 2027/2028.
   - **Lines:** 560–567, 650A–659, 815, N901/N902/N906 and 414; town lines Pozuelo 1/2/3 and two lines of municipality 080.
   - **Example:** line 563's Wednesday–Thursday services are valid only 2026-12-09 → 2026-12-10.
   - **Repro:** `stop_board {"stop_id":"par_8_06296","window_minutes":240}` on a Thursday → `No departure in the next 240 min`.
   - The server checks expiry per feed, not per route, so it presents this as "no buses".
   - Whether the buses really don't run is unknown. It is very likely a gap in CRTM's file.
3. **Physically impossible times.** **1,025 hops over 3 km in 529 interurban trips imply more than 150 km/h.** A further **1,717 hops over 3 km in 393 trips take zero seconds.**
   - **Example:** the 671 is published Collado Villalba (Zoco) 06:28:05 → Ciudad Universitaria 06:32:38, about 33 km in 4.5 minutes, at every hour. These are published times, not interpolated.
   - The planner uses them. `plan_journey {"from_stop_id":"REN_12006","to_stop_id":"REN_18000"}` (Cercedilla → Atocha) recommends a chain through that hop. The same hop corrupts Navacerrada → Atocha and Collado Villalba → Atocha.
   - Town buses have 6 such hops; EMT, Metro Ligero and Renfe have none.
4. **Near-duplicate trips.** On 2026-12-17, 5.7% of interurban departures (35,931 of 633,479) and 1.7% of town-bus departures repeat another departure of the same line at the same time and stop. They differ by about a second.
   - **Repro:** `stop_board {"stop_id":"par_8_15797"}` lists `6 → REAL-EST.VILLALBA 09:19` twice.
   - `dropIdenticalTrips` catches only exact copies.

- **Impact:** riders on the Colmenar Viejo, Alcalá/Torrejón, Pozuelo/Majadahonda and A-6 corridors get empty boards, missing journeys or impossible journeys, presented with the same confidence as good data.
- **What Vialo can fix:**
  - detect routes without trips and per-route calendar lapses at ingest, and say so in answers and in `coverage_report`;
  - add a speed plausibility filter;
  - add near-duplicate removal.
- **What only CRTM can fix:** the data itself.

### 4.3 No fares

- **Impact:** high for the "which ticket should I buy" use case, which works in Catalonia. Nothing about the Abono, zones, 10-trip tickets or free passes.
- **The data:**
  - Prices exist only as a PDF.
  - Zones are machine-readable.
  - The 2027 prices are not out, and the payment system changes in 2027.
- **Vialo's rule** is that prices come from a feed (`docs/fares.md`), so this is a policy decision for you (§6 B7).

### 4.4 `plan_journey` ignores service alerts

- **Impact:** high on disruption days. The planner sent a rider through Sol during its announced closure, and through the Villaverde Alto–Atocha works.
- **Repros:**
  - `plan_journey {"from_stop_id":"REN_60200","to_stop_id":"REN_18101","date":"2026-12-18","time":"18:00"}`;
  - Móstoles → Atocha on 2026-12-19.
- **Where the alerts do appear:** only `check_journey_disruptions` shows them, as "unclassified effect". Renfe publishes no effect codes.
- **Scope:** this behaviour is shared with Catalonia, so a fix is shared code.

### 4.5 No live bus or light-rail data

- **What exists:**
  - EMT live arrivals need credentials.
  - CRTM interurban buses, town buses, Metro Ligero and the Parla tram have no open live source at all.
- **Impact:** in Madrid only Cercanías times are live. Every bus answer is a timetable time, and for EMT a nominal one.

### 4.6 Name resolution

- **Failures:**
  - Town names are not places: "Soto del Real" is not found.
  - `Collado Villalba` silently resolves to the bus station, so journeys never consider the C8/C10 trains at Villalba de Guadarrama.
  - `Puerta del Sol` finds only two Móstoles bus stops.
  - There is no fuzzy matching: `Chamartn` and `Atocha Renfe` find nothing.
  - CRTM stop names carry no town, so riders cannot tell candidates apart.
- **What could fix it:** ArcGIS `M8_Red` has a municipality code per stop, which could supply the town (available, not integrated).
- **Impact:** wrong origins and agents asking riders to rephrase.

### 4.7 Smaller defects (Madrid-visible; several shared with Catalonia)

| Defect | Repro | Shared with Catalonia |
|---|---|---|
| C9 replacement bus shown as a train and called "live-verified"; the row omits the seat reservation | `stop_board {"stop_id":"REN_12006"}` | No |
| `line: "C4"` excludes C4a/C4b | `stop_board {"stop_id":"REN_18000","line":"C4"}` | Yes (exact filter) |
| "late at an earlier stop" at a train's first stop (`src/stops/board.ts:585`) | `stop_board {"stop_id":"REN_17000"}` | Yes |
| Cancelled row has `dataStatus: "EN TIEMPO REAL"` in JSON | `14-cancel.json` | Probably (shared code) |
| `lines_at_stop` repeats a line once per route variant | `lines_at_stop {"stop_id":"REN_18000"}` → 26 entries | Yes |
| Metro Ligero footer says "Metro"; circular lines show their own stop as destination; `nearby` is English-only; `stop_board` takes no future time | §2.2 | Partly |

### 4.8 Operational dependencies

- **Cercanías timetable horizon:**
  - The current Renfe file ends **2027-01-14**, and Renfe does not republish daily.
  - The Preview needs a rebuild by 2027-01-07 (`docs/madrid.md`, PR #13).
  - The production refresh cron ran late on 2026-12-16, at 14:16 UTC instead of 03:17.
- **Metro republication recipe:** the recipe in `docs/madrid.md` points at the CRTM item that is now private. When CRTM republishes, the recipe needs the new address.

## 5. Exact remaining tasks

Grouped by who can act. "Shared" means the change touches code that Catalonia also uses. It must keep Catalonia's answers identical, checked with the golden suite.

### 5.1 Vialo can do now: no new data, no credentials

Correctness and honesty come first.

| # | Task | Where | Size | Done when |
|---|---|---|---|---|
| T1 | Journeys say when an operator with no timetable was excluded ("Metro de Madrid is not included: no valid timetable"), and `realtimeOperators` reports such an operator as having no timetable, not `scheduled-only`. | `src/journey` (shared mechanism, keyed on "operator has no trips") | S | The Plaza de Castilla → Sol answer names the Metro exclusion; Catalonia's goldens are unchanged. |
| T2 | Detect routes published without trips at ingest. Record them in the store. Report them in `coverage_report` and in `resolve_stop` / `lines_at_stop` ("CRTM publishes no timetable for line 728"). | `src/store` ingest + `src/stops` | M | The 19 interurban and 5 town routes are listed, and `coverage_report` names them. |
| T3 | Detect per-route calendar lapses: a route with service on some weekdays but none on others over the next 14 days, while the feed is still valid. Boards and journeys say "line 563's published timetable has no Monday–Thursday service after 10 Dec (gap in CRTM data, not confirmed absence of buses)". | `src/store` ingest + board/journey notes | M | The Pozuelo board on a Thursday explains the gap instead of saying "no departure". |
| T4 | Speed plausibility filter: exclude hops that imply more than 150 km/h, or that take zero seconds over 3 km, from routing. Flag those trips in boards ("published times look wrong between X and Y"). | `src/store` ingest (flag) + planner | M | Cercedilla → Atocha no longer uses the 671 hop; 1,025 + 1,717 hops are flagged; the threshold is documented. **Your decision:** drop the hop, or drop the whole trip from routing. |
| T5 | Remove near-duplicate trips: same route, headsign and stop sequence, every time within 2 s. Keep one. | `src/store` ingest | S | `par_8_15797` lists line 6 at 09:19 once; the count of removed trips is logged. |
| T6 | Name resolution: add the town from ArcGIS `M8_Red` / `M9_Red` (`CODIGOMUNICIPIO`), and let a town name find that town's stops. When a name matches both a bus station and a Cercanías station, offer both instead of picking one silently. | `src/store` (Madrid source) + `src/stops/resolve` (shared) | M | "Soto del Real" and "Collado Villalba" return candidates with towns. |
| T7 | Mark Renfe's C9 replacement bus as a bus that needs a reservation, using the published `route_type 3` and the alert. Never call it "live-verified". | `src/stops/board.ts`, disruption check | S | The Cercedilla board row reads as a bus. |
| T8 | Line families: let `line: "C4"` match C4a/C4b, and say so ("C4 includes C4a and C4b"). | `src/stops` (shared; would also apply to Rodalies R2N/R2S) | S | "Next C4" at Atocha gives the 6-minute train. |
| T9 | `plan_journey` reads active alerts that match its legs. It at least warns ("Renfe announces Sol closed 17:00–20:30 on this date"), and drops legs only when the alert's selector and time window are exact. | `src/journey` (shared) | M | The Aranjuez → Sol 18:00 plan warns about Sol. |
| T10 | Small fixes: the cancelled row's `dataStatus`, "at an earlier stop" at the first stop, the Metro Ligero footer wording, `nearby` language, `lines_at_stop` variants. | shared | S each | Each has a test. |
| T11 | Update the Metro republication recipe in `docs/madrid.md` to watch for a new item: owner search `ConsorcioRegional`, NAP 933, MobilityData #1776. | docs (PR #13) | XS | — |

T1–T5 and T7 are Madrid-driven, but most of the code is shared. Catalonia's ATM file has the same timetable defects as CRTM's (1,695 implausible and 456 zero-time hops, 28 routes without trips), so T2, T4 and T5 would change Catalonia's answers if applied everywhere. They should be switched on per region (Madrid only). Applying them to Catalonia is a separate decision for you. Each change goes in its own PR, kept separate from PR #13 and PR #29, and must show Catalonia's goldens unchanged.

### 5.2 Needs your decision (no publisher involvement)

| # | Task | Decision needed | Then |
|---|---|---|---|
| D1 | **EMT live arrivals** | Register a MobilityLabs key yourself (I must not). Accept that the terms are silent on quota and on public serving. | Store it as a Preview env var, run `npm run verify:emt` against real responses, fix the adapter, then label arrivals live. |
| D2 | **EMT Fuenlabrada** | (a) Ask EMTF (emtf@emtf.es) for a written licence; or (b) log in to the NAP and use its copy under the NAP licence ("Powered by MITRAMS"). Neither was done. | Enable the existing EMTF config: timetable + trip updates + alerts. Fuenlabrada becomes the second live bus network. |
| D3 | **Fares** | Encode the BOCM tables by hand as a dated, versioned table (an exception to "prices come from a feed"), or wait for CRTM GTFS-Fares, which has no announced date. If encoding: wait for the 2027 bulletin (due around year end) and the 2027 payment-system details. | Zone-based Abono 30 días and 10-trip tickets from `zone_id` (EMT = zone A), singles per operator. Metro's station-count ladder needs its rule, which was not found. Renfe singles stay unknown. |
| D4 | **Operator per interurban line** | NAP login (covers about 78 of 354 routes), or wait for a code→company table from CRTM. | Name the concessionaire in answers. Low rider impact. |
| D5 | **Bike share** | Is it in scope at all? (MCP-first scope suggests not.) BiciMAD's licence conflicts: non-commercial on EMT's portal, CC BY 4.0 in the Mobility Database. | — |

### 5.3 Blocked on publishers (monitor only)

| # | Missing | Who | Watch |
|---|---|---|---|
| P1 | Metro timetable | CRTM | ArcGIS owner search, NAP 933 dates, MobilityData #1776. Recheck weekly. |
| P2 | Metro live arrivals, incidents, lift status | Metro de Madrid / CRTM | An open API, or written permission (your call to ask; nothing was sent). |
| P3 | Live data and alerts for interurban buses, town buses, Metro Ligero and the Parla tram | CRTM | NAP Madrid GTFS-RT list. EU Delegated Regulation 2017/1926 (as amended by 2024/490) phases in dynamic data, as reported in the earlier research. |
| P4 | Trips for the 19 interurban + 5 town routes; Mon–Thu calendars for 33 lines | CRTM | Each new M89/M9 version; T2/T3 would surface a fix automatically. |
| P5 | On-demand services (Sierra Norte, 911/912) | CRTM / Mancomunidad | GTFS-Flex or any dataset. |
| P6 | Renfe Cercanías single fares | Renfe | None expected. |

## 6. Dependencies, credentials, licences, blockers

| # | Blocker | Kind | Unblocks | Who |
|---|---|---|---|---|
| B1 | Metro timetable expired 2026-05-27; its ArcGIS item has been private since 2026-12-17 | Publisher | CRTM republishes | CRTM |
| B2 | Metro live data, incidents, lifts: web and app only; the legal notice reportedly needs written permission | Permission | Open feed or written permission | Metro / you |
| B3 | CRTM live data and alerts exist (Google Maps, stop panels), but are not open; the CRTM licence covers static data only; the widgets service is excluded by rule | Publisher / permission | GTFS-RT or SIRI on the NAP, or a data agreement | CRTM / you |
| B4 | EMT arrivals need MobilityLabs credentials; quota and public-serving terms unknown | Credentials | You register; `verify:emt` | You |
| B5 | EMTF: no licence on its feeds | Licence | Written licence, or the NAP copy (login) | You / EMTF |
| B6 | Operator per interurban line is not in CRTM's GTFS | Credentials / data | NAP login, or a CRTM table | You / CRTM |
| B7 | Fares are PDF-only, and Vialo's rule says feed-only; 2027 prices not out; payment change in 2027 | Policy + data | Your decision (D3) | You |
| B8 | CRTM routes without trips and lapsed calendars | Publisher data | CRTM fixes the files | CRTM |
| B9 | BiciMAD licence conflict | Licence | EMT clarifies | EMT / you |
| B10 | On-demand services have no data | Publisher | Any dataset | CRTM |
| B11 | Renfe's timetable horizon is about 4 weeks (ends 2027-01-14) and the refresh cron runs late | Operations | A reliable daily rebuild; the Preview rebuilt by 2027-01-07 | You |

Licences of the sources already in use:
- Renfe: CC BY 4.0.
- CRTM: CRTM licence, attribution "Powered by CRTM".
- EMT GTFS: ODC-BY plus the MobilityLabs terms.
- EMT alerts: ODbL.

All of these are already credited in answers (`attribution` in every Madrid response).

## 7. Prioritised roadmap

The ordering rule: **first stop saying wrong things, then add what is open, then what needs your decisions, then what needs publishers.**

| Phase | Contents | Depends on | Outcome |
|---|---|---|---|
| **0. Already in flight** | PR #29 (Renfe snapshot guard). PR #13 docs (Preview rebuild by 2027-01-07, Metro recipe T11). | your review | Madrid on Preview stays correct through the Cercanías horizon. |
| **1. Honest Madrid** (Vialo only) | T1 Metro exclusion stated in journeys; T2 routes without trips; T3 per-route lapses; T4 speed filter; T5 near-duplicates; T7 C9 bus. | nothing external | Every answer is right or says why it can't be. This is the bar for showing Madrid to anyone. |
| **2. Usable Madrid** (Vialo only) | T6 names with towns; T8 line families; T9 alerts in journeys (shared, Catalonia benefits); T10 small fixes. | nothing external; shared-code review | Agents find the right stop and avoid announced closures. |
| **3. Decisions** | D1 EMT key → live EMT arrivals. D2 EMTF licence → Fuenlabrada live. D3 fares from the BOCM, after the 2027 bulletin. | you; EMT/EMTF terms; 2027 BOCM | Live data for the biggest bus network; fares at parity with Catalonia in kind. |
| **4. Publisher-dependent** | P1 Metro timetable as soon as it reappears (ingest already supports it: decision D6, pick-up recipe). P3 CRTM live data when published. P4 CRTM fixes, which T2/T3 would surface. | CRTM, Metro | Metro in journeys; live interurban buses. |
| **5. Out of scope unless you decide otherwise** | On-demand (static description only), Teleférico, tourist trains, bike share, national rail and coaches (national workstream). | — | — |

Production: Madrid stays off in Production until you decide, and none of the phases above needs a Production change.

## 8. Madrid vs Catalonia (the reference)

Catalonia was observed through the same server, at the same minute, and checked against its config. It is the reference because it is in production.

| Capability | Catalonia | Madrid | Can Madrid get it? |
|---|---|---|---|
| Suburban rail live (TU, alerts, cancellations) | Rodalies: live | Cercanías: live, equivalent | Done |
| Second rail operator live | FGC feed configured (off by default on Vercel) | None (Metro Ligero has no feed) | No open source |
| Metro timetable + legs in journeys | **Yes** (TMB metro in ATM's integrated GTFS) | **No** | Only when CRTM republishes (B1) |
| Metro live | TMB with a key (key not on Vercel) | None open | Only with permission (B2) |
| Live bus arrivals | AMB live (open); TMB with a key | EMT with a key (B4); EMTF blocked (B5); CRTM none (B3) | Partly (EMT, EMTF) |
| Bus alerts | AMB (open), TMB with a key | **EMT live (open):** Madrid is ahead here | — |
| Fares | GTFS-Fares v2 (`€3.47 (T-Casual)`, zones, passes) | None | Only by hand-encoding (D3) |
| Transfers | Operator-published transfer times | Straight-line walking estimates (CRTM publishes none) | No open source |
| Timetable quality | ATM's file has the same kind of defects: 1,695 hops over 3 km above 150 km/h, 456 zero-time hops over 3 km, 28 of 2,436 routes without trips (store `7ec1feb737c0`, same queries). Calendar lapses not checked. | CRTM defects (§4.2) | Vialo can detect and contain them (T2–T5); doing it in Catalonia too would change Catalonia answers |
| Shared behaviour | Ignores alerts in journeys; exact line filter; no future time on boards | Same | Shared fixes (T8–T10) |

**Where parity is not possible from open data:**
- **Metro live and Metro alerts:** nothing open exists.
- **CRTM live:** the data exists but is not published openly.
- **Operator transfer times:** none are published.
- **Fares as a feed:** none is published.

These belong in "Madrid complete" only as stated limits, not as work items Vialo can finish.

## 9. Definition of "Madrid complete", and what is missing today

Three levels; Vialo should only claim the level it meets.

**Level 1: "Madrid supported".** Every network in the CRTM system is either served from official open data or named in every answer as not covered, with the reason. Every answer is right or says why it cannot be. Concretely:

- [ ] Every timetable that CRTM, Renfe and EMT publish openly is ingested. *Met today: Renfe, EMT, M89, M9, M10.*
- [ ] Routes published without trips are detected and named. *Missing: T2.*
- [ ] Per-route calendar lapses are detected and stated. *Missing: T3.*
- [ ] Physically impossible times are kept out of journeys. *Missing: T4.*
- [ ] Near-duplicate departures are removed. *Missing: T5.*
- [ ] Every tool states missing operators, including journeys. *Missing: T1. Boards, nearby and alerts already do this.*
- [ ] Replacement services are shown as what they are. *Missing: T7.*
- [ ] Live data only where it is verified, with its age shown. *Met: Renfe, EMT alerts; PR #29 guards the Renfe gaps.*
- [ ] The timetable horizon is kept ahead of expiry by a reliable rebuild. *Partly: the cron runs late; the Preview needs a manual rebuild by 2027-01-07.*

**Level 2: "Madrid complete (open data)".** Everything officially open, or obtainable with your decisions, is integrated:

- [ ] Level 1.
- [ ] EMT live arrivals (D1).
- [ ] EMT Fuenlabrada (D2).
- [ ] Fares from the official tables (D3).
- [ ] Town names and fuzzy stop search (T6).
- [ ] Alerts used in journeys (T9).
- [ ] Line families (T8).
- [ ] The Metro timetable, **if and when CRTM republishes it** (P1).

**Level 3: "Madrid at parity with official apps".** Live Metro, live CRTM buses and light rail, Metro incidents and lift status, on-demand services. This depends entirely on publishers or permissions (B1–B3, B10) and cannot be planned as Vialo work.

**What is missing today, to say "Vialo supports the entire Comunidad de Madrid" with confidence:**

1. **Metro de Madrid:** no timetable, so no departures and no journey legs, and journeys don't say Metro was excluded. The timetable is blocked on CRTM; the honesty fix (T1) is ours.
2. **Correct bus data for the whole region:**
   - 19 interurban routes without trips: Colmenar Viejo / Sierra Norte, Madrid–Alcalá, Madrid–Torrejón and others.
   - 33 lines with no Monday–Thursday service.
   - About 2,700 impossible hop times.
   - 5.7% near-duplicate departures.

   The data is CRTM's; detecting and containing it (T2–T5) is ours.
3. **Five town networks:** Colmenar Viejo, Algete I1, Tres Cantos 5 and Valdemoro SE have no trips in CRTM's file (CRTM), and Fuenlabrada is blocked on its licence (your decision).
4. **Fares:** none. A policy decision plus the 2027 bulletin.
5. **Live data beyond Cercanías:** EMT needs your key; Fuenlabrada needs a licence; CRTM, Metro Ligero, the Parla tram and Metro have no open source.
6. **Journeys that respect announced closures** (T9, shared).
7. **Stop search by town,** and no silent wrong picks (T6).
8. **On-demand services:** no data exists.
9. **A reliable timetable refresh** before 2027-01-14.

**Honest status today:**
- Vialo supports **Cercanías Madrid** fully.
- It supports **EMT, Metro Ligero and most CRTM buses** as timetable-only, with the defects above.
- It **does not support Metro de Madrid,** the region's main mode, or fares.

That is not "the entire Comunidad", and it should not be described as such until at least Level 1 is met and the Metro gap is either closed or stated in every answer.

## 10. Not verified

1. **Why CRTM's Metro item became private.** It was checked only on 2026-12-17.
2. **Whether the buses behind the CRTM data holes really run.** I could not check whether the lines with no Mon–Thu service, or with no trips, actually run. No timetable PDFs or operator pages were consulted.
3. **Per-municipality coverage.** Whether any of the 179 municipalities is left with no timetabled stop after the 19 routes without trips was not computed. It needs municipality codes from ArcGIS (part of T6).
4. **metromadrid.es** (legal notice, lift status): blocked by a WAF. The permission requirement is a third-party report.
5. **EMT MobilityLabs quota and public-use policy:** visible only after registration.
6. **EMTF's legal pages:** its site timed out.
7. **2027 fares and the payment change:** press only.
8. **CRTM's 2024 annual report figures** (36 municipalities: 6 + 1 + 29): from a press summary. The union of CRTM's GTFS and topology gives the same 36 (verified).
9. **Street walking times:** the server uses straight-line estimates. Not checked against streets.
10. **EMT live arrivals:** never seen (no credentials).
