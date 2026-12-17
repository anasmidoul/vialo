# OUIGO España and ALSA: what open data exists, and what Vialo serves

Checked on 2026-12-17 with the owner's NAP API key (`ApiKey` header, the documented method), after the public checks
of 2026-12-16. "Verified" means a request made that day returned what is stated. No terms were accepted beyond the
key the owner already had, and no one was contacted.

**Summary.**
- **ALSA**: the NAP timetable (file 1133) is valid and current. Vialo loads it when `NAP_API_KEY` is set:
  timetable only, never live.
- **OUIGO**: the NAP file (1766) **expired on 2026-12-12**, so Vialo does not load it, with or without a key. The
  `skipIfExpired` rule already in place handles this, and `coverage_report` says so.
- **Real-time**: no open source exists for either operator.

## The two NAP datasets (downloaded 2026-12-17)

| | OUIGO | ALSA |
|---|---|---|
| NAP dataset (conjunto) | 1515 "Ouigo", operator 1946 "OUIGO Espana" | 932 "ALSA autobuses", operator 631 "ALSA" |
| File | 1766, GTFS-ZIP | 1133, GTFS-ZIP |
| Download | `GET /api/Fichero/download/1766`, HTTP 200, 07:02:42Z | `GET /api/Fichero/download/1133`, HTTP 200, 07:02:43Z |
| Size, sha256 | 7,562 B, `27d4b22dea390d1db98d5460bb4a51f17d528828d815862e73bd6a7268b89638` | 7,706,157 B, `8796408a3d798b4e2b25247632aa469376c439b00c61f84a62a627e755c3a139` |
| NAP metadata | `fechaActualizacion` 2026-07-02, `fechaDesde` 2026-06-26, `fechaHasta` **2026-12-12**, `esValido` true | `fechaActualizacion` 2026-12-17 02:23Z, `fechaDesde` 2025-01-01, `fechaHasta` 2028-01-01, `esValido` true |
| History | 418 files since 2023-06-19; the newest is dated 2026-08-20, newer than the file served (not downloaded, see below) | 1,859 files since 2017-02-04, one a day; newest 2026-12-17 |
| Per-dataset licence | none in the API (`metadatos: []`, no warnings) | none in the API (`metadatos: []`, no warnings) |

### OUIGO, file 1766

- **Source**: a UIC MERITS export. `agency_url` is uic.org and `agency_timezone` is Europe/Paris; every stop has
  `stop_timezone` Europe/Amsterdam. Both have the same UTC offset as Madrid all year, so the times read correctly.
- **Contents**: 11 routes (`route_type` 101, high-speed), 16 stops, 69 trips, 233 stop_times, 27 calendar rows, and
  67 calendar_dates rows (all removals).
- **Integrity**: no duplicate ids and no dangling references. Stop times always increase; there are no frequencies.
  One trip runs past 24:00 (latest 24:01).
- **Service dates**: 2026-06-26 to **2026-12-12**. There are 37 trips on Thursday 2026-12-10, 38 on 2026-12-12, and
  **0 on 2026-12-13 and after**, including today, 2026-12-17.
- **Stations**: `stop_id` is the UIC code: 0071 (Spain) followed by the Adif station code. All 16 match a Renfe
  `ROD_` station by code, within 0–83 m (Madrid-Puerta de Atocha 7 m, Madrid-Chamartín 17 m, Barcelona-Sants 60 m,
  Málaga 83 m). Vialo's 400 m footpaths will join them once a current file loads. No mapping code is needed.
- **Pick-up and drop-off**: the first stop is drop-off-only and the last is pick-up-only. Three intermediate events
  on 2 trips are restricted.
- **Train numbers (`trip_short_name`)**: the field holds "TGV" plus a number (67 four-digit, 2 five-digit, e.g.
  "TGV 6477"). It is consistent with a train number: 48 distinct numbers, none used by two trips on the same day
  between 2026-06-26 and 2026-12-12, and the parity follows the direction (to Barcelona odd; to Valencia, Málaga,
  Sevilla and Alicante even). But nothing in the file shows that riders see this number, and OUIGO publishes no
  other source to compare it with. **Decision: not read as a train number** (`tripShortNameIsNumber` stays off), and
  `train_status` says OUIGO is not covered.
- **Licence file**: the zip carries `licences_and_sources.txt`, MERITS boilerplate about other railways (Euskotren,
  FGC, Elron, Vivi, EAV, and Stena Line with its own Swedish-law licence). None of it concerns OUIGO's data, which
  comes under the NAP licence.

