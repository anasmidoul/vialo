# Live stops & location — `src/stops/`

Pure functions over `StaticStore` + `RealtimeService` + `RegionConfig` (`deps = { store, realtime, region }`).
Results are plain JSON with a natural-language `summary`. No MCP code here.

| Function | Answers |
|---|---|
| `resolveStop(deps, { query, operatorId? })` | stop id (bare id + operator gets the prefix) → stop code → name. Platforms grouped under stations. `resolved` / `ambiguous` (candidates, never auto-picked) / `not-found` (unknown numeric codes are never guessed). |
| `linesAtStop(deps, { stopId, now? })` | Routes at the stop and its platforms: short/long name, mode (route_type), operator, destinations per direction (headsign, else the trip's last stop). |
| `stopBoard(deps, { stopId, now, windowMinutes=60, limit=20 })` | "When is the next …?" Scheduled departures + live overlay, alerts, per-operator coverage, provenance. |
| `nearby(deps, { lat, lon, radiusM=500, limit=10, consent })` | "What is closest to me?" Stations nearest first, walking minutes (planner walk speed × detour), lines, next 3 departures. |
| `alertsNear(deps, { lat, lon, radiusM=800, consent })`, `alertsForStop(deps, { stopId })` | "Is there a disruption near me?" Per operator: live alerts with provenance, or `no-data` + reason. |

## Row status (stopBoard)
- `live`: TripUpdate for this trip **at this stop**. Live time = published departure time, else scheduled departure + (departure delay ?? arrival delay).
  Arrival-only predictions (Renfe) carry `reasonCode: "arrival-prediction-applied"` and the summary says "live from arrival prediction".
  An update without `stop_sequence` is used only if the trip visits the stop once (loops such as Portbou are skipped).
  The query window is measured from the service-day anchor (noon − 12 h), as departure times are, so DST days line up.
- `live-propagated`: delay reported at an earlier stop (or trip-level delay) carried forward; `statusReason` starts "Estimate:".
  Not when that earlier stop's predicted time is more than 5 min past (`CARRIED_UPDATE_MAX_AGE_SECONDS`): the row is
  `scheduled-only` with `carried-update-outdated` (SIN DATOS EN TIEMPO REAL), and the trip-level delay of the same report is not
  used either. Renfe names a train's next stop (24 of 383 timed updates up to 2 min past, none 2–5 min past), so a few
  minutes past is normal (dwell, 15–60 s refresh, feeds accepted up to 3 min old); Renfe kept "delay 0 at stop 2" for
  Rodalies trains 6–21 min after that stop's time (2026-12-16), while none of 1,479 Madrid Cercanías updates named a stop
  more than 5 min past. Only trip updates without their own `timestamp` are checked (Renfe and AMB send none); a
  timestamped one has passed the per-trip `trip-update-stale` check. An update whose time cannot be worked out is
  carried forward as before. Such a row says "last live update is outdated" on its own line. When the outdated update
  reported a delay, the row stays listed after its timetable time until timetable + that delay, shown as "scheduled HH:MM
  (passed)" with "it may still be running late"; the old delay decides only how long the row is listed and is never shown
  as a time or a delay (`liveTime` and `delaySeconds` stay null, and it is never the "Next live" answer).
  The rule lives in `src/realtime/carry.ts` and the journey tools apply it too: the overlay marks such an update `outdated`,
  it is not carried to later stops, and a `plan_journey` / `check_journey_disruptions` leg whose only live information it is
  stays on its timetable times, `scheduled-only` with reason `carried-update-outdated` (never live, never on time, no
  predicted time for a transfer verdict).
- `canceled` (trip CANCELED/DELETED), `canceled-at-this-stop` (stop SKIPPED).
- `scheduled-only` + `reasonCode`: `no-update-for-trip` (cites the measured live share for the route type), `update-for-later-stops-only`, `carried-update-outdated`,
  the snapshot's reason when the feed is not live (`stale-feed`, `low-resolution-rate`, `fetch-failed`, `offline`…), `missing-credentials`,
  `live-listed-separately` (only when THIS line has a live stop-level prediction at THIS platform), `no-matching-live-predictions`
  (the platform was asked; no prediction for this line), `live-not-requested` (at most 3 platform codes are asked per board; codes no
  feed covers — a station's own code, entrances — never take a slot), `unverified-source-shape`, `operator-has-no-realtime`.
- Coverage (tested): an operator / the board is `live` only when EVERY row is a live prediction or a live cancellation; a separate
  stop-level live list never makes scheduled rows live (`scheduled-only` + `partial-live`). The overall `coverage` of any answer is
  `live` only when every operator is live (`coverageReason: "partial-live"` when some are). Alert feeds that are not live are named in
  the summary ("no alert listed here does not mean there are none").
- Invariant (tested): `liveTime != null` iff `live`/`live-propagated`; `delaySeconds` is never defaulted.
- Interpolated store times: `scheduledLabel = "scheduled (estimated between timetable points)"`.
- Stop-code operators (TMB iBus): predictions go to `liveArrivals`, kept only if the code resolves to this stop **and** the line serves it.
- A 30-min look-back keeps delayed trains scheduled before `now`. Rows ending at this stop (arrivals only) are left out.
- Calls where the timetable says nobody can board (GTFS `pickup_type` 1, e.g. an express that only sets down in the city) are left
  out of boards and `nearby`, and journeys never board there nor get off where `drop_off_type` is 1; riding through is fine.
  A trip whose values would let nobody ride at all is a feed error and stays a normal trip. When another publisher of the same
  pole lists that bus without the limit (the Generalitat's copies), the board and `nearby` leave its copy out too; journeys still trust the
  copy. `towards` a stop where the bus lets nobody off still finds it when riders can get off within a minute's walk of there.
- Repeated trips (tested): a trip the timetable publishes again under another trip id, with the same stops and times for the whole
  trip, is one row (626 such copies in the ATM feed, 474 of them on Figueres L2). A live feed names one copy only, so the most live
  copy is kept, whichever it is; when that copy has already left (live time past), no copy is listed. Trips that share only the
  departure here (route variants with other times later on, another destination) stay separate rows.
  Exception, per feed (`runsPublishedPerRoute`, set for ATM only): ATM publishes Figueres L1/L2/L3 runs on the normal route and
  on a provisional diversion (stops "PROVISIONAL …"), same service, start and end; there trips with the same first stop and
  departure and the same last stop are one row (125 more rows merged on 2026-12-19, Madrid unchanged).
  A run a timetable lists on two service days is one row too: AMB lists the night's first Aerobús both as the last trip of a day
  (A1 24:35, A2 24:30) and as the first of the next (00:35, 00:30). Trips are compared by their start as a time of day and
  their times from it, so with the same absolute time here they match across service days (6 rows on Monday 00:05, Madrid
  unchanged). Two buses of a loop line at a stop at once, one on each of its two calls, start at different times and stay two rows. Each row is compared with every row kept for its departure, not only the last one. Not merged:
  the boundary pairs one minute apart around 18 and 25 December (24:35 and 00:34), which have different times.

## Coverage
Conservative at every level. An operator is `live` on a board only when **every** row is a live prediction or a live
cancellation; a row that only points at a separate stop-level live list is still scheduled. Estimates (`live-propagated`),
scheduled rows or a stop-level live list next to scheduled rows give `scheduled-only` with `reason: "partial-live"` and
per-status `counts`. Overall `coverage` is `live` only when every operator is live (an operator with no data makes it
`scheduled-only`, `coverageReason: "partial-live"`). `nearby` merges stations the same way. Rows keep their own status.
`realtimeProvenance` lists every snapshot consulted; `staticProvenance` = `store.provenance()`.

## Caveats in the text
- **Expired timetable:** `stopBoard`, `linesAtStop` and `nearby` call `expiredTimetables`/`describeExpired` (`src/store/horizon.ts`)
  for the operators at the stop or in the area. The sentence goes into `notes` and opens the `summary`, so "no departures" is never
  the only message when the loaded timetable ends before the requested date.
- **Nearly empty days:** the store records, for each operator that runs at the ingest, the dates with under a tenth of the trips
  usual on that weekday (`thin_service`, `src/store/gaps.ts`; line by line in feeds with `reportTimetableGaps`). Boards, `nearby`
  and journeys then say that the published timetable has little or no service that day and that it is not proof of no service.
  `holidaysNotInTimetable` lists public holidays a feed is known to miss.
- **Alerts:** only alerts from a `live` alert snapshot are called current. Alerts from a stale or clock-skewed snapshot are listed
  "for reference only — not reliable as current" (`snapshotCoverage` on each alert).
- **Alert text in summaries:** each quoted alert reads "header — description" (the description only when it adds
  to the header), whitespace collapsed, cut at a word past 400 characters (`ALERT_QUOTE_MAX_CHARS`) with a
  "shortened here" marker after the quote. The full texts stay in the alert's `header` and `description`.
- **Replay:** when a feed is replayed (`replayActive`), board, nearby and alert summaries carry
  "[REPLAY of recorded snapshot — not current data]" next to the live content.
- **Operators of a stop** come from the agencies of the lines serving it (see docs/adding-a-region.md); `operator_id` filters use this.

## Location privacy
Coordinates are used only inside the call: no storage, logging, caching or echo in results. No `consent: true` or no coordinates →
`location-permission-required` (asks for a place or stop instead); non-finite → `invalid-location`; outside region bbox → `out-of-region`.
A test checks results never contain the coordinates and that `src/stops` has no module-level mutable state.

## Known limits
- On the partial test slice, Renfe joins only ~62% of Catalan trips (alerts ~22%), so the real 0.9 floor degrades it to scheduled-only.
  Live-path tests use a config floor of 0.2 (`test/stops/helpers.ts`). A separate test checks the degraded behaviour under the real config.
- TMB iTransit and i-Metro parsing was verified against real keyed responses on 2026-12-12 (maintainer-only captures); the public tests run on payloads written from the published formats with invented lines and stops.
- `linesAtStop` destinations are a sample: the day is scanned in 2 h slices and stops once each line repeats itself (12 departures with nothing new), so rare short-turn destinations can be missing.
- Alert text language order comes from `region.languages` (Catalonia: ca, es, en), then unspecified, then any.
- Alert matching: stop (incl. parent station), route, or listed trip. Agency-only selectors are not matched. Identical texts are merged (`mergedCount`).
