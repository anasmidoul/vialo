# National rail coverage beyond Renfe and ALSA: OUIGO, iryo, ex-FEVE

Checked on 2026-12-17 with the owner's NAP API key (`ApiKey` header) and public pages. No terms were accepted, no
account was created and no one was contacted. Timetable and real-time are listed separately throughout. ALSA and
OUIGO's current file are in [ouigo-alsa.md](ouigo-alsa.md); iryo's 2026-12-16 checks are in [iryo.md](iryo.md).

| Operator | Timetable in Vialo | Real-time in Vialo | Why |
|---|---|---|---|
| OUIGO España | **no** | **no** | The NAP's current file (1766) ended 2026-12-12. The newer "history" file (2026-08-20) is not an OUIGO timetable (below). |
| iryo | **no** | **no** | No official open source. The NAP lists iryo as an operator with no dataset. |
| Ex-FEVE (Renfe metre gauge) | **yes**, from Renfe's AV/LD/MD and Cercanías files Vialo already loads | **yes**, from Renfe's GTFS-RT, as for the rest of Renfe | The separate NAP "Renfe FEVE" file no longer exists, and none is needed. |

## OUIGO: the NAP history file of 2026-08-20

The NAP dataset 1515 "Ouigo" (organisation 583, operator 1946 "OUIGO Espana") still serves file 1766 as current:
`fechaHasta` 2026-12-12, 69 trips, metadata unchanged since 2026-07-02. Its history has 418 entries. The newest,
id **172384**, is dated 2026-08-20 (`20260820_020221_Ouigo`, `formato: gtfs-zip`).

**Download.** `GET /api/v2/fichero/172384/descarga/historico` returned 200 and a 15-minute S3 link. The file:
59,666,129 bytes, sha256 `62306064ec93b08fc0c49cffeeca3352321fffe4d84a3c8d6197428fbe88cb41`.

**(a) It does not contain a current, valid timetable, and it is not GTFS.**
- There is no `feed_info.txt`, `calendar.txt`, `stops.txt` or `trips.txt`. The zip holds 11 `SKDUPD.20260818223706_*.r`
  files, a `TSDUPD.20260818223706.r` station file and a "MERITS Statistics Report" (`report.html`, `.kmz`). In all,
  621 MB unpacked. These are UIC MERITS EDIFACT messages (`UIH+TSDUPD:D:04A`).
- **It is the whole MERITS integrated timetable, not OUIGO's.** It has 1,091,603 services from 34 countries, Austria to
  Ukraine, and is dominated by DB, ÖBB and others. In Spain it has Renfe products and iryo (brand 271, "iryo (mode=high
  speed train)"). No segment names OUIGO.