### ALSA, file 1133

- **Agency**: one agency, `300` "ALSA", Europe/Madrid.
- **Contents**: 1,792 bus routes (`route_type` 3, short names "ALSA - 710" …) and 11,830 stops (253 stations
  "E…" with 11,577 stops under them). There are 35,499 trips, 741,616 stop_times, 35,499 calendar rows (one service
  per trip) and 782,910 calendar_dates rows (617,807 removals, 165,103 additions).
- **Integrity**: no duplicate ids and no dangling references. Every trip has at least 2 stop_times, with no missing
  and no decreasing times. There is no frequencies.txt.
- **Service dates**: calendars run 2025-01-01 to 2028-01-01, with exceptions from 2026-01-01. Trips per day:
  17,540 on Thursday 2026-12-17, 9,023 on Sunday 2026-12-20, 8,888 on 2026-12-25, 17,461 on 2027-01-15, 16,010 on
  2027-06-15, 11,990 on 2027-12-31, and 0 on 2028-01-02. The file is rebuilt daily (01:00–02:30Z).
- **Times past 24:00**: 303 trips; the latest time is 41:55 (overnight coaches). Trips last 40 min (median) to
  19.6 h at most.
- **Trip numbers**: `trip_short_name` is empty in every trip. There is no trip number to show.
- **Coordinates**: all inside Spain, latitude 27.84–43.63. **464 stops are in the Canary Islands**, on 29
  Fuerteventura lines with 681 trips, which mix with no other line. Their `stop_timezone` is Atlantic/Canary, one
  hour behind Madrid. Vialo reads every time in Europe/Madrid, and the region's box excludes the islands, so these
  lines are **not loaded** (`excludeStopTimezones`). Five more stops are in France (Europe/Paris) or Andorra, with
  the same offset as Madrid; they are kept.
- **Pick-up and drop-off restrictions**: 12,093 intermediate stop events on 2,920 trips (8 %) are set-down-only,
  pick-up-only or "arrange by phone" (types 1 and 2). Vialo applies them as for every feed (PR #32, see
  `docs/stops.md`): a plan never boards a coach where it only sets down nor leaves it where it only picks up, and a
  board never lists a coach that only sets down. A board does not say at which later stops a departing coach only
  sets down, and `lines_at_stop` lists a line that only sets down at a stop without saying so; the coverage notes
  say this.

## Licence and attribution

- **NAP licence** ([nap.transportes.gob.es/licencia-datos](https://nap.transportes.gob.es/licencia-datos), read
  2026-12-17): commercial and non-commercial reuse are allowed, and using the data binds the reuser.
- **No per-dataset agreement or registration step** beyond the key. Neither dataset carries a licence of its own in
  the API. Had one, the more restrictive licence would govern.
- **Obligations**:
  - cite MITRAMS as the source, saying whether the data is raw or processed;
  - on digital platforms, show "Powered by MITRAMS" with a link to https://www.transportes.gob.es/;
  - do not imply that MITRAMS endorses Vialo;
  - keep the data shown up to date;
  - share data only under the same type of licence;
  - MITRAMS monitors automated access and may block abusive use.
- **What Vialo does**: it credits "Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte
  multimodal) — datos explotados (procesados). Powered by MITRAMS." with that link, whenever OUIGO or ALSA data is in
  an answer. The daily rebuild keeps the timetable current, and `skipIfExpired` refuses a stale one.
- **Tests**: because of the same-licence clause, no NAP rows are copied into this repository. The tests use
  synthetic bundles with the files' real structure.

## Real-time: unchanged

The key unlocks no real-time data. Neither dataset lists a GTFS-RT, SIRI or other real-time file, and neither
operator has another NAP dataset under its name (operator search, 2026-12-17). ALSA's other NAP entries belong to
other organisations' datasets (Catalonia, Extremadura) and are not ALSA's national file.

| Capability | OUIGO | ALSA |
|---|---|---|
| Timetable | NAP file 1766: **expired 2026-12-12, not loaded** | NAP file 1133: **loaded with `NAP_API_KEY`** (Canary lines excluded) |
| Live departures, delays | none (OUIGO's "INFO TIEMPO REAL" is a web page, not data) | none (the "localiza tu bus" tracker needs a passenger's booking code; not open data) |
| Cancellations | none | none |
| Vehicle positions | none | none |
| Alerts | none | none |

In answers, every OUIGO or ALSA time is SEGÚN HORARIO / SCHEDULED. Plan legs carry `realtime.status:
"scheduled-only"` with `operator-has-no-trip-feed`, and `coverage_report` lists no live capability for either.

