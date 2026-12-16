# One Vialo for Spain

Vialo is becoming one national transport platform. It runs as **one region, `spain`**, in one process with one store,
behind one MCP endpoint (`mcp.vialoo.es`). Catalonia, Madrid and national Renfe are modules of that region, not
separate products. This document is the design and the migration record. Each stage lands as its own PR into the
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