- **Validity: 2026-08-11 to 2026-12-12** (`HDR+81+273:2026-08-11/2026-12-12`; the report says "Data validity:
  2026-08-10 – 2026-12-12"). None of its service periods ends after 2026-12-12. It therefore has **no service on
  2026-12-17 or later**: it ends on the same day as file 1766.
- So trip and stop counts for OUIGO, matching to `ROD_` stations and the use of `trip_short_name` were not needed:
  there is no GTFS and no current day to check.

**(b) Its licence does not clearly permit reuse.**
- The NAP dataset has no licence of its own (`metadatos: []`), so the NAP licence
  ([licencia-datos](https://nap.transportes.gob.es/licencia-datos), read 2026-12-17) would apply. That licence says
  that where data comes from another original source, the **more restrictive** licence prevails.
- MERITS data is UIC's paid product. Its general terms grant a revocable, non-transferable licence, subject to
  payment, and forbid passing on the integrated timetable "as such"
  ([UIC MERITS product terms](https://img6.uic.org/IMG/pdf/merits_product_user_general_terms_and_conditions_v2.pdf)).
  Carriers supply data to UIC under a separate agreement.
- The file carries no licence text from UIC or from the 34 countries' railways.
- **Conclusion:** the file looks like a MERITS licensee's export published under OUIGO's dataset, probably by mistake.
  Vialo cannot rely on the NAP licence for it.

**(c) It cannot be safely integrated.** It is expired, it is not OUIGO's data, it is not GTFS and its reuse rights are
doubtful. **Not integrated.** Vialo keeps reading only file 1766, which `skipIfExpired` leaves out. The download was
deleted after inspection, and nothing from it is in the repository.

## iryo

| Source | Checked 2026-12-17 | Result |
|---|---|---|
| NAP operators (`/api/v2/operador/nombre/iryo`, with key) | 200 | Operator **3501 "Iryo"** (url iryo.eu) with **`conjuntosDatos: []`**: registered, no dataset |
| NAP organisations (`/api/v2/organizacion/nombre/iryo`, "Intermodalidad") | 404 | No iryo organisation publishes |
| NAP catalogue (`/api/v2/conjunto-dato`, all 172 datasets) | 200 | No dataset names iryo or Intermodalidad de Levante |
| datos.gob.es (`/apidata/catalog/dataset/title/iryo`, `/keyword/iryo`) | 200 | 0 datasets |
| data.renfe.com CKAN (`package_search?q=iryo`) | 200 | 0 datasets |
| MERITS export above | – | Contains iryo services (brand 271), but expired and not openly licensed: not a source |
| iryo.eu | not retried | 403 to automated requests on 2026-12-16 ([iryo.md](iryo.md)) |

- **Timetable**: none official and open.
- **Real-time**: none.
- **Credentials**: none would help. The NAP key Vialo uses shows that no iryo dataset exists.
- **Licence and validity**: not applicable.
- **Unofficial GTFS**: the community GTFS (`mdb-3645`, `is_official = False`) stays excluded and is never presented as
  official.

## Ex-FEVE (Renfe Cercanías AM, narrow-gauge regional trains)

### Sources

| Source | Checked 2026-12-17 | Result |
|---|---|---|
| NAP file 1131 "Renfe FEVE" (the old `api/Fichero/download/1131`) | `GET /api/v2/fichero/1131/descarga`: **404** "No se ha encontrado un fichero para el id '1131'" | Gone |
| NAP catalogue and RENFE's datasets (`/conjunto-dato/organizacion/52`) | 200 | Only 929 "Cercanías Renfe" and 897 "Media, Larga Distancia y AVE"; operators 1721 "FEVE" and 630 "RENFE RAM" have no dataset |
| MobilityData `mdb-2717` (mirror of NAP 1131) | public CSV | `status: inactive` (last mirrored copy expired 2026-05-13, see the 2026-12-16 research) |
| datos.gob.es "Horarios de Feve" (`ea0003337-horarios-de-feve1`, issued 2019) | 200 | Points to a data.renfe.com zip that returns **404**; no licence or dates listed |
| data.renfe.com CKAN (`package_search?q=feve`, `package_list`) | 200 | No FEVE timetable. Only `listado-estaciones-feve` (2021, CC-BY-4.0), passenger counts (2020) and the current national files |
| Renfe AV/LD/MD GTFS (`ssl.renfe.com/gtransit/Fichero_AV_LD/google_transit.zip`, CC-BY-4.0, built 2026-12-17 01:08) | file in hand | **Has the ex-FEVE regional trains** (below) |
| Renfe Cercanías GTFS (`ssl.renfe.com/ftransit/Fichero_CER_FOMENTO/fomento_transit.zip`, CC-BY-4.0, built 2026-12-16 04:08) | file in hand | **Has the ex-FEVE Cercanías lines** (below) |
| Renfe GTFS-RT (`gtfsrt.renfe.com`, open, no key) | sample 09:12Z | Live on these lines (below) |

**No credentials are needed and none are missing.** Both files are the open Renfe downloads Vialo already loads.

### Timetable: what the two Renfe files hold

Renfe's station list (`estaciones.csv`) flags 237 stations as metre gauge, in A Coruña, Lugo, Asturias, Bizkaia,
Cantabria, Burgos, Palencia and León. **All 237 are served by trips in these files.** Cartagena–Los Nietos's stations
are not flagged in that list, but its line is in the Cercanías file.

- **AV/LD/MD file** (calendar 2026-12-13 to 2027-09-29), routes `…VRFV` ("Media Distancia (ancho métrico)"):
  - 81 trips, 24 of them running on Thursday 2026-12-17;
  - corridors: Santander–Bilbao La Concordia, Oviedo–Llanes, Oviedo–Santander, Ferrol–Ribadeo, Ferrol–Oviedo,
    Bilbao–León (FEVE-León, through Guardo and Cistierna), plus Santander–Marrón and Bilbao–Karrantza (none running
    on 2026-12-17).
- **Cercanías file** (calendar 2026-12-16 to 2027-01-14). Trips running on 2026-12-17:

| Núcleo | Line | Trips |
|---|---|---|
| 20 Asturias | C4 Gijón–Cudillero | 32 |
| 20 Asturias | C5 Gijón–Pola de Laviana | 34 |
| 20 Asturias | C6 Oviedo–Infiesto | 74 |
| 20 Asturias | C7 Gijón/Oviedo–San Esteban, Oviedo–Trubia | 37 |
| 45 | C1 Cartagena–Los Nietos | 44 |
| 46 Ferrol | C1 Ferrol–Ortigueira | 34 |
| 47 León | C1 Asunción-Universidad–Cistierna/Guardo | 31 |
| 47 León | Renfe's own "BUS" route León (FEVE-León)–Asunción-Universidad | 30 |
| 60 Bilbao | C4 Bilbao La Concordia–Balmaseda/La Calzada | 56 |
| 60 Bilbao | C5 Bilbao La Concordia/Aranguren–Karrantza | 17 |
| 62 Santander | C2 Santander–Cabezón de la Sal | 104 |
| 62 Santander | C3 Santander–Liérganes | 78 |

Vialo loads both files whole (`includeRouteIdPattern: null`), under `LD_` and `ROD_`, so these trips are already in
boards and plans. The "BUS" route is how Renfe's file serves the León city section by road; Vialo shows it as Renfe
publishes it.

### Real-time

Sampled at 09:12Z on 2026-12-17:
- **Cercanías trip updates**: 424 entities, all matched to the timetable. 54 are on the lines above: 20 C4/C5/C6/C7,
  45 C1, 46 C1, 47 C1, 60 C4/C5, 62 C2/C3.
- **Vehicle positions**: the same 54 trains.
- **Alerts**: 49 route selectors, all on 60 C4/C5. No alert was seen for the other núcleos, which matches
  [spain-rail.md](../spain-rail.md) ("none seen" for 20, 45–47 and 62).
- **AV/LD trip updates**: 243 entities, 242 matched. 8 are `VRFV` trains, so the regional trains carry Renfe's
  one-delay-per-train data like any Media Distancia train.

The freshness and matching rules are Renfe's, as in [coverage-matrix.md](../coverage-matrix.md). This was one sample;
it shows that data exists, and is not a guarantee.

### Not covered

- **Tourist trains** (Transcantábrico, Costa Verde Express): no open source.
- Any metre-gauge service Renfe leaves out of both files: none was found among the 237 flagged stations.

### Proposal

Nothing to integrate. The only change is the coverage text: `coverage_report` used to say that ex-FEVE lines such as
Bilbao–Santander were not covered "because their NAP file needs a key". That was wrong. They are covered, and the
NAP file is gone.

## Scripts and data

- Analysis scripts are in the session scratchpad: `merits_scan.py`, `nap_catalog.py`, `feve_coverage.py`,
  `feve_routes.py`, `stop_trips.py`, `rt_feve.cjs`, `rt_ld_feve.cjs`.
- No downloaded data is committed.
- Re-check when the NAP publishes a new OUIGO file (dataset 1515), or an iryo dataset appears under operator 3501.
