# Test fixtures — sources and licences

The public tree carries two kinds of test data:

- **Real published data, unmodified — Renfe only.** Two subsets of the Renfe Cercanías timetable,
  rows copied byte for byte (Renfe's padding quirks included), and Renfe GTFS-RT snapshots recorded
  on **2026-12-11**. The snapshots are Renfe's national feeds (every Cercanías núcleo, not only
  Rodalies de Catalunya). Renfe's dataset pages state CC BY 4.0, and its portal terms list copying,
  distribution and extraction among the permitted uses ([`../../docs/data-licensing.md`](../../docs/data-licensing.md) §1). They are shared here under **CC BY 4.0**, not
  under the code's MIT licence. Origen de los datos: Renfe Operadora. Full terms: [`../../NOTICE`](../../NOTICE).
- **Synthetic data:** an invented demo region (`region-demo/`), an invented fare network generated
  in code (`../fares/synthetic-network.ts`), and payloads in the FGC and TMB formats written
  inside the tests with invented ids, names, times and texts.

**No ATM, FGC, TMB or AMB rows, captures or responses are here.** Their published terms do not clearly allow
redistributing copies or extracts, so those fixtures (the ATM GTFS subset and fare tables, the FGC
snapshots, and synthetic TMB/AMB responses that kept real relationships and counts) are kept by the
maintainer only and run with `npm run test:maintainer`. Reasons, per source: [`../../docs/data-licensing.md`](../../docs/data-licensing.md).
The public suite (`npm test`) does not need them.

| Path | What | Source | Licence / terms |
|---|---|---|---|
| `gtfs-slice/renfe-cercanias/` | Subset of Renfe Cercanías GTFS (Rodalies lines R2, R2N, R2S, R4, RT2, service date 2026-12-11), rows unmodified (see `gtfs-slice/README.md`) | https://data.renfe.com/dataset/horarios-cercanias, downloaded 2026-12-11 | CC BY 4.0 — "Origen de los datos: Renfe Operadora"; no endorsement (https://data.renfe.com/legal) |
| `rt/renfe_*.pb` | Two recorded snapshots each of Renfe GTFS-RT trip updates, alerts, vehicle positions (2026-12-11 ~20:45Z), unmodified | gtfsrt.renfe.com (data.renfe.com datasets horarios-viaje-cercanias, incidencias-avisos, ubicacion-vehiculos) | CC BY 4.0 — "Origen de los datos: Renfe Operadora" |
| `rt/static-rows/base/renfe/` | Source lines, byte for byte, of the Renfe stops, routes, trips, stop_times and calendars the Renfe snapshots reference (Rodalies de Catalunya routes `51T…`: 103 routes, 84 trips, 30 calendars). `test/realtime/fake-store.ts` reads them as ingest does (trimmed, ids prefixed `ROD_`) | Renfe Cercanías GTFS (as above) | CC BY 4.0, as above |
| `evidence-manifest.json` | Release-evidence manifest for the public tree: SHA-256 of two of the six Renfe captures (the ones the evidence tests pin), and the required test files with minimum test counts (`npm run test:evidence`) | — (project file) | MIT (code) |
| `spain-rail/` | Renfe national slice for the spain-rail region: `rt/*.pb` five GTFS-RT snapshots (AV/LD/MD trip updates and vehicle positions; Cercanías trip updates, vehicle positions, alerts) fetched together on 2026-12-16 17:40:13Z, **unmodified**; `renfe-ld/` and `renfe-cercanias/` the GTFS rows of every trip those snapshots mention (plus the same AV/LD numbers' other trips of 15–17 Dec) with their stops, routes and calendars, plus the Cercanías routes the recorded alerts name (rows only, no trips); `estaciones.csv` the station-register lines of those stops, original bytes (Windows-1252). GTFS rows: Renfe's trailing space padding removed, otherwise unmodified. Rebuilt by `scripts/slice-spain-rail-fixture.py` | ssl.renfe.com Fichero_AV_LD, Fichero_CER_FOMENTO, Fichero_estaciones; gtfsrt.renfe.com (data.renfe.com), downloaded 2026-12-16 | CC BY 4.0 — "Origen de los datos: Renfe Operadora"; no endorsement |
| `region-demo/` | **Synthetic** feed, invented for the region-seam test | none | no third-party data |

Changes to the Renfe data: none to the copied rows; the subset selects lines and one service date.
The fixture store used by the public tests (`buildRenfeFixtureStore()` in
`test/helpers/store-fixture.ts`) ingests only this Renfe subset with the real Catalonia region
configuration.
