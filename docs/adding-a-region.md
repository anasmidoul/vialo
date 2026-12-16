# Adding a region

A new region is **a `RegionConfig` plus, only for a non-standard real-time format, an adapter**.
The store, fare engine, planner, real-time service, stop board, disruption check and MCP tools are
generic.

The executable proof is `test/region-seam.test.ts`. It defines a synthetic "demo-region" inside the
test (nothing in `src/`) over `test/fixtures/region-demo/`, and runs it through the unchanged code
and the MCP server. The demo deliberately differs from Catalonia:

- un-prefixed ids (`staticIdPrefixes: [""]`);
- two agencies in one feed, told apart by `agencyIds`;
- the `Europe/Lisbon` timezone;
- GBP fares;
- no `rider_categories.txt`;
- a GTFS-RT trip-updates feed served by a stub fetch.

It asserts store queries, exact fares in GBP (never shown as €), the planned journey and its fare,
the live and scheduled-only status of each leg, a disruption verdict, the live stop board, and the
"no measured baseline" statement in `coverage_report`.

It also checks that the stop board attributes bus departures to the second agency's operator, and
that `resolve_stop` with `operator_id` only returns stops where that operator runs a line.

### Regions are compositions of network modules

The shipped regions are built with `composeRegion` (`src/regions/compose.ts`) from network modules in
`src/regions/networks/`: a module owns its feeds, operators, credits, vocabulary, notes and (at most one
per region) fare system or station register; the region adds the shared settings (id, timezone,
planner, languages, coverage baseline). `composeRegion` refuses two modules defining the same feed,
operator or credit id, one vocabulary fold with two meanings, or two fare systems. A new network
that belongs to an existing region is a new module added to that region's composition; Vialo's
unified Spain region is the composition of every module (docs/spain.md).

### Operator identity (`staticIdPrefixes` and `agencyIds`)

- A **route** (and its trips) belongs to the operator whose `agencyIds` contains the route's
  `agency_id`. Failing that, it belongs to the operator with the **longest** matching
  `staticIdPrefixes` entry, so a catch-all `""` never shadows a specific prefix.
- A **stop** belongs to every operator that runs a line at it (or at its platforms). Its id prefix
  is used only for stops that no line serves.
- `validateRegion` (run by `registerRegion` and for every built-in region) rejects ambiguous identity:
  - two operators that share an identical prefix (for example both `""`), unless both list
    `agencyIds`;
  - an agency id listed under two operators;
  - an operator with neither prefixes nor `agencyIds`.
- So an un-prefixed feed with several agencies needs one operator per agency, each with its own
  `agencyIds`, like the demo region.

## Steps

1. **Write a `RegionConfig`** in `src/regions/<id>.ts` and register it in `src/regions/index.ts`.
   The types and their doc comments are in `src/config/types.ts`.
2. **Ingest:**

   ```
   npm run ingest -- --region <id> [--feed <feedId>=<zip|dir>] [--offline]
   ```

   This builds `data/store/<id>/<version>/transit.sqlite` and switches `current.json` atomically.
   The JSON report lists, per feed:
   - row counts and rejected rows;
   - `warnings`;
   - `idPrefix`;
   - the first and last service date.

   Read the warnings: they are where a feed's surprises show up.
3. **Measure real-time coverage (optional, needs the network):**

   ```
   tsx scripts/measure-coverage.ts --region <id>
   ```

   It writes `src/regions/<id>.coverage-baseline.json`. Import that file in the region config as
   `realtimeCoverageBaseline`. A baseline belongs to one region. Without one, tools say "no
   measured coverage baseline is recorded for this operator in this region" rather than borrowing
   another region's numbers.
4. **Serve:**

   ```
   TRANSIT_MCP_REGION=<id> npm start
   ```

   Without it, the server serves `DEFAULT_REGION_ID`.

## What the config covers

- **`timezone`, `bbox`.**
- **`languages`:** preferred BCP-47 languages for operator free text (alert headers and
  descriptions), best first. Text in none of them falls back to any available language. Absent =
  the alert's own order. No language is hard-coded in generic code.
- **`staticFeeds`:**
  - sources, tried in order (a `local-env` path, then a `url`);
  - `idPrefix`: set it when two feeds' ids could collide;
  - `trimFields`, `includeRouteIdPattern`, `excludeAgencyIds` and `hasFares`;
  - `frequencies` (optional): `"expand"` (default) or `"ignore"`, for a feed whose trips already
    list every run and whose `frequencies.txt` only describes the headway band they belong to;
  - `scheduleKind` (optional): `"exact"` (default) or `"headway-band"`, for an operator that runs by
    frequency, so its timetable times are nominal. Answers then mark those times as approximate
    (`nominalTime: true`); they stay scheduled, never live.
