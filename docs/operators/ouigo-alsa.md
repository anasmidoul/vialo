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
  pick-up-only or "arrange by phone" (types 1 and 2). Vialo stores no `pickup_type`/`drop_off_type` for any feed. So
  a plan or a board may offer an ALSA coach where it cannot be boarded or left. The coverage notes and every plan
  with an ALSA leg say so. **This must be fixed before production** (see "Open issues").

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

The **full `spain` store with ALSA was not built**: the build ran out of disk in its last step (SQLite "database or
disk is full" with about 2 GB free; the `spain` store without ALSA takes 874 MB). What follows is measured on the
`spain-rail` region instead. It holds Renfe's national files and the same planning areas (Catalonia and Madrid), and
it is built from the same downloaded files with and without the NAP files. Its local searches read only Renfe, so
ALSA's share of the cost is larger there than it would be in `spain`, where Catalonia's and Madrid's own networks
are read too.

| `spain-rail` | Without NAP files | With ALSA (OUIGO skipped, expired) |
|---|---|---|
| Ingest wall time, peak RSS | 23.7 s, 277 MB | 39.4 s (ALSA itself 7.6 s), 337 MB |
| Store on disk | 150 MB | 239 MB (+89 MB) |
| Stops, routes, trips | 1,504; 942; 139,026 | 12,870; 2,734; 173,844 |
| Stop times, connections, footpaths | 1.89 M; 1.75 M; 86 | 2.62 M; 2.45 M; 59,468 |
| Train twin pairs | 10,841 | 10,841 (unchanged) |

Planner CPU, median of 5 plans, two interleaved rounds. The best itinerary is the same in all three stores for every
query that exists in the baseline.

| Query (2026-12-17) | Without NAP | ALSA, not national (chosen) | ALSA, national |
|---|---|---|---|
| Madrid local: Atocha → Alcalá 08:00 | 15 ms (4.7 k conns) | 56 ms (32 k) | 58–101 ms (32 k) |
| Madrid local: Chamartín → Atocha 08:00 | 9 ms | 33 ms | 33–60 ms |
| Barcelona local: Sants → Mataró 08:00 | 6–10 ms (4.2 k) | 13 ms (5.6 k) | 10–21 ms |
| Madrid → Barcelona Sants 07:00 | 61–64 ms (68 k) | 115–118 ms (115 k) | 365–405 ms (376 k) |
| Madrid → València 08:00 | 41–42 ms (64 k) | 292–337 ms (289 k) | 349–364 ms (356 k) |
| Madrid Chamartín → Alicante 08:00 | 40–41 ms (64 k) | 288–289 ms (289 k) | 347–349 ms (356 k) |
| Oviedo → Gijón 08:00 (ALSA only) | – | 70–72 ms (66 k), ALSA coach | 72–98 ms |
| Oviedo (ALSA stop) → Madrid Atocha 07:00 | – | 230–314 ms (253 k) | 365–405 ms (376 k) |

- **Why ALSA is not in the national layer.** A coach is already read wherever it calls: in a planning area, or in
  "elsewhere" when an end of the search lies outside the areas. In the national layer it is read by every long
  search as well: Madrid–Barcelona reads 376 k instead of 115 k connections, with the same answer.
- **Where the cost lands.**
  - A Madrid-area search now reads every ALSA coach that calls in the area, so ×3.5–4 CPU here. In the `spain`
    store, Madrid's local searches already read EMT and CRTM, so the relative increase will be smaller there.
    Not measured.
  - A search ending outside both areas reads all "elsewhere" services over the 16 h horizon, and ALSA is most of
    them: Madrid–València ×7 here.
- **For `spain`** (not measured): the store without ALSA had Madrid–Barcelona at 965 ms (1.94 M connections) and
  Madrid–València at 554 ms (668 k). The `spain-rail` deltas suggest about +48 k and +225 k connections. This needs
  confirming on a real `spain` build.

## Open issues

1. **Pick-up and drop-off restrictions are ignored** for every feed. 8 % of ALSA trips have set-down-only or
   pick-up-only stops mid-route, so plans and boards can offer an ALSA coach where it cannot be boarded or left.
   Answers say so. The fix is a schema change: store the types and honour them in connections, the planner and
   boards. **Needed before production.**
2. **The full `spain` build with ALSA, and its golden diff, are not done** (out of disk). Golden answers of a `spain`
   store without the key are unchanged except for the coverage notes. The answers that change once ALSA loads
   (Madrid-area boards, nearby, name search, plans) are not yet listed in `test/golden/spain-*-expected.json`.
3. **"Elsewhere" is one planning area.** Any search ending outside Catalonia and Madrid reads all of ALSA's
   services across Spain. More areas, or a tighter destination window, would bound it.
4. **OUIGO**: the NAP's current file is expired. Whether the 2026-08-20 history file is newer data is unchecked. A
   current file would load without code changes, but its train numbers stay unconfirmed.
5. The 29 Canary routes are kept as route rows without trips (harmless; not shown anywhere a trip is needed).

## Not downloaded or not verified

- **OUIGO's newest history file** (2026-08-20, NAP file id 172384) is newer than the file the NAP serves as
  current. It was not downloaded: the task allowed one download per dataset, and Vialo reads only the current file.
  Whether it covers dates after 2026-12-12 is unknown.
- **OUIGO train numbers**: not checked against tickets or boards (no open source).
- **ALSA's stop names**: the station layout was not checked against ALSA's own site (alsa.com refuses automated
  requests).
