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
- `canceled` (trip CANCELED/DELETED), `canceled-at-this-stop` (stop SKIPPED).
- `scheduled-only` + `reasonCode`: `no-update-for-trip` (cites the measured live share for the route type), `update-for-later-stops-only`,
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

## Pickup and drop-off (GTFS `pickup_type` / `drop_off_type`)
Stored per stop time (`stop_times.pd` = pickup + 4 × drop-off) and per connection (`connections.pd`: no boarding at the departure
stop / no alighting at the arrival stop). One rule for every tool: **a stop where the vehicle picks nobody up is never a departure.**
- `stopBoard`, `nearby`: rows with `pickup_type` 1 are not departures (`departuresAtStops` drops them after twin merging: a set-down-only twin may be named on its boardable twin's
  row, never the other way round), live or
  not, so a set-down-only stop never shows a departure or a cancellation there. On request (2 phone the operator, 3 signal the
  driver): listed, with `boardingOnRequest` and a summary line saying how to board.
- `linesAtStop`, `nearby` lines: a line that calls here, even only to set down, is listed (it serves the stop); its destinations come
  from boardable departures only, so a set-down-only line shows none, like a line ending here. A stop time with both values 1 (a
  timing point the vehicle passes) does not make the route serve the stop (`stop_routes`, `n_routes`).
- Planner (`src/journey/csa.ts`): never boards where pickup is 1, never ends a ride where drop-off is 1; staying aboard is fine.
  On request (2/3) is allowed and the leg says so (`onRequest`), as does the plan's explanation. A live SKIPPED stop merges the two
  connections around it and keeps the boarding restriction of the first and the alighting restriction of the second.
- `train_status` stops: `boarding` / `alighting` = `none` / `phone-agency` / `tell-driver` where they apply; never alighting at the
  first stop or boarding at the last (producers mark those, e.g. ALSA, ATM, Renfe LD, and they change no answer).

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