- **`operators`:**
  - `staticIdPrefixes`: use `[""]` when ids are un-prefixed; the longest matching prefix wins.
  - `agencyIds`: when several operators share one un-prefixed feed, a route is attributed by its
    `agency_id` first and by prefix as a fallback.
  - real-time feed ids, id `resolution` (prefixes, stop-code matching, delay semantics,
    `rtScope`, minimum resolution rates), `purchaseChannel`, and `noRealtimeReason` (shown when
    there is no live data).
- **`realtimeFeeds`:**
  - adapter name, transport, auth (secrets only from env vars), TTL and staleness.
  - auth kinds: `none`, `query` (values as query parameters), `header` (one header), and `login`
    (credential sets the adapter exchanges for a session token, as EMT MobilityLabs needs; any one
    complete set is enough, `optional` values are added when present). `login` is real-time only.
  - `vehicleLabelPlatformPattern` (optional): a regex with one capture group that pulls an
    informal platform hint out of vehicle labels. It is operator-specific and non-standard.
    Absent = no hint.
  - `replayFilePrefix` (optional): the file-name prefix of recorded snapshots. With
    `TRANSIT_MCP_RT_REPLAY_DIR` set, replay mode serves the last `<prefix>*.pb` from that directory
    and labels every answer as a replay. Feeds without a prefix are not replayable.
- **`fares`** (or `null` for no fares):
  - per-product usage semantics (`kind`, `trips`, `validityDays`, `persons`, `personal`), which
    GTFS-Fares v2 does not carry.
  - `multipersonal: true` marks titles several people can use at once. Costs are still computed
    for one rider and labelled as such.
  - `extraEligibilityCategories`: rider categories the feed cannot express. Products reference
    them through `requiresAllRiderCategories` when eligibility needs several categories at once,
    because GTFS gives each `fare_products` row a single `rider_category_id`.
  - optional `matching` switches where the feed departs from a strict reading of the spec (see
    `docs/fares.md`).
  - `daysPerMonth`, `notes` and `outOfScope`.
- **`planner`:** walk speed and detour factor, footpath radius and neighbour cap, minimum transfer
  time, access radius, maximum transfers and search window.
- **`realtimeCoverageBaseline`:** the measured file from step 3, or absent.
- **Optional national-network features** (all absent by default; `spain-rail` uses them, see
  [`spain-rail.md`](spain-rail.md)):
  - `staticFeeds[].tripShortNamePattern`: a regex whose first capture, applied to the raw trip_id,
    gives the train number when `trip_short_name` is empty. `optional: true` skips a feed that has
    no usable source (missing key) instead of failing ingest; `skipIfExpired: true` skips a bundle
    whose calendar has ended. Both are listed by `coverage_report`.
  - `placeCatalogue`: an operator station register (CSV) joined to stops by code, which gives
    `resolve_stop` the stations of a town and the operator's commercial groups (`groupMeaning`
    says what such a group does and does not prove). `placeAliases`: other names for a place.
  - `trains`: numbered trains per operator (products by route-id pattern, the position source
    label, staleness). It adds the `train_status` tool and, on the HTTP server, the public map paths.
  - `planner.arrivalHorizonSeconds` (arrivals counted after the departure window) and
    `planner.transferBuffers` (change times by route-id pattern, stated to riders as assumptions).
  - `fareUnavailable`: the code and reason `fare_quote` answers with when there are no official prices.
  - `journeyNotes` and `coverageNotes`: fixed lines for journey answers and the coverage report.
- **`attribution`:** the credit line each publisher's terms ask for, with the static feed ids and
  real-time operator ids it covers; every answer lists the lines of the sources it used.
  `validateRegion` rejects an entry that names a feed or operator the region does not have, so a
  region derived from another one (for example with a feed removed) must filter its `attribution` too.

## Config vs adapter

| Need | Where |
|---|---|
| Static GTFS, GTFS-Fares v2, stops, journeys, fares | Config only |
| Standard GTFS-RT feeds (plain URL or Opendatasoft file) | Config only (`gtfs-rt` adapter) |
| Trip-level real-time in another format | A new adapter in `src/realtime/adapters/`, registered in `adapters/index.ts`. It must convert its payload to `DecodedFeed` (`src/realtime/gtfs-rt-decode.ts`): that is the adapter contract, and everything downstream only sees `DecodedFeed`. |
| Stop-level arrival predictions (no trips) | An adapter returning `kind: "stop-arrivals"` with `RawStopArrival` rows |
| An endpoint that can't be verified | Config with `transport.kind: "unverified"`: answers are honestly scheduled-only |

