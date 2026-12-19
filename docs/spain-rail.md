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
    `radius_km`, and `limit` (≤ 100). `cancelled_only` lists instead the trains the live feeds
    report cancelled (with their departure time; combine with `product`, not with delay or
    position filters). Every list gives the age of its oldest live feed (`feedAgeSeconds`).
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
| The LD vehicle-positions header is 1 h behind (3,602–3,616 s in 6 samples; re-checked 2026-12-17 09:15Z: 3,601 s behind the trip-updates header). Renfe's, not Vialo's: the file's own HTTP `Last-Modified` (Renfe's web server) equals the trip-updates header and the positions header + 3,600 s, ± 2 s, at 23:04Z, 07:31Z and 09:15Z | `renfe-ld` adapter: when no entity has its own timestamp and the lag is +3600/+7200 s ± 120 s, the header is moved forward and the answer says so (`corrections`). Any other lag is left as is, so a really stale feed stays stale. |
| No per-vehicle timestamps (LD) | Freshness comes from the corrected header; positions older than 300 s are `stale`. |
| LD trip-update `arrival.time` is unreliable (about an hour off) | Published times are dropped and delays kept (the stop's own delay, else the trip's). Estimates = timetable + delay, labelled LIVE ESTIMATE. |
| Repeated entity ids (coupled portions, segment variants) | Identical repeats are dropped and counted. Distinct positions sharing an id are all kept ("several positions for this train"). |
| Segment variants (one train, several trip_ids) | A train is **number + service day**. Variants that share a stop at the same time are one run; the longest is the main one. |
| `currentStatus` is unreliable | Not used. The next stop comes from the timetable + delay, or from a later stop named by a fresh report. |
| Stale updates after a train has finished | Shown as `finished` with a `leftover` note; the position is `stale`, never current. |
| A Cercanías train reports a position before departure (waiting at its origin) | State `not-started`, position `reported`, note "before the scheduled departure". |
| Cercanías train numbers repeat across one-day service ids | Only the active service of the day matches. Train numbers come from the trip id (`tripShortNamePattern`). |
| No LD alerts feed (`alerts_LD.pb` answers 404; still 404 on 2026-12-17 09:15Z) | Only Cercanías alerts are attached. |
| LD trip ids carry no service day; at night, bare cancellations of this morning's trains are as close to tomorrow's run (20 of 81 entries at 22:28Z) | Those entries are left out (`start-date-ambiguous`) and not counted against the 90 % match gate, which used to turn every LD delay off at night. Unknown trip ids still count. |
| The national Cercanías file sometimes leaves a núcleo out for a minute (Madrid: 141, 82, 81, 73, 125, 127, 126, 71 entities, one sample a minute, 22:30–22:37Z) | An empty answer right after one with entries keeps the earlier snapshot, with its own timestamp, until it is `staleAfterSeconds` old (`gap:` in `corrections`). |
| A stalled LD positions file would look like the 1 h header offset; one stalled for 1 h looks like the 2 h offset even next to a current trip-updates header, and a new serverless instance has no history | The header is not moved when it has not advanced for longer than `staleAfterSeconds`, disagrees with the LD trip-updates header fetched within 2 min, or is not within 120 s of the file's HTTP `Last-Modified` (checked on every fetch, so a cold instance is covered too). |
| One trip as both a bare cancellation and an update with delay + skipped stops (AV/LD: 18035, 71852) | The update wins, in either order (overlay, boards, `train_status`). |
| Just after midnight a Cercanías train still on yesterday's run is named by the new day's trip and published with a delay of about −1 day (−86,100 s for a train 5 min late, 2050J22132C1, 00:04 on 2026-12-17) | A delay within 6 h of ±1 day moves the update to the other service day and keeps the remainder (`delay-day-shifted`); the position of that trip id goes to the same run. |
| LD trip ids (number + variant digit + calendar-period start, `0019212026-12-16`) are renamed in every daily file: 0 of the 220 live ids of 2026-12-17 07:31Z are in the 2026-12-16 file, 220 in the 2026-12-17 one | An id not in the store is matched to the same number + variant on its service day while the store's LD file is at most 48 h old (`datedTripId`, counted as `trip-matched-by-train-number`); older, LD live data is `static-feed-expired`. See "Daily rebuild" below. |
| One train, two feeds, opposite answers: the LD feed cancels Regional 71874 Bilbao la Concordia → Santander (a bare `CANCELED` entity, no timestamp, no stops, in every LD sample from 17:40Z to 22:43Z), while the Cercanías feed has its C5 twin (Bilbao → Karrantza, same times) on time (`delay 0`, one stop update) and a fresh position of unit 71874 (17:40:07Z, `INCOMING_AT` its origin 26 min before departure). The only such pair of the 17 in the recording | Neither is picked: nothing says which section is cancelled, a bare cancellation cannot be dated or checked, and "on time at stop 2" before departure is the Cercanías feed's default. Every tool says the cancellation is unclear, with timetable times and no live time: `train_status` (`delayConflict.reason` `cancel-conflict`, NO LIVE DATA), `stop_board` (`cancellation-conflict`, SIN DATOS EN TIEMPO REAL), `plan_journey` and `check_journey_disruptions` (`live-delay-contradicted` with that explanation). Either direction (the cancelled copy or the running one kept as the train's view). |
| The LD file's RL4 regionals (routes `7840078700VRR` / `7870078400VRR`: trains 15620, 15628 Lleida → Terrassa and 15635 Terrassa → Lleida in the 2026-12-16/17 files) take no passengers at Terrassa Estació del Nord or Sant Vicenç de Castellet (`pickup_type` and `drop_off_type` 1); Manresa is set-down only towards Terrassa and pick-up only towards Lleida | Kept as published. Checked 2026-12-17 against Rodalies de Catalunya's published RL3/RL4 timetable (`rodalies.gencat.cat/web/.content/02_Horaris/horaris/RL3RL4.pdf`, "2026 v.1", dated 06/07/2026, SHA-256 9128943c…): every RL4 train starts or ends at Manresa, and Terrassa – Sant Vicenç de Castellet – Manresa is shown as a separate R4 connection (and a bus for the first one), with no RL4 times at those two stations. Riders change at Manresa, as Vialo answers. That timetable's train numbers (335xx) and times differ from the December file's, so it confirms the pattern, not each train; no override was added. |
| Stop-level cancellations (`SKIPPED` stop updates: 15 at 22:28Z, both feeds) | `train_status` flags the stops (`skipped`), gives them no estimate and never names one as the next stop. |
| An update still predicting a stop long passed, or a fresh position behind timetable + delay ("on time at stop 2" repeated) | Past 15 min the delay is not used (`delayConflict`, NO LIVE DATA, no estimate); with a fresh position, "at least N min late if the position is right". A position behind a delay observed further along (twin) is marked stale instead. 9 of 656 trains at 17:40Z, 4 of ~170 at 22:28Z. |

