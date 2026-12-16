# One Vialo for Spain

Vialo is becoming one national transport platform. It runs as **one region, `spain`**, in one process with one store,
behind one MCP endpoint (`mcp.vialoo.es`). Catalonia, Madrid and national Renfe are modules of that region, not
separate products. This document is the design and the migration record. What each operator offers, timetable vs
real-time: [coverage-matrix.md](coverage-matrix.md). Each stage lands as its own PR into the
integration branch `feat/spain`; only the final PR goes to `main`.

## Decisions (2026-12-16)

| | Decision |
|---|---|
| D1 | Renfe data uses Catalonia's existing Rodalies ids (`ROD_<station code>`) as the canonical ids. ATM fare zones and every Catalan answer stay as they are. |
| D2 | One physical train is one train: deduplicated across Renfe's long-distance and Cercanías files (and ATM's copies), on boards, in `train_status` and in the planner. The Cercanías copy is preferred for local services; live data from both sources is kept. |
| D3 | Madrid's shared implementation is merged (PR #12); its separate-deployment wiring (phase 10) is not used. There is no separate Madrid deployment. |
| D4 | Superseded by the MCP-first scope (2026-12-16): no map and no public train JSON. Live data stays cached per feed TTL and shared by every tool call; billed CPU per tool is measured. |
| D5 | The national store is built reproducibly from official feeds and versioned configuration, never from a local machine. Where it is built (Vercel build or a scheduled job) is decided from measured limits. |
| D6 | Catalonia gains national rail (e.g. AVE at Sants). Its regional services, fares, ids and languages are preserved. Intentional coverage changes are listed explicitly and kept apart from regressions. |
| D7 | Hobby during development and Preview. Production activation waits for measured CPU, memory, bundle size, build time and refresh cost, with an honest plan recommendation. |

Vialo is an MCP server for AI agents: no train-tracking website, map or dashboard is part of this work.

Production is not switched to `spain`, its environment is not changed and the unified system is not deployed
without the owner's explicit approval.

## The overlap this removes

- **Renfe Cercanías** was loaded under three prefixes: `ROD_` (Catalonia, núcleo 51T), `REN_` (Madrid, 10T) and
  `CER_` (spain-rail, every núcleo). Its live feeds were fetched once per operator that read them.
- **The same train in several files.** On 2026-12-16, 194 train numbers were the same physical train in both Renfe
  files (same number, same time at a shared station), mostly Catalan regionals; 13 were live in both feeds at once.
  Matching on shared stop events instead of numbers finds more (stage 4): about 450 pairs a day, some under two
  numbers, and 17 trains live in both feeds in the recorded snapshot.
- **ATM's copies of Renfe trains.** ATM's GTFS (in Catalonia today) carries Renfe regionals (`REG_`, R11–R17 and RL4:
  604 trips) and AVE (`AVE_`, 405 trips) besides the Rodalies copy that Catalonia already excludes. Nearly every
  `REG_` trip has a Rodalies twin (same first station and minute: R11 382/382, R15 99/99); departure boards already
  merge such twins, the planner does not.
- **Stations**: Renfe uses one station code in all its files, and ATM's `REG_`/`AVE_`/`ROD_` stops use the same codes.

## Stages and gates