## Feed requirements and conventions

- **Currency is required.** A `fare_products` row without a valid three-letter ISO 4217
  `currency` is rejected at ingest, with a warning in the report. Rules that point at it then
  price as unknown. There is no default currency. Amounts are shown in the feed's currency.
- **General-public products** have an empty `rider_category_id` or the feed's default category
  (`is_default_fare_category=1`). `rider_categories.txt` is optional.
- **Titles:** zone variants of one fare title must share a `fare_product_name` (e.g. 1-zone and
  2-zone "Single ticket"); see the limits below.
- **Missing stop times:** rows with empty times are interpolated at ingest and flagged as
  estimates (`interpolated` / `timeInterpolated`). They are never presented as published times.
- **`frequencies.txt`:** each template is expanded to at most 2000 trips, and a feed to at most
  200,000. Extra trips are dropped, counted (`frequencyTripsRejected`) and reported as a warning.
  With `frequencies: "ignore"` nothing is expanded: the rows are counted (`frequencyRowsIgnored`)
  and reported with the feed's `filterRationale`.
- **Ids are global across feeds.** Two feeds may share stops (the earlier row is kept, counted as
  `stopsMerged`, and the routes of both feeds are attached to it). A route, service or trip id that
  an earlier feed already used is never merged: the later rows are dropped, counted
  (`idCollisions.routes` / `.services` / `.trips`) and reported as a warning. Set `idPrefix` on one
  of the feeds when their ids overlap.
- **`wheelchair_boarding`** is stored per stop as published (0, 1, 2; NULL when absent).

## V1 limits

- **One region per server process.** `TRANSIT_MCP_REGION` selects it. Run one process per region.
- **Only GTFS-Fares v2 is evaluated.** A feed with GTFS-Fares v1 (`fare_attributes.txt` /
  `fare_rules.txt`) gets an ingest warning (`fares-v1-unsupported`), and the fare tools name it
  when explaining why a fare is unknown. Its fares are never converted or guessed.
- **Fare amounts follow the currency's minor unit.** Amounts with more decimals than the currency
  allows, and negative amounts, are rejected with an ingest warning.
- **`timeframes.txt` is ingested but not evaluated.** Fare leg rules that carry a timeframe are
  skipped, with a note in the answer. If only timeframe rules match a leg, that fare is unknown,
  never guessed.
- **Journey pricing groups titles by `fare_product_name`.** If a feed names zone variants
  differently (e.g. "Single 1 zone" / "Single 2 zones"), a journey whose fare legs need different
  variants has no single title covering all legs. Transfer journeys are then reported as honestly
  unpriced (unknown), not mispriced.
- **Real-time sources are GTFS-RT shaped.** Non-GTFS-RT trip sources must be converted to
  `DecodedFeed` by an adapter (see the table above).
- **The static timetable has a horizon.** Answers cover only the service dates the ingested feeds
  contain. Each feed's range is in the ingest report and in `StaticStore.feedServiceRanges()`.
  Past it, no scheduled service is known (which is not "no service"), and live updates for later
  dates are reported as unmatchable. Re-run ingestion to extend it.

## What the leak guard checks

The "region leak guard" in `test/region-seam.test.ts` scans every file under `src/` except
`src/regions/**` and `src/realtime/adapters/**` (operator-specific adapters may name their
operator). In `.ts` files it checks code and string literals; comments are stripped. In
other files, such as `.json`, it checks the full text. A hit fails that test, and with it
`npx vitest run`. It looks for these literal patterns:

- Catalonia place, operator and system names (Catalonia, Barcelona, Rodalies, Renfe, `atm.cat`,
  `Europe/Madrid`, ...);
- the `TMB_` / `FGC_` / `ROD_` / `ATM_` id prefixes;
- the bare operator ids `fgc`, `tmb` and `amb` (whole words only, so "ambiguous" passes);
- ATM title names matching `T-Xxxx`;
- the `"ca"` / `"es"` language literals;
- `€` and `EUR`;
- numeric zone caps.

It is a pattern check, not a proof. Region assumptions that use none of these literals (for
example, language-specific tokens in stop-name search) are not caught. Keep anything
region-specific in `src/regions/**`.
