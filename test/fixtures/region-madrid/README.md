# region-madrid — SYNTHETIC feeds in the CRTM and EMT GTFS formats

Every id, name, coordinate and time here is **invented**. No row comes from a CRTM, EMT or EMT Fuenlabrada
feed (their data may not be published in this repository: docs/data-licensing.md, docs/madrid.md). The
files only follow the **format** of the official feeds, so the Madrid region config is exercised as it is
in production:

| folder | format of | what it reproduces |
|---|---|---|
| `interurbanos/` | CRTM M89 (interurban buses) | route ids `8__…` and night `8_N_…`, stops `par_8_…`, an interchange station `est_90_…` with a child stop, agency always `CRTM`, a header-only `fare_attributes.txt` |
| `urbanos/` | CRTM M9 (urban buses outside Madrid city) | a `stops.txt` **byte-identical** to `interurbanos/`, route ids `9__…` and the odd `9_i_…`, a stop shared with an interurban line |
| `metro-ligero/` | CRTM M10 (Metro Ligero) | route `10__…`, a station `est_10_…` with a platform `par_10_…` and two entrances `acc_10_…` (one step-free); a station `est_10_993` with an entrance and no platform, as CRTM publishes most Metro Ligero stations |
| `arcgis-m4/` | CRTM ArcGIS layer M4_Red (Estaciones, Accesos), JSON | invented ids `4_99…`, real place names and approximate public coordinates: two Sol records under one interchange, Moncloa, Plaza de Castilla, a member of the interurban fixture's interchange `est_90_991` (so that station row is merged, as at the real Moncloa or Avenida de América), entrances with `ACCESOMINUSVALIDOS` S / N / A / R / empty, and one placeholder record without a name or line |
| `metro-stations/` | stops-only GTFS | **generated** from `arcgis-m4/` by `src/regions/madrid-metro-stations.ts` (a test checks it is identical) |
| `emt/` | EMT Madrid | bare numeric ids, route `001` (short name `1`) and route `361` (short name `001`), every run in `stop_times.txt` **and** in an overlapping headway band in `frequencies.txt`; two stops without lines (`74` "Tarragona", `75` "Prueba - Manresa") named after Catalonia stations, for the cross-region name tests (`test/mcp/router-names.test.ts`) |

Times are for weekdays (service date 2026-12-11 of the real Renfe slice, `../gtfs-slice/renfe-cercanias-madrid/`).
The stop `par_8_99101` is about 50 m from Renfe's Móstoles-El Soto and EMT stop `72` about 50 m from
Madrid-Atocha Cercanías, so journeys can combine the networks.
