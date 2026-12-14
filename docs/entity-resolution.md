# Entity resolution and measured real-time coverage (M1)

How real-time (RT) ids are mapped onto the static store, how well that works when we measure it
against live feeds, what happens when it fails, and which product claims those numbers support.

- Code: `src/realtime/resolver.ts` (config-driven, no operator ids), `src/realtime/normalize.ts`.
- Config: each operator's `resolution` block in `src/regions/catalonia.ts`.
- Measurement: `scripts/measure-coverage.ts --region <id>` writes `src/regions/<id>.coverage-baseline.json`.
  - The region config imports that file as `realtimeCoverageBaseline`.
  - The file records the store version and the static feed content hashes it was measured on.
  - Baselines are looked up by (region, operator). Another region's operator with the same id
    gets no baseline, never Catalonia's numbers.
  - At runtime, `RealtimeService.operatorStatus()`, `coverage_report` and every TripUpdates note
    quote these numbers, with the baseline's date and age.
  - If the open store's feed hashes differ from the recorded ones, the text carries an informational note naming the feeds (the rates describe the earlier store; live answers are still gated snapshot by snapshot).

## General rules (every operator)

1. **Direct id join only.** static id = `prefix + rt id`, then checked in the store. No fuzzy matching,
   no name matching, no "nearest" trip. If the id is missing, the static id is `null`, and the reason is
   counted in `ResolutionStats.unresolvedReasons`.
2. **A trip counts as resolved only if** it exists in the store **and** its service is active on the
   start date. The start date comes from the feed (`startDateSource: "feed"`) or is inferred
   (`"inferred"`). Inference tries the day before, the same day and the day after the feed timestamp's
   local date, and keeps the dates on which the service is active. If more than one date is active,
   the date whose schedule is clearly closest to the observed predicted times wins. If none is
   clearly closest, the reason is `start-date-ambiguous` and no date is guessed.
3. **Stop-time updates** match the trip's static `stop_times` by `stop_sequence` when the feed gives
   one (and it agrees with the stop id). Otherwise they match by stop id, but only when that stop
   occurs exactly once in the trip.
   - **Platform change.** Suppose the update has no `stop_sequence`, its stop is not in the trip, but
     it shares its parent station with exactly one scheduled stop (e.g. FGC `BN1` vs scheduled `BN2`,
     parent `FGC_BN`). Then it is matched to that stop and flagged `platformChanged: true`. Its
     `stopId` stays the RT platform.
4. **Delays.**
   - `delaySemantics: "delay-field"`: the feed's `delay` is used as published, including a real 0.
   - `delaySemantics: "absolute-times"`: delay = predicted − scheduled. The scheduled time comes
     from the matched `stop_time`, on the start date, in `Europe/Madrid`
     (`delaySource: "derived-from-schedule"`).
   - Otherwise the delay is `null`. It never defaults to 0.
   - SKIPPED stops carry no delay.
   - Arrival and departure are derived separately. A departure-only update gives
     `arrivalDelay: null` and a derived `departureDelay`.
   - **Implausible derived delays are refused.** If |predicted − scheduled| > 6 h, the delay is `null`
     and counted as `implausible-derived-delay`. Such a gap is a service-day mismatch, not a delay;
     for example, a trip past midnight stamped with the calendar date gives about −86,400 s.
   - **No delay against interpolated times.** If the static stop time was interpolated at ingest
     (`StopTimeRow.interpolated`), no delay is derived. It is counted as
     `scheduled-time-interpolated`.
   - **DST.** Scheduled times are anchored at local noon − 12 h of the service date, as GTFS
     defines (`serviceTimeToEpoch` in `src/core/time.ts`). Anchoring at local midnight used to
     shift FGC's derived delays by ±1 h on DST-change days.
5. **Scope for national feeds** (`rtScope`). Entities outside the region are dropped before
   resolution and counted as `outOfScope`. They are not counted as failures.