## What Vialo does

- **Config**: `src/regions/networks/renfe.ts` declares both datasets as optional NAP feeds (`napFeed`). They are
  read from a local copy (`TRANSIT_MCP_OUIGO_GTFS_PATH`, `TRANSIT_MCP_ALSA_GTFS_PATH`) or from the NAP with
  `NAP_API_KEY`. An expired bundle is skipped.
- **Without a key** both are skipped (`no-usable-source`) and the region builds and answers as before. Golden
  answers on a store built without the key are unchanged except for the coverage notes.
- **ALSA**: trips, routes and stops under `ALSA_`.
  - Operator `alsa`, purchase channel alsa.es.
  - No train model: ALSA coaches are not in `train_status`.
  - Canary Islands lines excluded by `excludeStopTimezones: ["Atlantic/Canary"]`.
  - Not in the national layer (`nationalLayer: false`): see the measurements below.
  - Pick-up and drop-off restrictions applied by the shared code (planner, boards), as for every feed.
- **OUIGO**: under `OUIGO_`, in the national layer like Renfe's long-distance trains, but never in Renfe's train
  identity group. An OUIGO train is a different operator's train, so it is never paired as a twin of a Renfe train,
  even at the same stations and times (tested).
- **`train_status`**: Renfe trains only. Its answers say "OUIGO and iryo trains are not covered", so a missing
  OUIGO number is not read as "no such train".
- **Fares**: none for either operator (`fare_quote`: `no-official-price-data`). Nothing about seats or booking.
- **Tests**:
  - `test/spain-rail/nap-feeds.test.ts`: service days (a calendar_dates removal, an added night trip past 24:00),
    operator attribution, the Canary exclusion, timetable-only labels on boards and plans, no twin with Renfe, and
    `train_status`;
  - `test/spain-rail/ingest.test.ts`: skip without a key and when expired;
  - `test/spain-rail/mcp-tools.test.ts`: coverage text.

## Measurements (2026-12-17, this Mac, shared with other jobs)

Both `spain` stores were built from the same downloaded files: one without the key, one with the NAP files (ALSA
loaded; OUIGO skipped as expired). Load averages are given because other jobs share the machine. Connection counts
do not depend on load; CPU times do.

| `spain` store | Without NAP | With ALSA |
|---|---|---|
| Ingest wall, peak RSS (load 3.2–3.8) | 111.6 s, 398 MB | 125.3 s (ALSA itself 6.8 s), 428 MB |
| Store on disk | 880 MB | 976 MB (+96 MB) |
| Stops, routes, trips | 55,438; 4,040; 508,505 | 66,804; 5,832; 543,323 |
| Stop times, connections | 10.11 M; 9.60 M | 10.84 M; 10.30 M |
| Footpaths, services, calendar_dates | 517,512; 26,269; 1.28 M | 591,020; 61,768; 2.06 M |
| Train twin pairs | 10,841 | 10,841 (unchanged) |

Planner CPU, baseline and candidate interleaved: the median of 9 runs for the golden queries, of 5 for the others.

| Query | Without NAP | With ALSA | Same best arrival? |
|---|---|---|---|
| 36 golden local queries (sum of medians; load 2.6–3.0) | 6,584 ms | 6,992 ms (+6.2 %) | 35 of 36 (Chamartín → T4, fixed since: see below) |
| Madrid local: Atocha → Alcalá 08:00 | 262–270 ms (345 k conns) | 313–335 ms (366 k) | yes |
| Barcelona local: Sants → Mataró 08:00 | 179–222 ms (270 k) | 200–231 ms (271 k) | yes |
| Madrid → Barcelona Sants 07:00 | 1,065 ms at load 3.5 (1.94 M) | 1,075 ms (1.98 M) | yes |
| Madrid → València 08:00 | 503–589 ms (668 k) | 782–838 ms (887 k) | yes |
| Madrid Chamartín → Alicante 08:00 | 608–617 ms (668 k) | 885–893 ms (887 k) | yes |
| Oviedo → Gijón 08:00, Renfe stations | 48–51 ms (21 k) | 99–102 ms (62 k) | yes |
| Oviedo → Gijón 08:00, ALSA stops | – | 102–106 ms (62 k), ALSA coach | – |

