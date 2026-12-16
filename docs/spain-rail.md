# spain-rail: national rail (Renfe) for Vialo

The `spain-rail` region (`TRANSIT_MCP_REGION=spain-rail`) serves Renfe's national network:
AVE/AV, long distance and regional (AV/LD/MD), and every Cercanías/Rodalies núcleo. It provides
timetables and live running data to AI agents through the MCP tools.

It is a building block, not a product of its own: Vialo serves one unified `spain` region
(Catalonia, Madrid and national Renfe as modules, one endpoint, one store), and this region's
feeds, adapters and train model become its national Renfe layer. See [spain.md](spain.md).
It stays selectable for development and tests; it is never deployed on its own.

## What it serves

| Source | Data | Live | Key needed |
|---|---|---|---|
| Renfe AV/LD/MD GTFS (`Fichero_AV_LD`) | timetable, train numbers, products | trip updates + vehicle positions (`*_LD.pb`) | no |
| Renfe Cercanías GTFS (`Fichero_CER_FOMENTO`) | all núcleos | trip updates, vehicle positions, alerts | no |
| Renfe station register (`estaciones.csv`) | town, province, commercial group per station | – | no |
| OUIGO (NAP file 1766), ALSA (NAP file 1133) | timetable only ([what exists](operators/ouigo-alsa.md)) | never | `NAP_API_KEY` (optional) |
| iryo | **not covered**: no official open data; the unofficial community GTFS is not used ([details](operators/iryo.md)) | – | – |
| Prices, seats, booking | **none**: no official open data. `fare_quote` answers `no-official-price-data` | – | – |

Credits on every answer: "Origen de los datos: Renfe Operadora (CC BY 4.0)" and,
when NAP data is loaded, "Powered by MITRAMS" with a link.

## One station, one train

- **Stations.** Renfe uses one station code in both its files, so both load under `ROD_` (`stopIdPrefix`):
  `ROD_71801` is Barcelona-Sants for AVE, Regional and Rodalies alike, and it is the id Catalonia's ATM fare
  zones already use. Trips, routes and services keep their own prefixes (`LD_`, `ROD_`).
- **One Cercanías feed, three operators.** The national Cercanías file and live feeds are read by
  `renfe-rodalies` (núcleo 51T, T-mobilitat channel), `renfe-cercanias-madrid` (10T) and `renfe-cercanias` (the
  other núcleos), each scoped to its núcleo. Each live URL is fetched and decoded once per TTL whichever operators
  read it (`RealtimeService` keys raw payloads by adapter, kind, transport, auth and stop).
- **One physical train in both files ("twins").** Ingest pairs an AV/LD/MD trip and a Cercanías trip that share at
  least two stop events (same station, same published departure). Train numbers need not match: Intercity 01460
  runs as Cercanías C2 84910 between Lorca and Murcia. Shared stops alone are not enough, so a pair is kept only if:
  - both trips run on a common day;
  - between consecutive shared stops, one trip's stops are a subset of the other's (not two paths between the same
    stations), and the stops they have in common agree within 2 min;
  - a station both serve outside the shared stretch, on the same side, agrees within 2 min, unless it is either
    trip's final stop. This drops through-ticketed stretches such as Regional 35437, which calls at Guadalajara at
    21:41, versus C2 75529, which starts there at 22:57.

  On 2026-12-16 the national store kept 10,693 pairs over 1,247 AV/LD/MD trips and dropped 29,818 candidates,
  mostly pairs that never run on the same day. Pairing adds about 1 s to the ingest. The Cercanías trip is
  preferred (`trainIdentity.rank`); several preferred twins (a train sold as two Cercanías trains in a row) are
  ordered by stops in common. Then:
  - **boards** show the train once, as the Cercanías line, naming the other trip, its line and its destination
    (`alsoRunsAs`). The row takes the newer live data of either copy, and a `line` filter finds it by either line.
    A departure is never hidden behind a twin that ends at that stop;
  - **the planner** keeps both trips (the AV/LD/MD one is the through train) and, where both offer the same ride,
    takes the Cercanías one; this costs about 3 % planner CPU;
  - **live data** is read across twins, in both directions, at the stops both serve. The copy observed furthest
    along the run wins (on a tie, the Cercanías one), because Renfe's Cercanías feed often repeats "on time at
    stop 2" long after the train left it (172 of 360 entries in the recorded snapshot). A trip's own cancellation
    stands; a twin's cancellation only marks the shared stops skipped, and only when the trip has no live data of
    its own;
  - **`train_status`** lists each train once (the view with more stops; on a tie, the Cercanías one). The view names
    the other number with that feed's own live state (`alsoRunsAs`), and says so when the feeds disagree (one
    reports a cancellation the other does not). Asking for a number both files use answers one train, not an
    ambiguity. In the recorded snapshot this removed 17 duplicate trains.

## MCP tools

These are the same tools as in every region, plus **`train_status`**, which is registered only for
regions with `trains` config. There are no operator-specific tools.

- `train_status`:
  - **single-train mode:** pass `train_number` (and `date`; leading zeros are optional). The answer
    gives the state, the delay, the next station with an estimate, the position with its class, the
    stops and the variants.
  - **list mode:** the trains running now, with the filters `delayed_only` (5 min or more),
    `min_delay_minutes`, `product` (product, category or line, exact), `near_stop_id` +
    `radius_km`, and `limit` (≤ 100).
  - `language` is `es`, `ca` or `en`.