6. **Runtime guard.** If a snapshot's resolution rate falls below `minResolutionRate` (0.9), the
   snapshot is downgraded to `scheduled-only` with reason `low-resolution-rate`.
   - The rate used: trips for TripUpdates and VehiclePositions, informed entities for Alerts.
   - For TripUpdates, the stop-time-update match rate is also gated, against
     `minStopTimeUpdateMatchRate` (default: `minResolutionRate`). It is always reported in the note.
   - Items are still returned, but flagged.
   - These snapshots never enter the router overlay.
   - Vehicle positions that carry no trip descriptor are live positions but cannot be tied to trips.
     The reason is `no-trip-descriptors`, and they are counted as `vehiclesWithoutTrip`.
7. **Static timetable horizon.** If the feed's date is past the store-reported last service date of
   the operator's static feed (`StaticStore.feedServiceRanges`), the snapshot is `no-data` with reason
   `static-feed-expired`, not `low-resolution-rate`.
   - Without that method, a failing snapshot whose operator has no static service within ±3 h is
     treated the same way.
8. **Staleness and clocks.**
   - If the feed is older than `staleAfterSeconds`: `scheduled-only`, reason `stale-feed`.
   - If the feed timestamp is more than 60 s ahead of our fetch time: `scheduled-only`, reason
     `clock-skew`. Its age cannot be verified.
9. **Other failures.**
   - A failed fetch gives `no-data` with reason `fetch-failed`.
   - Failures are cached for 15 s, keeping the honest reason, so an outage does not cost a timeout
     per call.
   - A missing key gives `no-data` with reason `missing-credentials`.
   - Offline mode gives `no-data` with reason `offline`. `operatorStatus` shows capability `offline`
     and an OFFLINE summary.
   - Replay mode labels every source and note as REPLAY.
10. **Stop-only alert selectors.**
    - A selector whose stop is in the store is in scope iff the stop lies in the region `bbox`; it
      then resolves.
    - GTFS-RT selectors carry no coordinates, and the store holds only in-region stops. A stop that
      is absent from the store therefore has no location. With
      `rtScope.stopOnlyOutsideStoreIsOutOfScope`, it is dropped and counted as `stopOnlyScopeUnknown`;
      the alerts note reports the count. Otherwise it stays in scope and counts as unresolved.
    - **Known limit:** a genuinely in-region stop missing from the store is indistinguishable from an
      out-of-region one. Renfe stop ids cannot be separated by an id pattern either: prefixes 653
      and 711 occur in both Catalan and non-Catalan service.

## Per-operator strategy

### Rodalies (Renfe, `renfe-rodalies`)
- **Store side:** the Renfe Cercanías GTFS, ingested under `ROD_`. It is filtered to `route_id ^51T`.
  ATM's own partial Rodalies copy is excluded.
- **Ids:** trip, stop and route = `ROD_` + RT id. The RT layout is standard GTFS-RT 2.0.
- **Scope:** the feed is national. A trip is in scope when `trip_id ^51`. This holds exactly for
  `route_id ^51T` in the 2026-12-11 static feed: 40,468 trips, 0 exceptions either way.
  - Alert routes are in scope when they match `^51T`.
  - A stop-only alert selector is in scope only if the stop exists in the store.
- **Start date:** the feed publishes none, so it is inferred. The service id is per day
  (`ROD_5144V` = 20261211 only), so inference is unambiguous.
- **Delays:** taken from the feed's `delay` field.
- **Platform:** vehicle labels like `R2N-23574-PLATF.(6)` are exposed as `platformHint`. This is
  informal and non-standard. The pattern is per-feed configuration
  (`RealtimeFeedConfig.vehicleLabelPlatformPattern`). It is never applied to other feeds.

### FGC (`fgc`)
- **Store side:** the ATM bundle (`FGC_` ids).
- **Ids:** trip and stop = `FGC_` + RT id. Stop ids are bare platform codes (`BN2` → `FGC_BN2`).
  Alert stops are parent stations (`BO` → `FGC_BO`, location_type 1).
- **File URL:** the current file URL is resolved through the Opendatasoft records API on every
  fetch. It is accepted only if it is https on the portal's own origin.
- **Start date:** taken from the feed.
- **Delays:** derived (predicted − scheduled from the matched stop_time). Worked examples from a
  recorded FGC snapshot are asserted in the maintainer suite against both the fake store and the
  real store; the recorded values are not reproduced here (FGC's terms are unresolved,
  [data-licensing.md](data-licensing.md)).
