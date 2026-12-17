# Coverage matrix: timetable vs real-time, per operator

What the `spain` region knows for each operator. Every claim comes from a configured feed, a real-data check and a
test. A timetable is never presented as live data: if a column says "–", Vialo has nothing for it and says so.

**How to read it**
- **Timetable**: scheduled times from a GTFS file loaded into the store. These are SEGÚN HORARIO / SCHEDULED in answers.
- **Live**: a feed fetched at answer time that passes its freshness and matching checks (below). Only then is a time
  labelled EN TIEMPO REAL / LIVE, or ESTIMACIÓN EN VIVO / LIVE ESTIMATE when it is the timetable plus a live delay.
- **–**: no source. **Needs key**: integrated, but live only with a key on the server. **Off**: a source exists but is
  off by decision.

Status on 2026-12-17, on the current production configuration (`vialo` project). Production serves `catalonia`; the
`spain` region is not deployed.

## Matrix

| Operator · product | Timetable | Live departures / delays | Cancellations | Positions | Platforms | Alerts |
|---|---|---|---|---|---|---|
| Renfe AV/LD/MD (AVE, Avlo, Avant, Alvia, Euromed, Intercity, MD, Regional, Regional Exprés) | yes (Renfe national GTFS) | **live**, one trip-level delay per train | **live** (whole train; skipped stops) | **live**, no per-vehicle timestamp | – | – (`alerts_LD.pb` returns 404) |
| Rodalies de Catalunya (núcleo 51) | yes | **live**, trip-level delay | **live** | **live**, timestamped | informal `PLATF.(n)` hint | **live** |
| Cercanías Madrid (núcleo 10) | yes | **live** (missing in some minutes; a gap of up to 180 s is filled from the previous snapshot) | **live** | **live** | informal hint | **live** |
| Cercanías elsewhere (20 Asturias, 30 Sevilla, 31 Cádiz, 32 Málaga, 40 València, 41 Murcia/Alicante, 45/46/47, 60 Bilbao, 61 San Sebastián, 62 Santander, 70 Zaragoza) | yes | **live** | **live** | **live** | informal hint | **live** where Renfe publishes an alert (none seen for 20, 31, 45–47, 62, 70) |
| OUIGO | **not loaded**: needs `NAP_API_KEY` (none on Vercel), and with a key the NAP file is skipped as **expired** (its calendar ended on 2026-12-12). The NAP's newer 2026-08-20 history file is not an OUIGO timetable and also ends 2026-12-12 (checked 2026-12-17, [national-coverage.md](operators/national-coverage.md)) | – (no open source) | – | – | – | – |
| ALSA | **yes with `NAP_API_KEY`** (NAP GTFS, valid 2025-01-01 to 2028-01-01, updated daily; none on Vercel, so not loaded there). Canary Islands lines left out; set-down/pick-up-only stops applied in plans and boards; trips that ATM or CRTM publish as the same bus are left to their copy ([ouigo-alsa.md](operators/ouigo-alsa.md#alsa-trips-that-a-regional-feed-also-publishes)) | – (no open source) | – | – | – | – |
| iryo | **not covered** (no official open data: the NAP lists iryo as an operator with no dataset, checked 2026-12-17; the community GTFS is not used) | – | – | – | – | – |
| Ex-FEVE metre gauge: regional trains (Bilbao–Santander, Santander–Oviedo, Oviedo–Llanes, Oviedo–Ferrol, Ferrol–Ribadeo, Bilbao–León) | yes (Renfe AV/LD/MD GTFS, `VRFV` routes) | **live**, one trip-level delay per train (as Renfe AV/LD/MD) | **live** | **live** | – | – |
| Ex-FEVE metre gauge: Cercanías (Asturias C4–C7, Cartagena–Los Nietos, Ferrol, León, Bilbao C4/C5, Santander C2/C3) | yes (Renfe Cercanías GTFS) | **live** (as Cercanías elsewhere) | **live** | **live** | informal hint | **live** where Renfe publishes an alert (seen for Bilbao C4/C5 only) |
| FGC | yes | **off**: GTFS-RT is open and measured, but disabled on Vercel until its reuse terms are resolved | off | off | – | off |
| AMB buses | yes | **live**, stop-level GTFS-RT trip updates | read from trip updates if AMB publishes them (none documented) | – | – | **live** (only while fresh) |
| TMB metro and bus | yes | **needs key**: stop-level arrivals (i-Metro, iTransit); no key on Vercel, so scheduled only there | – | – | – | **needs key**: metro alerts pass the gate; bus alerts are below it and are never shown as live |
| TRAM | yes | – (Open Data API not integrated: unverified, shared-use terms unanswered) | – | – | – | – |
| Sagalés | yes | – (no source found) | – | – | – | – |
| EMT Madrid | yes (nominal times: EMT runs by frequency) | – (MobilityLabs arrivals adapter built but unverified, never shown as live; needs credentials) | – | – | – | **live** (open GTFS-RT) |
| CRTM interurban and urban buses, Metro Ligero | yes | – (no open source) | – | – | – | – |
| Metro de Madrid | **no** (CRTM's Metro GTFS expired 2026-05-27); stations and entrances only | – | – | – | – | – |

## What counts as live

| Feed | Live while | Observed |
|---|---|---|
| Renfe trip updates (LD and Cercanías) | header ≤ 180 s old and ≥ 90 % of trips match the timetable | header 4–17 s old at fetch (2026-12-16) |
| Renfe LD positions | as above, after removing the feed's whole-hour offset (never when the header has stalled or the file's HTTP Last-Modified disagrees); positions older than 300 s are stale | 3,604–3,616 s raw, i.e. about 4–16 s after correction |
| Renfe Cercanías alerts (`alerts.pb`) | header ≤ 600 s old and ≥ 90 % of selectors resolve | 2–19 s old, rewritten about every minute, content maintained (12 incident alerts removed in 5 h) |
| AMB, EMT alerts, TMB | each feed's own staleness limit and the 90 % matching check, re-checked on every fetch | [realtime-sources.md](realtime-sources.md) |

When a check fails, answers keep the timetable time and say why: a stale feed, a feed that could not be fetched, or
low matching. They never turn a failed feed into "no disruption".

## Where agents see it (MCP tools)

| Capability | Tools |
|---|---|
| Live departures and delays | `stop_board` (one label per time), `plan_journey` and `check_journey_disruptions` (per leg), `train_status` (Renfe trains) |
| Cancellations | `stop_board`, `check_journey_disruptions`, `train_status` (a single train, or the list mode `cancelled_only`) |
| Positions | `train_status` only, with the feed's age; a stale position is never shown behind a live delay |
| Platforms | `stop_board` rows: `platformHint`, marked informal |
| Alerts | `service_alerts`, `stop_board`, `check_journey_disruptions` |
| What is available | `coverage_report` (per operator, with the reason when something is missing) |

`train_status` never invents a position or arrival estimate. Without a fresh update it reports the timetable, says
so, and gives the feed's age.

## Limits worth knowing

- **Renfe delays:** one number per train, applied to all of its stops. There are no per-stop predictions, and LD
  arrival times are unreliable and not used.
- **Overnight LD trains:** the LD feed has no service day, so a night update for a train that also runs the next day
  cannot be placed and is left out.
- **One day of measurements:** the Renfe counts in [spain-rail.md](spain-rail.md#real-time-coverage) are
  observations from 2026-12-16, not guarantees.
- **What would change the matrix:**
  - a NAP key on Vercel would load ALSA's timetable (and OUIGO's once the NAP publishes a current file), still
    without real-time;
  - a TMB key on Vercel would make TMB arrivals live there;
  - a decision on FGC's terms would switch its live data on.

## Evidence

| Operator | Real-data check | Tests |
|---|---|---|
| Renfe (all products and núcleos) | [spain-rail.md § Real-time coverage](spain-rail.md#real-time-coverage), live samples 2026-12-16 | `test/spain-rail/realtime-coverage.test.ts`, `realtime-mcp.test.ts`, `trains.test.ts`, `twins.test.ts`, `renfe-ld-adapter.test.ts`, `test/realtime/renfe-madrid.test.ts` |
| OUIGO, ALSA | [operators/ouigo-alsa.md](operators/ouigo-alsa.md) (NAP files downloaded 2026-12-17) | `test/spain-rail/mcp-tools.test.ts`, `nap-feeds.test.ts`, `ingest.test.ts` |
| iryo | [operators/iryo.md](operators/iryo.md), [operators/national-coverage.md](operators/national-coverage.md) (2026-12-17) | `test/spain-rail/mcp-tools.test.ts` ("iryo: not covered") |
| Ex-FEVE | [operators/national-coverage.md](operators/national-coverage.md) (Renfe files and live sample, 2026-12-17) | `test/spain-rail/mcp-tools.test.ts` (ex-FEVE coverage note) |
| FGC, AMB, TMB, TRAM, Sagalés | [realtime-sources.md](realtime-sources.md) (2026-12-12) | maintainer recordings (`test/maintainer/realtime/*`), `test/realtime/*` |
| EMT, CRTM, Metro de Madrid | [realtime-sources.md § Madrid](realtime-sources.md#madrid-checked-2026-12-16) | `test/realtime/emt-alerts.test.ts`, `emt-arrivals.test.ts` |