- `resolve_stop` (national list):
  - accent-insensitive matching, aliases (Donostia, Bilbo, Lérida…), and "did you mean" for typos
    (bounded edit distance against the stop-name vocabulary);
  - the stations of a named town, and Renfe's commercial groups (COMUN), stated as *not* proof of
    one place;
  - it never chooses on its own: a town with several stations is `ambiguous` even when one name
    matches.
- `plan_journey`:
  - each leg shows its train number and product ("AVE 03063");
  - `arrival_horizon_hours` (default 16 h) counts arrivals after the departure window (default 4 h);
  - changes after an AV/LD train assume 15 min (5 min otherwise), and the answer states these as
    assumptions;
  - nothing is described as bookable.
- `fare_quote` / `recommend_fare_title`: an explicit "no official price data" error. Catalonia's
  fares are unaffected.
- `coverage_report`: lists the feeds that were not loaded (OUIGO/ALSA without a key, expired NAP
  bundles) and what is not covered.

## Renfe feed quirks and how they are handled

Each quirk below is covered by a test on recorded snapshots (`test/spain-rail/`). The validator
(below) measures them over time.

| Quirk (observed 2026-12-16) | Handling |
|---|---|
| The LD vehicle-positions header is 1 h behind (3,602–3,616 s in 6 samples) | `renfe-ld` adapter: when no entity has its own timestamp and the lag is +3600/+7200 s ± 120 s, the header is moved forward and the answer says so (`corrections`). Any other lag is left as is, so a really stale feed stays stale. |
| No per-vehicle timestamps (LD) | Freshness comes from the corrected header; positions older than 300 s are `stale`. |
| LD trip-update `arrival.time` is unreliable (about an hour off) | Published times are dropped and delays kept (the stop's own delay, else the trip's). Estimates = timetable + delay, labelled LIVE ESTIMATE. |
| Repeated entity ids (coupled portions, segment variants) | Identical repeats are dropped and counted. Distinct positions sharing an id are all kept ("several positions for this train"). |
| Segment variants (one train, several trip_ids) | A train is **number + service day**. Variants that share a stop at the same time are one run; the longest is the main one. |
| `currentStatus` is unreliable | Not used. The next stop comes from the timetable + delay, or from a later stop named by a fresh report. |
| Stale updates after a train has finished | Shown as `finished` with a `leftover` note; the position is `stale`, never current. |
| A Cercanías train reports a position before departure (waiting at its origin) | State `not-started`, position `reported`, note "before the scheduled departure". |
| Cercanías train numbers repeat across one-day service ids | Only the active service of the day matches. Train numbers come from the trip id (`tripShortNamePattern`). |
| No LD alerts feed | Only Cercanías alerts are attached. |

Position classes in the tools:
- **reported:** "Reported position by Renfe", never "GPS".
- **estimated:** LIVE ESTIMATE (timetable + current delay, interpolated between stations).
- **stale:** old, or reported after arrival.

Labels keep the usual semantics: LIVE / LIVE ESTIMATE / SCHEDULED / NO LIVE DATA, in es/ca/en.

## No map, no public JSON

Vialo is an MCP server for AI agents. The live map page and its public JSON paths (`/trains/*.json`,
`/stations.json`) were removed: they spent CPU on visual monitoring, which is out of scope. The train
model behind them stays and serves `train_status`, the planner and the feed validator.

## Measurements (local, 2026-12-16, MacBook, Node 24)

| What | Value |
|---|---|
| Ingest (full Renfe AV/LD/MD + Cercanías + register) | 26.6 s wall, 198 MB peak RSS; store 151–158 MB (Catalonia's is ~400 MB) |
| Store contents | 2,138 stops, 946 routes, 138,966 trips, 1.89 M stop times, 1.75 M connections |
| Train snapshot (5 feeds → about 670 trains), after optimisation | 458 ms CPU on the first build, about 350 ms after (was 1,248 / 870 ms) |
| Function bundle | store 151 MB + production node_modules ≤ 83 MB + dist 2 MB (Vercel large-function support, as for Catalonia) |

## Local commands

```sh
npm ci && npm run build
node dist/src/ingest.js --region spain-rail                 # downloads Renfe's files (~17 MB) and builds the store
TRANSIT_MCP_REGION=spain-rail node dist/src/index.js        # stdio MCP server
TRANSIT_MCP_REGION=spain-rail TRANSIT_MCP_HTTP_PORT=3999 node dist/src/http.js   # HTTP: /mcp
npx tsx scripts/call-tools.ts spain-rail '[["train_status",{"train_number":"03063"}]]'
npx vitest run test/spain-rail                              # spain-rail tests (fixture: test/fixtures/spain-rail)
```

## Deployment

None of its own. The national Renfe layer is deployed as part of the unified `spain` region, on the
existing project behind `mcp.vialoo.es` (see [spain.md](spain.md)). The separate-project plan
(`vercel.spain-rail.json`) was dropped when the one-instance architecture was chosen.

## Limits

- No prices, seats or booking, by design: there is no official open source.
- iryo is not covered. OUIGO and ALSA are timetable-only and only with a NAP key (not tested
  against the real NAP here: there was no key).
- The LD timetable is dense for about 5 weeks (sparse after about 2027-01-23 in the 2026-12-16
  file); the Cercanías file covers about 4 weeks. Re-ingest daily.
- Estimates are timetable + current delay, never per-stop predictions. Estimated positions are
  straight lines between stations.
- Ex-FEVE lines missing from both Renfe files are not covered.