Position classes in the tools:
- **reported:** "Reported position by Renfe", never "GPS".
- **estimated:** LIVE ESTIMATE (timetable + current delay, interpolated between stations).
- **stale:** old, or reported after arrival.

Labels keep the usual semantics: LIVE / LIVE ESTIMATE / SCHEDULED / NO LIVE DATA, in es/ca/en.

## Real-time coverage

Measured on Renfe's public feeds (`gtfsrt.renfe.com`, no key) on 2026-12-16: the recorded snapshot
(17:40:13Z, `test/fixtures/spain-rail/rt`) and live samples from 22:28Z to 23:04Z (one a minute
22:28–22:37Z, then every few minutes; 23:04Z is 00:04 in Madrid), matched against the national store built from Renfe's
2026-12-16 files. Counts are entities in one snapshot (17:40Z / 22:28Z).

### What each feed carries

| | AV/LD/MD (`*_LD.pb`) | Cercanías, every núcleo (`trip_updates.pb`, `vehicle_positions.pb`) |
|---|---|---|
| Header age at fetch | trip updates 4–15 s; positions 3,604–3,616 s (the known 1 h offset, corrected) | 6–17 s |
| Trip updates | one per train: `delay` (trip level) + exactly one stop update (`arrival.delay`, `arrival.time`, `stop_id`; no `stop_sequence`, no `start_date`, no timestamp). `arrival.time` is unreliable and dropped. 264 / 82 entities | one per train: `delay` + one stop update (`arrival.delay`, `arrival.time`, `stop_id`) + `vehicle.wheelchair_accessible`; no `start_date`. 508 / 153 |
| Delays | trip level, applied to every stop (estimates = timetable + delay, LIVE ESTIMATE) | same |
| Cancellations | trip: bare `CANCELED` entities, 36 of 82 at 22:28Z (many from earlier that day); stop: `SKIPPED` updates (5 trains at 17:40Z) | trip: `CANCELED` (24 / 3); stop: `SKIPPED` (6 / 2 trains; 15 stop updates at 22:28Z) |
| Vehicle positions | 217 / 44; `vehicle.id` = `label` = train number; `stop_id` on most; `current_status`; **no per-vehicle timestamp** | 490 / 151; `vehicle.id` = train number, `label` = `<line>-<number>[-PLATF.(n)]`; per-vehicle `timestamp` (within 3 s of the header); `stop_id` always |
| Platforms | none | no standard field; an informal `PLATF.(n)` in the position label (265 of 490 / 77 of 151) |
| Alerts | none (`alerts_LD.pb`: 404) | `alerts.pb`: 67 / 54 alerts, header 2–19 s old at every fetch (rewritten about once a minute). Spanish description only (some include Basque in the same text), no header text, cause and effect always UNKNOWN, every alert has an `active_period` start and no end (oldest start 2025-06-09). Selectors: route (338) and stop (26) at 22:28Z; one trip selector (a replacement bus) at 17:40Z. The content is maintained: 12 alerts about that day's incidents were removed between 17:40Z and 22:28Z; none changed between consecutive minutes. Every route selector resolves on the full store. |

