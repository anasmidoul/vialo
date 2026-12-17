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

### Stage 7: national planner performance (2026-12-17)

**Problem.** On a Vercel Preview (spain, before ALSA), a long national `plan_journey` billed 5.6–7.0 s of CPU,
Sants→Girona 2.0–2.3 s, `check_journey_disruptions` 1.8 s. With ALSA, searches ending outside Catalonia and Madrid
were about 40 % slower.

**Where the time went** (spain store with ALSA, 1,039 MB, 10.3 M connections; `scripts/national-bench.mts`, which
also lists the time in each store call):
- **Reading connections**: 60–75 % of a plan. A window read one row per connection, about 0.4 µs each
  (0.16 µs in SQLite, the rest building a JS array per row). Madrid → Barcelona reads 1.98 M: 0.75–0.92 s.
- **Trip ids with live data** (as `plan_journey` runs by default): one query per trip in the window to look up its
  live state, 74 k on Madrid → Barcelona, 0.4–0.65 s.
- **Footpaths**: one query per stop reached and per plan, 0.1–0.2 s.
- The scan itself (10–12 M connection visits over the rounds) is small.
- **`check_journey_disruptions`** prefetched one unlayered window, every service in Spain over four hours, then
  never used it: with planning areas every plan reads its own layers.
- **Live data**: each call after the realtime cache expires decodes the Renfe feeds again, about 0.4–0.6 s of CPU
  (`train_status` list costs about that). The laptop planner benchmarks of earlier stages left it out.
- **The ALSA +40 %.** Everything outside the two areas was one "elsewhere" area, and a long search reads its
  destination area over the 16 h horizon. With ALSA, elsewhere held every coach in Spain, so Madrid → València read
  every ALSA service in Spain (887 k connections instead of 668 k).

**Why Vercel is 5–10× a laptop.** A Vercel vCPU ran about 2.5× slower per call (measured for Catalonia), each call
decodes live feeds the laptop benches skipped, and pages of the store are often cold. A cold page cache can be
simulated on macOS without `purge` (it needs root) with an APFS clone (`cp -c`): a new file shares the blocks but
none of the cached pages. On a clone, a new process's first long plan costs 1.2–1.5× the warm CPU (Madrid →
Barcelona 1.53 s instead of 1.03–1.22 s; with live data 1.96–2.10 s instead of 1.48–1.63 s), and the per-trip id
lookups take 1.3–2.2 s of wall time instead of 0.4 s. Laptop × 2.5 for the CPU, plus cold pages and the live-feed
decode, gives the 5–7 s seen on the Preview. The cold-cache share does not show in a warm laptop benchmark, so the
changes below reduce work (rows, queries, bytes), not only laptop CPU.

**Changes** (one commit each):
1. **Trip ids and footpaths kept per store** (`SqliteStore.tripIdOf`, `footpathsFrom`), filled on demand like the
   transfer-buffer memo. Full, they hold every trip id (about 40 MB of heap) and every footpath.
2. **Zones** (`PlannerConfig.areas.zones`): "elsewhere" split into one overlapping box per autonomous community
   (0.2° beyond each border). A long search reads the zone(s) of an end outside the areas, not all of elsewhere.
   A search with both ends outside the areas within `localMaxKm` still reads all of elsewhere, so those local
   answers cannot change. An origin zone is read over the whole horizon (an origin area keeps the 2 h slack), so a
   coach boarded there is followed to its end as before. ALSA stays national: every coach is still read wherever it
   calls in an end's zone; only coaches in zones the search does not touch are skipped.
3. **Connection blocks** (schema `ws-a.12`): `connection_blocks` packs a service's connections per hour of
   departure into one blob of int32 columns; a fetch reads one rowid range per service and cuts the first and last
   block to the window. Same connections, same order. The old table is a virtual table (`connections`) for one-off
   scans (coverage facts, map segments, tests). A departure after 63 h goes in the last block (the spain feeds have
   one at 69.8 h).
4. **No disruption prefetch** in regions with planning areas.

**Measured** on this Mac, shared with other jobs. Every run started at a 1-minute load under 3 (2.2–3.0; some
ended higher, up to 5.7), runs before and after interleaved. Before: `feat/spain` at 48d0b79 on its store. After:
this branch on a store built from the same files. Ranges are the medians of 5 plans from each run: 2 runs before
and 4 after for the planner, 1 and 2 for whole calls.

Planner CPU, scheduled only (2026-12-17), with connections read:

| Query | Before | After |
|---|---|---|
| Regional: Sants → Mataró | 261–299 ms (271 k) | 155–166 ms (271 k) |
| Regional: Sants → Girona | 251–278 ms (271 k) | 116–163 ms (271 k) |
| Regional: Atocha → Alcalá | 288–306 ms (366 k) | 134–149 ms (366 k) |
| National: Madrid → Barcelona | 1,032–1,221 ms (1.98 M) | 513–562 ms (1.98 M) |
| National: Madrid → Sevilla | 776–830 ms (887 k) | 325–366 ms (715 k) |
| National: Madrid → València | 814–823 ms (887 k) | 339–373 ms (658 k) |
| National: Barcelona → València | 778–827 ms (726 k) | 301–341 ms (508 k) |
| ALSA outside the areas: Oviedo → Gijón (local) | 113–117 ms (62 k) | 85–121 ms (62 k) |

