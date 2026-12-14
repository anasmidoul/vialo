# Data sources audit: what exists for Catalonia beyond what is integrated

Checked 2026-12-13. This page records which public transport data sources exist for Catalonia,
which ones Vialo uses, and why the others are not used. Per-municipality results are in
[`catalonia-coverage.md`](catalonia-coverage.md), which `npm run coverage:geo` regenerates.

Nothing here was obtained by contacting a provider or registering an account. "Not found" means
not found in the public catalogues and pages listed under each row on that date, not that the
source cannot exist.

## Summary

- **Timetables:** the ATM aggregated GTFS already carries 63 integrated sources (Generalitat
  interurban concessions, 110 bus companies under the `GEN` prefix, plus the urban networks
  of Lleida, Girona, Tarragona, Reus, Manresa, Sabadell, Vic, Olot, Figueres, Granollers and
  others). After ingest it gives usable timetable data in **919 of 947 municipalities**.
- **Static expansion:** none was added. The one candidate with its own Catalonia-wide feed, the
  Generalitat interurban GTFS, adds **no stop in any of the 28 municipalities without data** (see
  below). Adding it would duplicate the `GEN_*` services already ingested under a second set of ids.
- **Real-time:** the ATM catalogue marks real-time for **4 of its 63 sources only** (AMB, TMB,
  Trambaix, Trambesòs). Renfe and FGC publish their own GTFS-RT, which Vialo uses. No open
  real-time source was found for any other operator. Outside the Barcelona area, live data exists
  only where Rodalies or FGC run.
- **Fares:** the ATM GTFS-Fares v2 tables describe **one fare network, `STI_Barcelona`** (the
  Barcelona integrated system: 1,181 routes). Fares are not available for Girona, Lleida or Camp
  de Tarragona, whose integrated systems are not in the published fare tables.

## The ATM integrated catalogue (the main source)