### Freshness rules (what is called live)

- **Trip updates and positions:** live while the header is at most `staleAfterSeconds` old (180 s;
  the files are rewritten every 15–60 s) and at least 90 % of trips match the timetable (entries
  whose service day cannot be told are left out of that count). Positions older than 300 s are
  `stale`. LD positions: header corrected by the whole-hour offset, never when it has stalled or
  the file's `Last-Modified` does not agree.
- **Alerts:** live while the header is at most 600 s old (about ten times the observed rewrite
  interval) and at least 90 % of selectors resolve. On the recorded snapshot the header was 19 s
  old and every selector resolves (the fixture now holds the routes the alerts name), so its alerts
  are live at the fetch time and stale 10 min later (`test/spain-rail/realtime-coverage.test.ts`).
  Earlier answers called them "from a snapshot that is not current": the snapshot was current; the
  fixture lacked the routes, so the reason was `low-resolution-rate`, not `stale-feed`. `stop_board`
  still uses that wording for every non-live alert feed, including a current one with unresolved
  selectors; a reason-specific wording is pending (it changes text the maintainer suite asserts).
- **Never live:** OUIGO, ALSA, iryo (no open feed); AV/LD alerts (no feed).

### Matrix

Trains in one snapshot that join the timetable, 17:40Z / 22:28Z. Every matched trip update carried
a delay, so "live departures" (boards, `train_status` estimates = timetable + delay) and "delays"
have the same coverage. Freshness: the rules above for every row.