With recorded live data (2026-12-16 18:45, as `plan_journey` runs by default):

| Query | Before | After |
|---|---|---|
| Sants → Mataró / Sants → Girona | 403–506 ms | 164–203 ms |
| Atocha → Alcalá | 456–662 ms | 185–213 ms |
| Madrid → Barcelona | 1,479–1,627 ms (1.44 M) | 604–632 ms (1.44 M) |
| Madrid → Sevilla | 1,063–1,119 ms (787 k) | 411–505 ms (692 k) |
| Madrid → València | 1,117–1,123 ms (787 k) | 418–469 ms (662 k) |
| Barcelona → València | 955–1,464 ms (574 k) | 366–485 ms (453 k) |

Whole MCP calls (in-memory client, live feeds decoded again on every call, as on Vercel after the cache expires):

| Call | Before | After |
|---|---|---|
| `plan_journey` Sants → Girona / Atocha → Alcalá | 902–1,182 ms | 642–774 ms |
| `plan_journey` Madrid → Barcelona | 1,810–2,024 ms | 1,032–1,178 ms |
| `plan_journey` Madrid → Sevilla / València, Barcelona → València | 1,283–1,557 ms | 778–999 ms |
| `plan_journey` ALSA Madrid Av. América → Granada | 1,307–1,379 ms | 760–1,175 ms |
| `check_journey_disruptions` Sants → Girona / Atocha → Alcalá | 1,111–1,455 ms | 573–877 ms |
| `check_journey_disruptions` Madrid → Barcelona | 1,630–1,783 ms | 869–928 ms |
| `train_status` (list) | 395–423 ms | 393–579 ms (unchanged: live-feed decode) |

- **First plan of a new process on a cold store** (APFS clone): Madrid → Barcelona 1.53 s → 1.21–1.32 s CPU,
  with live data 1.96–2.10 s → 1.69–1.72 s. The first plan with live data still looks up 77 k trip ids on a cold
  trips table (2.7–3.3 s of wall time, mostly waiting on reads); the next plans find them in the memo.
- **Store** 1,039.3 MB → 986.3 MB (blocks: 25 bytes a connection against 33). **Build** on the same files: 122 s
  → 136 s of user CPU (the packing; wall time is not comparable, load was 5–10), peak RSS 477 → 551 MB (the
  largest service's rows are packed in one piece).
- **After the rebase on PR #37** (ALSA duplicates dropped, store with ALSA and OUIGO, 10.26 M connections): one
  more run of this branch, load 2.4–2.9: offline Madrid → Barcelona 494 ms, Madrid → Sevilla 356 ms, Madrid →
  València 408 ms, Barcelona → València 343 ms, Av. América → Granada 425 ms, Sants → Girona 111 ms, Atocha →
  Alcalá 150 ms; with live data 591, 415, 450, 388, 405, 179 and 174 ms. The store is 982.5 MB; the build took
  105.4 s of user CPU and 563 MB peak RSS, against 103.8 s and 516 MB for `feat/spain` (858ef5b) on the same files.
- **Memory** while serving: heap 147–172 MB before, 159–160 MB after; peak RSS 571–767 MB before, 585–749 MB after
  (RSS counts mapped store pages). The memos add at most about 65 MB of heap when every trip id and footpath is held.

**Same answers.**
- `spain` golden answers on Catalonia's and Madrid's question sets, offline and with recorded live data: identical
  to `feat/spain` (858ef5b, with PR #37) on the same feed files, ALSA included (0 differences in 374 answers), and
  0 unexplained against `spain-catalonia-expected.json` and `spain-madrid-expected.json`. `catalonia` and
  `madrid` on their own stores: 0 unexplained.
- The four Barcelona–Madrid journeys (`scripts/spain-journeys.mts`): the same itineraries, with 1.2–1.6 s of CPU
  instead of 1.7–3.5 s.
- Zones, 300 random long searches (≥ 150 km, 45 % between ALSA stops) on one store, with and without zones: 298
  identical. One gains a later alternative (A Coruña → Torrejón: the origin zone is now read past the slack); one
  takes another coach with the same arrival (Avilés → Alfarràs). The searches read 10.5 % fewer connections.
  An earlier run of 200 searches before the origin-zone fix lost one later alternative of a 632 km ALSA journey:
  that is what the fix restores.

**Not done, with their measurements**
- **Destination window.** The destination area is most of a long search: Catalonia over the 16 h horizon is 1.34 M
  of Madrid → Barcelona's 1.98 M; Madrid's area until 2 h after the window is 590 k; the national layer only 68 k.
  - Starting it at the earliest arrival in the area can be proven not to change answers (services entirely inside
    the area cannot be boarded before then), but it saves about 2 of the 16 h, roughly 10 %.
  - Ending it earlier is what would pay, but it can drop an answer: a later alternative with fewer changes is
    found only by reading past the best arrival, because a round that finds nothing scans to the horizon. It
    needs a decision on which alternatives may go.
- **Live-feed decode per call** (0.4–0.6 s CPU, about 40 % of a long `plan_journey` now): a longer realtime cache
  for the planner, or decoding only the feeds of the operators a plan uses.
- **mmap**: the store opens with `mmap_size` 256 MB of a 986 MB file. Not changed: on the laptop the page cache
  hides the difference, and on Vercel the mapped pages count against the instance's memory.