- **Risk:** FGC trip ids embed a service hash that changes when the feed is republished. If the
  static and RT feeds fall out of step, the join drops toward 0. The `low-resolution-rate` guard
  turns that into an honest `scheduled-only`, so stale joins are never shown as live.

### AMB (`amb`)
- **Source:** AMB GTFS-RT, no key: TripUpdates `ambmobilitat.cat/transit/trips-updates/trips.bin`
  and ServiceAlerts `…/transit/alerts/alerts.bin` (licence "Autorització segons Llei 37/2007";
  cite "Font: AMB", do not alter). No vehicle positions. Covers the `AMB_*` bus agencies (Tusgsal,
  Avanza, Moventis, Monbus, Soler i Sauret, TGO) — not TMB buses and not Sagalés.
- **Ids:** trip, stop and route = `AMB_` + RT id (an RT trip id `X` → `AMB_X`; the same for
  stops and routes). RT trips carry no route_id; start date from
  the feed.
- **Delays:** the feed has absolute times only (no delay field); delay = predicted − scheduled
  from the matched stop_time. Worked example, as the maintainer tests assert it on the synthetic AMB feed: predicted time
  minus the matched stop_time's scheduled time (for instance 13:28:38 predicted against 13:23:30
  scheduled gives +308 s).
- **Known mismatches:** some RT stop_sequences disagree with the static ones (e.g. the origin stop
  published as sequence 1 where the timetable has 0); such updates are left unmatched (counted),
  never moved to another stop. A trip absent from the static bundle is reported as
  `trip-not-in-static`.
- **Alert text** is published HTML-escaped (`Pla&ccedil;a`, `&#39;`, `&lt;M&gt;`); the feed is
  configured with `alertTextEncoding: "html-entities"`, so it is decoded once to plain text and
  never treated as markup. Renfe/FGC text is untouched.
- **Alert freshness:** when checked on 2026-12-12 the alerts feed was regenerated less often
  than the trip updates. With the 900 s staleness gate, AMB alerts are reported
  `scheduled-only` (`stale-feed`) unless recently regenerated; the threshold was not raised without
  evidence of AMB's regeneration cadence.

### TMB (`tmb`)
- **Source:** bus stop arrivals from the TMB iTransit API,
  `GET api.tmb.cat/v1/itransit/bus/parades/{codi_parada}?app_id&app_key`; the deprecated legacy
  `/v1/ibus/stops/{code}` only as fallback (404 or unrecognized answer).
- **Verified against a real TMB response (2026-12-12, stop 108).** With keys, TMB bus arrivals
  are live stop-level predictions (`capabilities["stop-arrivals"]` = `available`; `requires-credentials`
  without keys). The legacy fallback has never been seen live, so it stays labelled
  `unverified-source-shape`. Real responses include `info_bus` (a ramp status the spec does not
  document); it is ignored and never shown.
  - The response's top-level `timestamp` (epoch ms) is TMB's **query time** (it equals the request
    time in every real capture), not a data timestamp: it is cited with the source as "TMB response
    time … (query time, not a data timestamp)", as TMB's terms require, and never used as the
    feed timestamp or to compute an age (`feedTimestamp` null; the answer says the predictions' own
    age is unknown).
  - `temps_arribada` is an absolute epoch-ms time (precision ≤ 1 min); `id_bus` is optional. The
    legacy shape has relative seconds and no destination.
  - Entries whose `transit_namespace` is not `"bus"` (e.g. `"amb"`: other AMB operators at a shared
    stop) or is missing are dropped and counted (`other-operator-namespace:*`), never labelled TMB.
  - Only the parada whose `codi_parada` equals the queried code is read.
- **Resolution:** `findStopsByCode` restricted to stops served by TMB routes. Codes collide across
  operators (108 = `TMB_2.108.698907` and `AMB_000108`, the same physical stop); the TMB stop is the
  only one an answer is attached to, and the stop board keeps only predictions whose line
  (`nom_linia` = route short name) serves that stop.
- **Credentials** (server-operator environment only, never a tool input): `TMB_APP_ID`,
  `TMB_APP_KEY`. Without them: `no-data` `missing-credentials` (board rows scheduled-only). HTTP
  401/403 (TMB answers text/plain "Authentication parameters missing" / "Invalid credentials"):
  `invalid-credentials`; the body is not read.