The T-mobilitat open data page (<https://t-mobilitat.cat/en/web/t-mobilitat/dades-obertes>, read
2026-12-13) lists the 63 sources in the aggregated GTFS. Its columns are prefix, operator,
service and whether the source has real-time data ("alertes de servei i/o actualitzacions de
viatge"). Rows with real time = **SI**: `AMB`, `TMB`, `TBX` (Trambaix), `TBS` (Trambesòs). Every
other row is **NO**, including `ROD` (Rodalies) and `FGC`: their real-time data comes from Renfe and
FGC directly, not through ATM.

Conditions: <https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes>. Free reuse under
Llei 37/2007: do not alter the content or distort its meaning, cite the source, and state the
last update date. No endpoint or token procedure for the real-time part is documented on either
page.

## Operator by operator

"In ATM GTFS" means the operator's timetable is ingested today (prefix in brackets). Stop and
municipality counts are in the operator table of [`catalonia-coverage.md`](catalonia-coverage.md).

| Operator / network | Timetable | Live arrivals | Alerts | Fares | Other source checked | Decision |
|---|---|---|---|---|---|---|
| Rodalies de Catalunya (Renfe) | Renfe Cercanías GTFS (CC BY 4.0) | Renfe GTFS-RT, used | Renfe GTFS-RT, used (whole-line notices) | STI Barcelona zones where integrated | — | Integrated |
| FGC | In ATM GTFS (`FGC`) | FGC GTFS-RT (dadesobertes.fgc.cat, CC BY 4.0), used | FGC GTFS-RT, used | STI Barcelona | — | Integrated |
| AMB buses (Moventis, Soler i Sauret, Avanza, Monbus… on AMB lines) | In ATM GTFS (`AMB`) | AMB GTFS-RT, no key, used | AMB GTFS-RT, used (often stale) | STI Barcelona | — | Integrated |
| TMB metro and bus | In ATM GTFS (`TMB`) | TMB API, user's own key | TMB API, user's own key (bus alerts not trusted) | STI Barcelona | — | Integrated |
| TRAM (Trambaix, Trambesòs) | In ATM GTFS (`TBX`, `TBS`) | Not integrated: TRAM Open Data API exists (opendata.tram.cat, registration, OAuth2) but was not verified with real responses; ATM marks it real-time behind an undocumented token | Not integrated | STI Barcelona | — | Scheduled only; needs a key and verification (owner decision) |
| Generalitat interurban buses (110 companies under `GEN`: Alsina Graells, HIFE, Teisa, Sarfa, Hispano Igualadina, Empresa Plana, Sagalés companies, Autocars del Penedès…) | In ATM GTFS (`GEN`) | Not found | Not found | STI Barcelona only for lines inside that network | Generalitat GTFS, Mobility Database mdb-2926 (datos.gob.es a09002970): 935 routes, calendars 2026-01-01 to 2027-06-30 | Not added: adds no new municipality (below) |
| Sagalés (Vallès Oriental, Costa, Osona, Bages, Mataró–St. Celoni) | In ATM GTFS (`SAG`, `FYT`, `COS`, `OSO`, `BGS`, `BGE`, `CIN`) | Not found (no open GTFS-RT or documented API; checked 2026-12-12) | Not found | STI Barcelona where integrated | — | Timetable only |
| Moventis (Lleida urban, Costa) | In ATM GTFS (`LLE`, `PUJ`) | Arrival times only in the operator's own app and QR codes; no open feed found | Not found | Not available | Mobility Database mdb-2753 (Lleida, NAP, registration) | Timetable only |
| HIFE | In ATM GTFS (`CAL`, `TTS`, `AMP`, `CUB`, `TRD`, `GEN`) | Not found | Not found | Not available outside STI Barcelona | — | Timetable only |
| Teisa | In ATM GTFS (`TEI`, `GEN`) | Not found | Not found | Not available | — | Timetable only |
| Autocars del Penedès | In ATM GTFS (`VFP`, `GEN`) | Not found | Not found | STI Barcelona where integrated | — | Timetable only |
| ALSA (Vall d'Aran lines; national coaches) | Vall d'Aran in ATM GTFS (`BLB`); Alsina Graells under `ALS`/`GEN` | Not found | Not found | Not available | ALSA national GTFS on the NAP (Mobility Database mdb-2825; registration needed; Spain-wide coach network) | Not added: long-distance coaches, registration-gated download |
| Girona urban (TMG) | In ATM GTFS (`GIR`) | ATM marks NO; arrival times only in the city/operator apps | Not found | Not available | Mobility Database mdb-2751 | Timetable only |
| Tarragona urban (EMT) | In ATM GTFS (`TAR`) | ATM marks NO; no GTFS-RT found | Not found | Not available | Mobility Database mdb-2777 (NAP) | Timetable only |
| Reus, Manresa, Sabadell, Granollers, Mataró, Rubí, Vic, Olot, Figueres, Valls… urban buses | In ATM GTFS (own prefixes) | ATM marks NO | Not found | STI Barcelona where integrated | — | Timetable only |
| Renfe regional and high-speed (`REG`, `AVE`) | In ATM GTFS | Not integrated (Renfe's open GTFS-RT covers Cercanías only) | Not integrated | Not available | — | Timetable only |
| Occitanie (liO) cross-border lines | In ATM GTFS (`LIO`); stops in France are counted outside Catalonia | Not found | Not found | Not available | — | Timetable only |

## Why the Generalitat interurban feed was not added

Checked 2026-12-13 against the Mobility Database mirror of the Generalitat feed (mdb-2926,
`latest.zip`, sha256 `0026176ca22e54dc540e5c84160984f9703cc1e3f68abcd4bd248bfbb7adfcdf`, files
dated 2026-11-20). In the same 7-day window as the coverage report (from 2026-12-13): 259 active
services, 25,011 trips and 9,055 served stops, of which 8,998 lie inside the official boundaries.
**None of the served stops lies in any of the 28 municipalities that the ingested data leaves
without a usable timetable.** The feed does have 10 stops in Naut Aran (the C-28 stops at Arties,
Garòs, Salardú, Tredòs and Vaquèira), but none has service in the window: the same seasonal routes
are already in the ATM bundle (below). The same services are ingested from the ATM bundle under
`GEN_*`. Adding the feed would duplicate them under other ids and gain no territory.

Reproduce with the unzipped feed and the boundary file that `npm run coverage:geo -- --fetch`
downloads:

```bash
npx tsx scripts/audit-feed-gaps.ts <unzipped feed dir> data/downloads/geo/icgc-municipis-50000.geojson
```

## The 28 municipalities without data

The list is in [`catalonia-coverage.md`](catalonia-coverage.md#municipalities-without-usable-data-28).
They are small, mostly mountain or rural municipalities (Conca de Barberà, Priorat, Cerdanya, Val
d'Aran, Noguera…). In 27 of them neither the ATM bundle nor the Generalitat feed has any stop.
**Naut Aran** (Baqueira, Val d'Aran) is different: both feeds have 10 stops on the C-28 there, but
their routes run only in other seasons, so it has no service in the 7-day December window. The
coverage report marks it so. The others may be served by demand-responsive transport, school buses
or stops just across a boundary. None of
these is in any open GTFS feed found, and no claim is made about them either way.

## What would extend coverage (decisions for the owner)

1. **TRAM live data:** register with the TRAM Open Data API, verify real responses, and confirm
   that one registration may serve a public server's users.
2. **ATM real-time token:** ATM marks AMB, TMB and TRAM as real-time, behind a token whose
   endpoint and format are not publicly documented. Asking ATM is a provider contact.
3. **Other operators' live data** (Moventis, Sagalés, HIFE, Teisa, urban networks): no open feed
   was found. It would need the operators or the Generalitat to publish one. Decree-law 5/2026 plans
   a public real-time information centre (CGIM) for interurban buses.
4. **Fares outside STI Barcelona:** the Girona, Lleida and Camp de Tarragona integrated systems are
   not in the published fare tables. Prices from other documents would be a new source to verify
   and maintain.