| Stage | PR into `feat/spain` | Gate |
|---|---|---|
| 1 | Madrid (PR #12) on `main` | merged by the owner; production healthy |
| 2 | National rail (`spain-rail`) on top of Madrid, schema `ws-a.7` | golden answers identical for Catalonia and Madrid; all tests; maintainer suite |
| 3 | Network modules and `composeRegion` (behaviour-preserving) | golden answers identical |
| 4 | Shared national Renfe layer: one namespace, train identity and dedupe, one fetch per feed URL, schema `ws-a.9` | golden answers identical for Catalonia and Madrid (their configs do not change until stage 6); dedupe tests on recorded feeds |
| 5 | Planning areas: per-service departure spans, area layers, layered long-distance search, schema `ws-a.10` | planner CPU per local query within +10 % of today; Barcelona–Madrid found |
| 6 | The `spain` region: merged vocabulary, per-operator fares and languages, coverage by network | golden diff: only listed intentional changes |
| 7 | MCP performance: CPU per tool, caching, ingestion | CPU per tool measured on a Preview; no tool slower than today in Catalonia |
| 8 | Reproducible store build, Preview on the existing project, production plan | measurements; owner approval before any production change |

### The golden-answer gate

`scripts/golden-answers.ts` calls every tool on a fixed question set (`test/golden/<region>.json`) at a fixed clock,
offline and with recorded Renfe live snapshots (`test/fixtures/spain-rail/rt`), and compares two runs. Both stores
must be built from the **same feed files**:

```sh
# reference tree (e.g. a worktree of main) and candidate tree, same downloads
node dist/src/ingest.js --region catalonia --data-dir /tmp/g/base                 # downloads the feeds
node dist/src/ingest.js --region catalonia --data-dir /tmp/g/cand --offline \
  --feed atm=/tmp/g/base/downloads/atm/<stamp>/feed.zip \
  --feed renfe-cercanias=/tmp/g/base/downloads/renfe-cercanias/<stamp>/feed.zip
npx tsx scripts/golden-answers.ts --region catalonia --data-dir /tmp/g/base --queries test/golden/catalonia.json \
  --now 2026-12-16T17:45:00Z --rt-dir test/fixtures/spain-rail/rt --out base.json   # run in each tree
npx tsx scripts/golden-answers.ts --compare base.json cand.json [--expected <id → reason>.json]
```

A difference passes only when the expectations file names that answer with the reason (an intentional coverage
change). Madrid needs its Metro stations generated first (`scripts/vercel-build.sh` shows how).

## Stage results

### Stage 2 (2026-12-16)

- Rebased the national-rail work onto `main` with Madrid; schema `ws-a.7` (Madrid's `wheelchair_boarding` plus trip
  numbers and the station register).
- Catalonia: 120 answers identical, offline and with live Renfe data. Madrid: 67 identical, both modes.
  All tests (778) and the maintainer suite (347) pass, as on `main`.
- Regressions the gate caught and fixed before the PR: spelling hints guessed between equally close words
  ("Gerona" → "garona", "plaza cataluña" → "placa catalana"), the station-register lookup ran in regions without a
  register, and feeds that use `trip_short_name` for destinations had it shown as a train number.

### Stage 3 (2026-12-16)

- `composeRegion` (`src/regions/compose.ts`) and network modules (`src/regions/networks/`): `catalonia`
  (ATM, FGC, AMB, TMB, TRAM, Sagalés, fares, Catalan vocabulary), `rodalies`, `madrid` (CRTM, EMT, Metro
  Ligero, Metro stations, Spanish vocabulary), `cercanias-madrid` and `renfe` (national Renfe).
- The three regions are now compositions; each composed config is deep-equal to the hand-written one it
  replaces (checked field by field, list order included). Golden answers identical for Catalonia and
  Madrid in both modes; tests (784) and the maintainer suite (347) pass.

### Stage 4 (2026-12-16)

- National Renfe module: both Renfe files share the `ROD_` station namespace (`StaticFeedConfig.stopIdPrefix`), and the
  Cercanías file is read by three núcleo operators with their own live-data scope. `RealtimeService` fetches each
  live URL once per TTL however many operators read it.
- Train identity (D2): `StaticFeedConfig.trainIdentity` and the `trip_twins` table (schema `ws-a.9`); boards, the
  planner, the live overlay and `train_status` show each physical train once (details in
  [spain-rail.md](spain-rail.md#one-station-one-train)). Catalonia's ATM `REG_`/`AVE_` copies join the same group in
  stage 6, where their golden differences are listed.
- Gates: golden answers identical for Catalonia (120) and Madrid (67), offline and with live Renfe data; tests (817)
  and the maintainer suite (347) pass. Twin lookups run only in regions that declare `trainIdentity`, so other
  regions make no new store calls.
- Measured on the national Renfe store (2026-12-16 files): ingest 20 s, 333 MB RSS, 158 MB store (pairing: about
  1 s, 10,693 pairs once false matches are filtered out); planner CPU +3 % with twins (median of 10 interleaved
  runs of 4 plans, measured before the filter, which only removes pairs).

### Stage 5 (2026-12-16)

- **Departure spans.** Ingest stores each service's first and last connection departure (`service_spans`). A window
  fetch skips services that cannot reach the window. Each per-service query costs about 15 µs even when it returns
  nothing, and Catalonia ran 14,304 of them per window. Planner CPU, same itineraries in every query (median of 9
  interleaved runs on this Mac):

  | Store | Before | After |
  |---|---|---|
  | Catalonia (4 queries) | 257–309 ms | 113–161 ms |
  | Madrid (3 queries) | 165–195 ms | 117–143 ms |
  | National Renfe (3 queries) | 87–101 ms | 46–56 ms |

- **Planning areas** (`PlannerConfig.areas`). Ingest tags each service with the areas its stops fall in, or
  "elsewhere", and marks national-layer feeds (`StaticFeedConfig.nationalLayer`).
  - A **local** search (both ends in one area, within `localMaxKm`) reads only that area's services over the
    departure window. A train that calls in the area is part of it.
  - Any other search reads three layers: the origin area until 2 h after the departure window, the national layer,
    and the destination area over the arrival horizon.
  - A region without areas reads every service, as before. Catalonia and Madrid declare none until stage 6.
- **Measured on the national Renfe store** (`spain-rail` declares Catalonia and Madrid; every Renfe feed is in the
  national layer). Local searches fetch about 4,200–4,700 connections instead of 42,000–64,000, and take 4–12 ms
  instead of 39–63 ms. Long searches (Sants→Atocha, Mataró→Getafe, Mataró→Málaga, Girona→Tarragona, which is long
  by distance) are unchanged. All 10 queries return identical itineraries with and without areas. Tagging adds
  about 1 s to the ingest.
- **Gates:** golden answers identical for Catalonia (120) and Madrid (67), offline and live; tests and the
  maintainer suite (347) pass; synthetic tests cover tagging, layered fetches and the local/long choice. The
  window memo used by disruption checks now passes layered and next-day fetches through instead of slicing a
  held window, which had dropped `nextServiceDay`.
- **Left for stage 6**, where the unified store exists to measure on:
  - a tighter destination window (from the earliest arrival in the destination area, bounded by a national-only
    first pass). Measured on a synthetic unified store, it halves long-search CPU with the same best itinerary;
  - generating footpaths on the union of feeds at shared stations;
  - listing the French coaches in ATM's feed, which local Barcelona searches stop reading, as an intentional change.


### Stage 6 (2026-12-17)

**The `spain` region** (`src/regions/spain.ts`) is `composeRegion` over `renfeNetwork`, `cataloniaNetwork` and
`madridNetwork`. The `catalonia`, `madrid` and `spain-rail` regions are unchanged.

- **Renfe once.** Cercanías (every núcleo) and AV/LD/MD come from Renfe's national files, under the `ROD_`
  station namespace (D1). Catalonia's and Madrid's own Cercanías slices (`rodalies`, `cercanias-madrid`) are not
  part of the region, so Madrid's `REN_` stations are `ROD_` ones. Train identity (stage 4) shows each train once on
  boards, in the planner and in `train_status` (D2).
- **ATM's copies of Renfe trains** (measured with ATM's and Renfe's 2026-12-16 files):
  - `AVE_` (agency `AVE_1071`, route `LAV`) is **filtered**. On the 2026-12-17 service day, 115 of its 116 trips
    have a twin in Renfe's AV/LD/MD file (88 of 89 on 2026-12-19). The remaining one is the same train number on the
    previous timetable, 1 min earlier: 03102 on the 17th, 03192 in the golden query of the 16th. `LAV` is in no
    ATM fare network, and Renfe's copy joins Renfe live data. The `AVE_` stops and their fare areas stay.
  - `REG_` (R11–R17, RL4) is **kept**. Every trip has a Renfe twin. But `REG_` stops carry ATM fare zones and
    municipality areas that the `ROD_` station lacks or has differently, at 34 stations (785xx zones 57/58; 654xx
    only TJOVE), and `route_networks` puts `REG_R11`–`R17` in `STI_Barcelona`. Dropping them would change
    Catalonia's fares. Boards already list them once, and `train_status` does not list them.
  - Effect: every `fare_quote` and `recommend_fare_title` answer is identical to Catalonia's, and journey fares
    differ only where an `AVE_` leg became Renfe's own train.
- **Madrid without phase 10 (D3)**, and each network keeps its services, ids, fares and languages (D6):
  - fares are ATM's (`fares.feedId: atm`);
  - Madrid's operators answer "No fare data for Madrid's networks …" (`fareUnavailableByOperator`), in plans,
    comparisons and `fare_quote`, instead of ATM's "no fare area for this stop". Renfe's networks keep their "no
    official open price data";
  - alert languages per operator (`operatorLanguages`): Catalan operators `ca, es, en`, Madrid's `es, en`.
- **One vocabulary** for Catalan, Spanish and Renfe names. It folds to the Catalan forms, so Catalan names index as
  before. It adds Renfe's exonyms (Lérida → Lleida, Gerona → Girona …). MITRAMS is one credit naming ATM's and the
  NAP's feeds (`mergeCredits`).
- **Planning areas.** `catalonia` and `madrid` (their regions' boxes, `localMaxKm` 400), with Renfe Cercanías and
  AV/LD/MD as the national layer.
- **Footpaths.** The radius stays 400 m. Every national station in the areas with a local stop within 500 m already
  has one within 400 m, except Illescas (458 m). Examples:
  - Madrid-Puerta de Atocha: EMT at 63 m, 34 footpaths;
  - Barcelona Sants: `REG_` at 0 m, 25 footpaths;
  - Camp de Tarragona: a bus stop at 57 m.
- **Shared code changes** (the regional compositions stay deep-equal; spain-rail's composition differs only in
  `journeyNotes`):
  - scoped `journeyNotes`: Renfe's booking note now appears only with an LD/OUIGO/ALSA leg;
  - the transfer-buffer note appears only when an itinerary changes after a buffered ride;
  - a test that segment variants of one numbered train are one board row (LD 18035 was listed twice at Atocha;
    PR #23's train dedup already merges them);
  - transfer-buffer lookups are kept per store, so they outlive the per-request planner (below);
  - `resolve_stop` lists each operator's lines when one stop id carries several operators' lines (Sants: AV/LD/MD
    and Rodalies). The same bug put interurban lines under the urban operator at shared CRTM stops: 11 `madrid`
    answers change and are listed in `test/golden/madrid-expected.json`. A copy with no lines and no operator (the
    `AVE_` station) is not shown.

**Golden answers**
- `catalonia` and `madrid` (120 and 67 answers): identical to the baseline, offline and with recorded GTFS-RT.
- `spain` on both question sets (Madrid's queries run with `--rename-args 'REN_=ROD_'`): 0 unexplained
  differences in either mode. The listed changes are in `test/golden/spain-catalonia-expected.json` (75) and
  `spain-madrid-expected.json` (46), with renames (region id, `REN_` → `ROD_`, the national Cercanías feed id) and
  region-wide keys (credits, provenance, purchase channels, live operators). Those keys must still contain the
  regional entries.

```sh
npx tsx scripts/golden-answers.ts --compare cbase-off.json spain-c-off.json --expected test/golden/spain-catalonia-expected.json
npx tsx scripts/golden-answers.ts --compare cbase-off.json catalonia-off.json --expected test/golden/catalonia-expected.json
```

- The regional files `test/golden/{catalonia,madrid}-expected.json` list PR #23's alert wording as `ifChanged`:
  a configured but unreachable alert feed reads "alert feed not usable now" ("failed alert feed is not 'no feed'").
  The answers concerned are catalonia `alerts:sants` and `alerts:near-plcat`, and madrid `alerts:atocha`. The gate
  therefore holds before and after that PR.

Intentional changes, by kind:
- **Rodalies and Cercanías legs** are labelled with product and train number ("Rodalies R11 15732",
  "Cercanías C2 75630"; `tripShortName`).
- **AV/LD/MD trains**:
  - they appear on boards (and push rows past the cut-off), lines, nearby and resolve answers;
  - Rodalies rows name their twin ("also runs as Regional → Figueres");
  - plans find faster AVE/Avant/Alvia options (Sants → Girona 40 min instead of 79);
  - `renfe-ld` joins the live-data line, and the booking note comes with an LD leg;
  - Renfe AV/LD/MD's lack of an alert feed is stated.
- **Name search is national**:
  - the other region's stops and Renfe stations across Spain are candidates ("plaza cataluña" finds EMT's Plaza de
    Cataluña, "aeropuerto" is ambiguous, "Madrid Atocha" reaches both Atocha stations);
  - Renfe's register groups `ROD_` + `AVE_` + `REG_` copies of a station;
  - "Lérida" and "Gerona" now resolve.
- **Madrid's fare wording** (above); `coverage_report` describes the spain region and has no measured baseline yet.

**Barcelona–Madrid** (2026-12-17, real store; `scripts/spain-journeys.mts` checks them against
`test/golden/spain-journeys-expected.json`):
- Sagrada Família → Puerta del Sol, 07:00: L5 07:11 → Sants, AVE 03270 07:27 → Puerta de Atocha 10:37, walk,
  C4b 20455 11:00 → Sol 11:02.
- Plaza de Castilla → Plaça de Catalunya, 08:00: walk 13 min (Metro de Madrid has no timetable), C3 08:24
  Chamartín → Atocha, AVE 03091 08:57 → Sants 12:06, R1 12:25 → Plaça de Catalunya 12:29.
- Sant Cugat Centre (FGC) → EMT 49, 06:30: S1, L5, AVE 03270, C2 75613 → Nuevos Ministerios 11:06.
- Alcalá de Henares → Girona, 09:00: C7 → Atocha, AVE 03103 10:27 → Sants 13:44, R11 15812 → Girona 15:35.

A synthetic test (`test/regions/spain.test.ts`) plans bus → AVE → Cercanías → EMT on spain's own planner
settings. It also checks that a Barcelona search reads only the Catalan area.

**Measurements** (this Mac, shared with other jobs; absolute times are higher than in stage 5, ratios are what count):

| | |
|---|---|
| Ingest (8 feeds; OUIGO and ALSA skipped, no key) | 168 s wall, peak RSS 390 MB |
| Store | 917 MB: 55,438 stops, 508,445 trips, 9.60 M connections, 517,512 footpaths, 10,693 twin pairs |
| Planner CPU, 36 golden local queries × 9 interleaved runs | regional 6,063 ms, spain 5,991 ms (sum of medians, −1.2 %) |
| Long Barcelona–Madrid plans | 1.2–2.2 s CPU, 1.8–2.2 M connections |

- Before the memo, spain was +17 %. The difference was the transfer-buffer lookup: two store queries per alighted
  trip, memoized per plan, about 100 ms per plan. The memo lives on the store: a planner is built per request, so a
  memo on the planner would never have outlived one plan outside the benchmark. A new store pays it once per trip.
- In a long search, the destination layer is most of the work: Madrid's area over the 16 h horizon is 1.73 M of
  2.25 M connections (720 ms of fetch). Starting it 4 h later would leave 1.28 M.
- The tighter destination window (stage 5's leftover) is **not done**. It is the first item for stage 7, together
  with a cap on the destination window's end.
- ATM's French coaches: no golden answer changed. A local Barcelona search still reads every service that calls in
  the area.

**Open issues**
- AV/LD/MD trains in Renfe's own file can duplicate each other: at Girona, an AVE and an AVANT to Figueres-Vilafant
  leave at the same minute.
- `fareUnavailableByOperator` gives the first listed operator's reason when an itinerary mixes networks without
  fares (Madrid's and Renfe's).
- No measured coverage baseline for `spain`.