- **Metro arrivals (i-Metro):** `GET api.tmb.cat/v1/itransit/metro/estacions?estacions={codi_estacio}`.
  Verified against a real response (2026-12-12, station 122).
  - The feed is chosen by stop id in config: `stopIdPrefixes` sends `TMB_1.*` platforms to
    `tmb-metro-arrivals` and `TMB_2.*` bus stops to `tmb-bus-arrivals`, because metro and bus codes
    overlap. A parent `TMB_P.*` goes to neither (`no-feed-for-stop`).
  - `codi_estacio` = `stop_code` of the `TMB_1.<code>` platform. Lines join on `nom_linia` = short name.
  - Direction = `id_sentit` as published (with `codi_via` as the track). Destination = `desti_trajecte`.
  - `timestamp` (epoch ms) is TMB's query time, reported as such (see bus above), never the feed
    time. Each `temps_arribada` must be a plausible epoch-ms time.
- **Alerts** (`api.tmb.cat/v1/alerts/{metro|bus}/channels/WEB`), with no data timestamp (freshness
  counted from the fetch).
  - Lines resolve by short name within each scope's route prefix (`TMB_1.` metro, `TMB_2.` bus),
    and the match must be unique.
  - Metro stations resolve by `stop_code` among `TMB_1.*` stops. L9N/L10N alert codes follow
    another scheme (four digits where the GTFS `stop_code` has three). They are never rewritten: such a code is accepted
    only when exactly one `TMB_1` stop has the same folded name and is served by the resolved line
    (`nameAndLineFallback`, metro scope only).
  - Bus stops: each `ways[].stops` entry is an affected stop (spec: "Parades afectades pel
    trajecte") and becomes a stop-level entity among `TMB_2.*` stops.
  - A `stop_code` match (metro or bus) must also agree with the selector's published stop name,
    accents, case and spacing folded. A code and a name that disagree are conflicting evidence: the
    selector stays unlocated on its line and is not redirected by name (2026-12-12 review, L13). A
    selector without a name resolves by code alone. In every real capture (2026-12-12 and 2026-12-13, four distinct
    datasets) every code match has an identical name, so the measured results are unchanged (the
    counts are kept with the maintainer-only evidence, see below).
  - **Shared stop-code registry (bus only, `sharedCodeFallback`).** TMB and AMB bus stops share one
    metropolitan code registry: TMB's own iTransit serves TMB and AMB buses under one code, and in the static data almost every code present in both `TMB_2` and `AMB_` is
    within 30 m. A bus alert code that `TMB_2` does not have at all resolves to the
    `AMB_` stop with the **same code and identical published name** (accents and case folded),
    only if exactly one exists **and the alert's resolved line serves it** (a
    same-code, same-name stop the line does not serve is a different stop). In the current static
    data no TMB route serves any `AMB_` stop, so this fallback accepted no bus reference in
    the measured captures; it is kept, tested, for data where a line does serve one. Over the static data, every same-code, same-name pair lies
    within 112 m (1068 of 1084 within 30 m). A code `TMB_2` has is never redirected (e.g. 644 stays
    `TMB_2.644.*`, although `AMB_000644` is another stop in Cornellà).
  - **Rejected crosswalks.** Name alone: the same name under another code is usually the stop on the
    other side of the street (in the static data, `TMB_2.716` "Gran Via - Bilbao" is 62 m from
    `AMB_000385`). Stripping suffixes such as " - Final de trajecte", and any fuzzy
    match: not deterministic.
  - A stop that does not resolve is counted (`stop-not-in-static`) and its entity is not attached to
    the line, so it is never widened to a line-wide alert. Its resolved line is kept as
    `unlocatedRouteId`, used only to report "an alert on this line names a stop that could not be
    located" (`unlocatedAlerts` in `service_alerts` and `stop_board`; "may be disruptive" in
    `check_journey_disruptions`).
  - **Two feeds, two gates.** Metro (`tmb-alerts-metro`) and bus (`tmb-alerts-bus`) are separate
    feeds, each with its own fetch, failure and 90% resolution gate. Answers consult only the feeds
    whose scopes cover their stops and lines (`relevantAlertFeeds`), and an operator row is
    "live" only if every feed consulted is ("partial-live" otherwise, with each feed's status).
  - Measured on 2026-12-12 (re-measured after the serving-line check was added) on ONE distinct
    dataset per network (the captures of each network were byte-identical, or differed only in TMB's
    `version` field): metro alerts passed the 90% gate → live; bus alerts did not →
    `scheduled-only` `low-resolution-rate` (an earlier, higher bus figure had counted same-code
    `AMB_` stops the alert's line does not serve). Unresolved bus references are of four kinds: no
    stop given (code `0`), provisional detour stops with address-style names not in the static data,
    codes in no namespace of the ATM GTFS, and same-code `AMB_` stops the line does not serve. All
    are kept as unlocated on their line. The counts, the captures and the alert/stop pairings are
    maintainer-only: TMB's terms limit reuse of its data to the registered application
    ([data-licensing.md](data-licensing.md)). A deployer with a key can re-measure:
    `npm run verify:tmb`, then `npx tsx scripts/measure-tmb-alerts.ts`.
- **Not covered:** no trip-level join (nothing in the overlay). TMB publishes no GTFS-RT, so journey
  legs on TMB stay scheduled-only.

### TRAM (`tram`), Sagalés (`sagales`)
- TRAM: a documented Open Data API exists (opendata.tram.cat; registration, OAuth2) but is not
  integrated: unverified with real authenticated responses, and shared use of one registration is
  unconfirmed ([tram-access-request.md](tram-access-request.md)). The `unverified` adapter never makes a request and always returns `no-data`
  `endpoint-unverified` (saying so when `ATM_OPEN_DATA_TOKEN` is unset).
- Sagalés (`SAG_` routes): no real-time source found; `no-data` `operator-has-no-realtime`. Other
  Sagalés-branded agencies in the ATM bundle (`BGE_`, `CIN_`, `COS_`, `FYT_`, `OSO_`, some `GEN_`)
  are not attributed to this operator.

## Measured coverage (live, against the real store)

Measured 2026-12-11 21:14–21:20 UTC (22:14–22:20 local, Friday evening). Four live snapshots, 2 min apart.
Static store version `779af5972b3d`; static feed hashes atm `a0565b0e…`, renfe-cercanias
`3e07a745…`. Source: `src/regions/catalonia.coverage-baseline.json`.

| Operator | Snapshots | Trips resolved | Stops resolved | Stop-time updates matched | Alert selectors resolved | Live share of running service |
|---|---|---|---|---|---|---|
| Rodalies | 4 | 239/239 (100%) | 204/204 (100%) | 306/306 (100%) | 1248/1248 (100%) | **158/327 (48.3%)**: rail 158/191 (82.7%), rail-replacement buses 0/136 (0%) |
| FGC | 4 | 142/142 (100%) | 538/538 (100%) | 1295/1295 (100%) | 1328/1328 (100%) | **102/123 (82.9%)**: route_type 1 (urban lines) 24/24, rail (type 2) 78/97 (80.4%), funicular (type 7) 0/2 |
| AMB (2026-12-12) | verified trip-level | resolved (rates not published¹) | resolved | matched | resolved, but the feed was stale¹ | live trip updates on buses (route_type 3); share not published |
| TMB (2026-12-12) | verified stop-level | — | — | — | metro passed the 90% gate (live); bus below it (counts maintainer-only) | 0: no trip-level live data. Bus and metro arrivals are stop-level and need a key; verified against real responses (one bus stop, one metro station) |
| TRAM | 0 | unverified | — | — | — | 0: TRAM Open Data API not yet verified with registered credentials; shared use unconfirmed |
| Sagalés | 0 | no-realtime | — | — | — | 0: no real-time source found |

¹ AMB results are given as outcomes only: AMB's real-time data is not republished here as
observations (counts, rates, delays or feed times; see [data-licensing.md](data-licensing.md)).
AMB was checked separately on 2026-12-12, four snapshots 2 min apart, against static feeds identical
to the ones above. Trip updates resolved to timetable trips. The alerts feed was older than the
900 s freshness limit in every snapshot, so alerts were `scheduled-only` (`stale-feed`). A trip that
does not resolve (for example a line absent from the static bundle) has no live information; it is
never guessed. AMB delays are derived from predicted times and the timetable and were not checked
against ground truth.

How the numbers were measured:
- **Denominators:**
  - Stops are distinct RT stop ids per snapshot, summed over the four snapshots.
  - Alert selectors are in-scope informed entities.
  - Live share counts static trips whose first departure ≤ the feed timestamp ≤ their last arrival,
    on an active service date. They count as covered when a TripUpdate resolved to that trip and
    date. Canceled trips count as having an update.
- **Excluded from scope, not failures:** per Rodalies snapshot, 235–244 of the TripUpdates in the
  national Renfe feed were outside Catalonia.
- **Feed freshness at fetch:**
  - Renfe headers were 12–19 s old.
  - FGC headers were 74–80 s old, consistent with FGC's ~2 min regeneration.
- **Live smoke** (same session, `npm run smoke:live`): all 6 Renfe/FGC feeds OK. On 2026-12-12 AMB
  TripUpdates were OK; AMB alerts failed the freshness check (threshold 900 s).
- **Evening snapshot:** the live-share figure depends on the time of day. The R3 line ran
  rail-replacement buses (route_type 3) on this date, which explains the bus share.


## What the numbers do and don't support

**Supported:**
- "Live delays and cancellations shown for Rodalies/FGC are matched to the correct timetable
  trip." The join is exact and measured at 100%. Anything unmatched is `null` and counted, never
  guessed.
- "FGC delays are computed by us from FGC's predicted times and the timetable." They are
  labelled `derived-from-schedule`.
- "If the static and RT feeds fall out of sync, we say so." This is the runtime guard described
  above.

**Not supported:**
- **"No update means on time."** A large share of running Rodalies service has no TripUpdate at
  all. This includes every rail-replacement bus, and some rail trips too. For FGC, a minority of
  running trips has none. An absent trip is always reported as *no live information*, and the
  overlay leaves it out.
- **"Live coverage of the whole network."** TRAM and Sagalés have no public live source. TMB bus
  and metro arrivals are stop-level only and need the operator's own key. TMB metro alerts are live;
  TMB bus alerts are not used as live while fewer than 90% of their references match the static data. See
  [realtime-sources.md](realtime-sources.md).
- **"Current AMB alerts."** The AMB alerts feed was found stale when checked; alerts are reported
  `scheduled-only` while older than 900 s.
- **Precise platforms.** `platformHint` is informal.
- **Live data for Rodalies rail-replacement buses.** Renfe publishes none.

## Follow-up (open): alert selectors that also name a trip

Not part of the six closed review findings (H1–H3, M1–M5); recorded on 2026-12-12 during the post-fix
verification. Since the M4 fix, a selector that names a line **and** a stop matches only that line at
that stop (`matchEntity` in `src/stops/alerts.ts`, `matchAlerts` in `src/disruption/check.ts`). Two
narrower cases remain:

1. **The trip is ignored when a line and a stop are also named.** GTFS-RT selector fields are AND-ed,
   so "trip T, line L, stop S" means *that trip* at S. Today it matches *any* trip of L at S. Every one
   of the 332 FGC alert selectors in the recorded snapshot (maintainer-only, `fgc_alerts_20261211T204519Z.pb`) has this
   form. Effect: an FGC per-trip notice can be shown for another trip of the same line at the same stop,
   so the error is extra notices, never missing ones. Before M4 these matched on the stop alone, so this
   is narrower than before, not a regression.
2. **A line that does not resolve leaves a stop-wide selector.** If a selector names a line that is not
   in the timetable data but a stop that is, it keeps only the stop and matches every line there. This
   was not seen in any recorded snapshot checked on 2026-12-12 (Renfe, FGC, AMB, all TMB captures),
   so it is a latent gap, not an observed one.

Suggested fix (not implemented): when `tripId` is set, also require it to match (or to be in the board's
or journey's trips); when a selector named a line that did not resolve, do not widen it to the stop
(treat it like an unlocated stop on an unknown line). Add regression tests (synthetic selectors of that form in the public suite; the FGC snapshot in the maintainer suite).