| Operator · product / núcleo | Trains with a live delay | Cancellations | Positions | Platforms | Alerts |
|---|---|---|---|---|---|
| renfe-ld · AVE (incl. AVE Internacional) | 59 / 7 | trip 2 / 2 | 55 / 5 | – | – |
| renfe-ld · Avlo | 7 / 4 | – | 7 / 4 | – | – |
| renfe-ld · Avant | 15 / 2 | trip 2 / 3 | 14 / 2 | – | – |
| renfe-ld · Alvia | 30 / 9 | – | 30 / 9 | – | – |
| renfe-ld · Euromed | 6 / 2 | – | 6 / 2 | – | – |
| renfe-ld · Intercity | 12 / 0 | trip 1 / 1 | 12 / 0 | – | – |
| renfe-ld · Media Distancia | 56 / 12 | trip 14 / 8; skipped stops 4 / 0 trains | 56 / 12 | – | – |
| renfe-ld · Media Distancia (ancho métrico) | 6 / 0 | trip 6 / 6; skipped 1 / 0 | 6 / 0 | – | – |
| renfe-ld · Regional (incl. VRM/VRN routes) | 17 / 5 | trip 9 / 12 | 17 / 5 | – | – |
| renfe-ld · Regional Exprés | 21 / 5 | trip 4 / 4 | 21 / 5 | – | – |
| renfe-rodalies · 51 Rodalies de Catalunya | 132 / 33 | trip 16 / 2; skipped 5 / 1 | 148 / 34 | 30 / 9 (label) | yes (169 route selectors) |
| renfe-cercanias-madrid · 10 Madrid | 131 / 60 (missing in some minutes) | trip 4 / 1; skipped 0 / 1 | 131 / 60 | 107 / 45 (label) | yes |
| renfe-cercanias · 20 Asturias | 37 / 12 | – | 37 / 12 | 33 / 8 (label) | none seen |
| renfe-cercanias · 30 Sevilla | 14 / 9 | trip 1 / 0 | 15 / 9 | 5 / 5 (label) | yes |
| renfe-cercanias · 31 Cádiz | 12 / 3 | – | 12 / 3 | 12 / 3 (label) | none seen |
| renfe-cercanias · 32 Málaga | 8 / 4 | – | 8 / 4 | 4 / 2 (label) | yes |
| renfe-cercanias · 40 València | 37 / 7 | trip 1 / 0 | 38 / 7 | 14 / 1 (label) | yes |
| renfe-cercanias · 41 Murcia/Alicante | 7 / 3 | trip 2 / 0 | 7 / 3 | 6 / 1 (label) | yes |
| renfe-cercanias · 45 Cartagena, 46 Ferrol, 47 León | 13 / 0 | – | 13 / 0 | 8 / 0 (label) | none seen |
| renfe-cercanias · 60 Bilbao | 38 / 12 | – | 38 / 12 | 24 / 2 (label) | yes |
| renfe-cercanias · 61 San Sebastián | 11 / 2 | – | 11 / 2 | 4 / 1 (label) | yes |
| renfe-cercanias · 62 Santander | 28 / 5 | – | 28 / 5 | 15 / 0 (label) | none seen |
| renfe-cercanias · 70 Zaragoza | 3 / 0 | skipped 1 / 0 | 3 / 0 | 3 / 0 (label) | none seen |

"none seen": no route selector for that núcleo in either snapshot (stop-only alerts may still name
its stations). Last observed header timestamps (fetch at 23:04:06Z): AV/LD trip updates 23:03:56Z, LD positions
22:03:56Z raw (the 1 h offset), Cercanías trip updates and positions 23:03:51Z, alerts 23:03:53Z. At that
fetch (00:04 in Madrid) the Cercanías file held only 2 trains (Asturias), the LD file 33 entries.

### Limitations

- A delay is one number per train, applied to all its stops: no per-stop predictions, and LD
  `arrival.time` values are not used. An update that has not followed the train, or a fresh
  position contradicting it by more than 15 min, is not used at all.
- The LD feed gives no service day: at night, entries for trains that also run tomorrow cannot be
  placed and are left out (mostly cancellations of trains that ran that morning).
- Platforms: only the informal Cercanías label (not shown by `train_status`); nothing for AV/LD/MD.
- Alerts: Cercanías only, untyped, Spanish, no end times; they are valid as long as Renfe keeps
  them in the feed.
- A núcleo missing from one snapshot is bridged for at most 180 s; longer, it reads as no live data.
- One day of measurements (one daytime snapshot, about an hour of night samples): the counts are
  observations, not guarantees.