The València, Alicante and Oviedo runs rose to load 5–6.6 during both rounds. The ratio is the same in both rounds.
These numbers are from the code before pick-up/drop-off support (PR #32).

**After PR #32 (schema ws-a.11)**, both stores rebuilt from the same files: 896 MB without NAP, 992 MB with ALSA. Two
runs each, medians of 5, 1-minute load 2.0–2.2:

| Query | Without NAP | With ALSA | Same best arrival? |
|---|---|---|---|
| Madrid local: Atocha → Alcalá 08:00 | 248–259 ms (345 k conns) | 271–287 ms (366 k) | yes |
| Madrid → Barcelona Sants 07:00 | 974–990 ms (1.94 M) | 1,058–1,078 ms (1.98 M) | yes |
| Madrid → València 08:00 | 566–572 ms (668 k) | 807–817 ms (887 k) | yes |

The connections scanned are the same as before PR #32; ALSA still adds +33 % connections and +40 % CPU to searches
that end outside Catalonia and Madrid.

- **Why ALSA is not in the national layer.** A coach is already read wherever it calls: in a planning area, or in
  "elsewhere" when an end of the search lies outside the areas. On the `spain-rail` store, the national layer took
  Madrid–Barcelona from 115 k to 376 k connections, with the same answer.
- **Where the cost lands.**
  - Searches that end outside Catalonia and Madrid read every "elsewhere" ALSA service over the 16 h horizon: +33 %
    connections, +40–55 % CPU.
  - Local searches cost +6 % in total. In Madrid, 13,053 ALSA trips lie entirely inside the area (see open issue 1).

## Golden answers (2026-12-17)

**Against the store without the key** (same code, same files): 90 Catalonia and 52 Madrid answers differ, in both
modes (offline and with recorded real-time):
- most only in `staticProvenance` (ALSA loaded; OUIGO now skipped as expired rather than for want of a key);
- **listed as intended** in `test/golden/spain-catalonia-expected.json` and `spain-madrid-expected.json`, as
  `ifChanged` or appended reasons:
  - 28 name searches (`resolve_stop`) and 6 `plan_journey` place-name answers now include ALSA stops;
  - `nearby` at Sants, Atocha and Plaça de Catalunya;
  - `alerts:near-plcat` (ALSA stops in scope; ALSA has no alert feed);
  - `coverage`;
- before PR #32, `plan:REN_10000>REN_98305@0800` (Chamartín → Aeropuerto T4) boarded an ALSA Valencia–Madrid coach
  at Madrid Estación Sur, where ALSA's file says it does not pick up (`pickup_type` 1); the 18:45 query had a second
  option with the same flaw. With PR #32 both answers are the same as without ALSA (only `staticProvenance` differs).

**Against the regional baselines**, with those files: 0 unexplained, with and without ALSA, in both modes (re-run
after PR #32).

## Open issues

1. **ALSA duplicates CRTM's interurban lines in Madrid.** 13,053 of ALSA's trips (37 %) lie entirely inside the
   Madrid area. They are CRTM concessions that ALSA runs: line 712 has 135 of its 137 first departures identical to
   CRTM's 712. Boards and plans can therefore show the same bus twice. Catalonia has 803 such trips (possibly
   Alsina Graells lines already in ATM's feed; not checked). Proposed: leave out ALSA trips that lie entirely inside
   an area whose regional feed is loaded (CRTM, ATM). **Owner's decision.**
2. **"Elsewhere" is one planning area.** Any search ending outside Catalonia and Madrid reads all of ALSA across
   Spain. More areas, or a tighter destination window, would bound it.
3. **OUIGO**: the NAP's current file has expired. The 2026-08-20 history file is not newer OUIGO data: it is an
   expired, pan-European UIC MERITS export, not GTFS, with doubtful reuse rights. It is not integrated (checked
   2026-12-17, [national-coverage.md](national-coverage.md#ouigo-the-nap-history-file-of-2026-08-20)). A current
   file would load without code changes, but its train numbers stay unconfirmed.
4. The 29 Canary routes are kept as route rows without trips. This is harmless: nothing that needs a trip shows
   them.

## Not downloaded or not verified

- **OUIGO's newest history file** (2026-08-20, NAP history id 172384): downloaded and checked on 2026-12-17.
  - It is a UIC MERITS EDIFACT export of 34 countries' railways, not an OUIGO GTFS.
  - It is valid 2026-08-11 to 2026-12-12, with no service after that.
  - It is not integrated: see [national-coverage.md](national-coverage.md).
- **OUIGO train numbers**: not checked against tickets or boards (no open source).
- **ALSA's stop names**: the station layout was not checked against ALSA's own site (alsa.com refuses automated
  requests).