### Daily rebuild (Renfe AV/LD trip ids)

Measured on 2026-12-16/17 with Renfe's files of both days (`google_transit.zip`, Last-Modified
2026-12-17 00:08:49Z, 01:08 in Madrid; the zip entries of the 16th's file are dated 01:09) and the recorded
live samples:

- **What changes.** The LD file starts each train's first calendar period on the day before it is
  published, and the period start is part of the trip id. Of the trips running on the 17th, 33 of ~1,600
  keep their id from one file to the next; the rest are renamed (`0019012026-12-16` → `0019012026-12-17`).
  The Cercanías file does not do this: its ids carry one-day service ids (518 of 518 live ids of 12-17
  07:31Z match the 16th's file).
- **When matching breaks.** The live feed names trips by the file Renfe currently publishes. At 00:04 in
  Madrid on the 17th the 33 trains still running from the 16th used the 16th's ids (33 of 33 in that file,
  0 in the 17th's); at 08:31 every id was the 17th's (220 of 220; 0 in the 16th's file). The switch is
  between those times, most likely with the new file at about 01:08. A store built on day D from D's file
  therefore matches by id from about 01:08 on D to about 01:08 on D+1, after-midnight trips included; a store
  built between 00:00 and 01:08 gets the previous day's file and is behind at once.
- **Without a rebuild.** Matched by train number + variant on the service day, the 16th's file finds every
  one of the 220 live trains of 12-17 08:31; 218 have the same stops and times as in the 17th's file. Over
  the whole day 1,567 of 1,580 trips are unchanged; 8 have new times and 1 new stops (02073 starts at 07:30
  instead of 07:00 and gains two stops). For those few the live delay is applied to the old timetable, so the
  fallback is limited to a store file at most 48 h old: one missed daily rebuild keeps LD live data, a second
  one turns it off with "timetable out of date, live data cannot be matched" (`static-feed-expired`) instead
  of matching more and more changed trains. An update naming a stop the matched trip does not call at cannot
  be used to detect the change: Renfe copies each update to every variant of a train, so about 10 % already
  name a stop their own trip skips (24 of 233 on 2026-12-16).
- **When Renfe publishes.** The AV/LD file's HTTP Last-Modified was 00:08:49Z on 2026-12-17 and 00:12:31Z on
  2026-12-19 (01:08 and 01:12 in Madrid). The Cercanías file is not daily: on 2026-12-19 at 08:49Z it was still
  the one of 2026-12-18 03:25Z. Its trip ids do not change between files, so only the AV/LD file sets the time.

#### Daily rebuild: prepared, not scheduled

Target, decided 2026-12-19: the national Preview, Git branch `preview/spain` of the Vercel project `vialo`.
Production stays Catalonia-only: its refresh (`refresh-data.yml`, 03:17 UTC, hook `VERCEL_DEPLOY_HOOK_URL`) is
unchanged and never builds spain. Nothing below is enabled: no schedule, hook, secret, variable or Vercel setting was
added.

| Piece | What it does | To enable (owner's approval) |
|---|---|---|
| `.github/workflows/refresh-spain.yml` | Reads the AV/LD file's Last-Modified. When it falls on today's date in Madrid, it calls the `preview/spain` deploy hook; otherwise it checks again every 10 min, 4 times in all, then fails without rebuilding. At most one rebuild a day: runs never overlap (`concurrency`), and a run is skipped when another successful run started on the same Madrid day (a manual run with `force` overrides). A hook equal to Production's or Madrid's is refused. | 1. The deploy hook and the secret `VERCEL_SPAIN_DEPLOY_HOOK_URL` (below). 2. The workflow file on `main`, because GitHub runs schedules and "Run workflow" only from the default branch. 3. The schedule written in its header (`35 0 * * *`). |
| `.github/workflows/monitor.yml` | With `VIALO_SPAIN_HEALTH_URL` set: the spain `/health` must report region `spain`, `ok`, a store at most 30 h old, and a `renfe-ld` file dated within 30 h. The Preview is protected (Vercel Authentication answers 302), so the check sends `x-vercel-protection-bypass` from the secret `VERCEL_AUTOMATION_BYPASS_SECRET`, to that URL only. | The variable, and the bypass secret (separate approval, see below). Also on `main`. |
| The build (`scripts/vercel-build.sh`) | Unchanged. A hook build of `preview/spain` uses that branch's Preview variables (`TRANSIT_MCP_REGION=spain`, `NAP_API_KEY`). A failed download or ingest fails the build, and the previous Preview deployment keeps serving. | — |

Why these times:

- **Cron at 00:35 UTC.** GitHub's cron runs in UTC, so one fixed time is after 01:10 in Madrid all year: 01:35 in winter, 02:35 in summer. GitHub may start a scheduled run late, which only makes it later.
- **Last-Modified check.** It guards the days Renfe publishes late: a rebuild before today's file would take yesterday's ids.
- **30 h in the monitor.** A missed rebuild is flagged on the same day, while the 48 h train-number fallback still keeps LD live data working.

Operational requirements:

1. **Deploy hook.** Vercel project `vialo` > Settings > Git > Deploy Hooks: name `spain-preview-daily`, Git branch `preview/spain`. Store its URL as the repository secret `VERCEL_SPAIN_DEPLOY_HOOK_URL` (GitHub > Settings > Secrets and variables > Actions). The URL needs no other credential: anyone holding it can start `preview/spain` builds (never Production), so keep it only in that secret. If it leaks, delete the hook and create a new one.
2. **NAP key.** Nothing to add: `NAP_API_KEY` is a Sensitive Preview variable scoped to `preview/spain`, and only the build's ingest reads it (ALSA and OUIGO downloads). It is not added to Production. GitHub Actions never sees it.
3. **One rebuild a day.** `refresh-spain.yml` is the only scheduled trigger of `preview/spain`. Pushes to `preview/spain` also build it (Vercel's Git integration), as they do today.
4. **GitHub Actions must run.** Since 2026-12-18 every job fails to start because of the account's Actions billing or spending limit. GitHub also pauses schedules in repositories with no activity for 60 days.
5. **Cost.** One build a day: about 5 min (307 s on 2026-12-19), store 1,001 MB. Builds are not Active CPU, so the 4 CPU-hours of Hobby are untouched. A waiting run uses at most about 35 Actions minutes; a normal one about 1 minute.
6. **Failure handling.** A failed run or build leaves the previous Preview deployment serving. Each consequence is reported, never hidden:
   - from 24 h: LD live data matched by train number (flagged `timetableFromPreviousFile` once #52 is merged);
   - after 48 h: `static-feed-expired`;
   - after 72 h: `/health` reports `degraded` (`TRANSIT_MCP_STORE_MAX_AGE_HOURS`).
   - The fix is to run the workflow by hand once Renfe's file is out (with `force` if a run already requested one that day).
7. **Timetable span.** The LD file is dense for about 5 weeks and the Cercanías file covers about 4 weeks, so a rebuild that fails for weeks also runs out of timetable. That is reported per operator (`static-feed-expired`).

Protection bypass (monitor only, not created): Vercel's Protection Bypass for Automation is a project-level secret
(each one has a note and can be revoked on its own). Sent as the `x-vercel-protection-bypass` header, it opens every protected deployment of `vialo`: all Preview branches
and every path, `/mcp` included, not only `/health`. Vercel cannot scope it to a branch or a path. Held as a GitHub
secret it is masked in logs and sent only in the header (never the query-string form, which ends up in logs). It can
be revoked or regenerated in Vercel > Settings > Deployment Protection at any time. Without it, the spain monitor
cannot read the Preview and `VIALO_SPAIN_HEALTH_URL` should stay unset.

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
- Ex-FEVE metre-gauge lines are in the two Renfe files (regional trains as `VRFV` in AV/LD/MD, the Cercanías lines in
  their núcleos), with Renfe's live data: no separate source is needed (docs/operators/national-coverage.md,
  2026-12-17). Tourist trains are not covered.
