# Data licensing record — what this repository may carry

This file records, for each data source, what its published terms say about redistributing data
in a repository like this one, and what the project decided. It is a reading of public pages by a
contributor, **not legal advice and not a legal conclusion**. Where the terms do not answer the
question clearly, the data was removed from the public tree (the conservative default).

Terms were read on **2026-12-14** (pages linked below). Quotes are short excerpts; read the full
pages before relying on them.

Two kinds of statement are kept apart:

- **VERIFIED** — the publisher's own page states the permission in so many words.
- **UNRESOLVED** — the terms are silent, conditional or contradictory on the question; any answer
  would be an interpretation. Data in this group is **not** in the public tree.

## Runtime use and redistribution are separate questions

This record is about what **this repository** may carry. The server itself does not redistribute
data: whoever runs it downloads the timetables (`npm run ingest`) and fetches the live feeds from
the publishers, under the publishers' terms, for their own deployment. So an operator whose
fixtures are kept out of the public tree (ATM, FGC, TMB, AMB) still works at runtime, and every
answer built from their data credits its sources. Whether a particular deployment meets each
publisher's terms is for its deployer to check; Vialo being free and non-commercial does not by
itself settle that.

**Transport cards** (`src/regions/cards.ts`): facts about each card, read on public pages of
operators, councils and the press and written in our own words, with the names of menus and buttons
as the pages have them. No timetable, fare table or image of theirs is copied. How they are checked:
[cards.md](cards.md).

## Summary

| Source | Redistribution of copied / extracted rows | Public tree | Maintainer-only (not published) |
|---|---|---|---|
| Renfe Cercanías (static GTFS + GTFS-RT) | **VERIFIED** (CC BY 4.0 on the dataset pages; portal terms list copy, distribution, modification, extraction) | `test/fixtures/gtfs-slice/renfe-cercanias/`, `test/fixtures/gtfs-slice/renfe-cercanias-madrid/`, `test/fixtures/rt/renfe_*.pb`, `test/fixtures/rt/static-rows/base/renfe/` | — |
| ATM aggregated GTFS (via the Spanish NAP) | **UNRESOLVED** | none | `test/maintainer/fixtures/restricted/gtfs-slice/atm/`, `…/atm-fares/`, `…/rt/static-rows/base/atm/`, `…/rt/static-rows/amb/`, `…/rt/static-rows/tmb/` |
| FGC GTFS-RT | **UNRESOLVED** (two FGC pages conflict) | none | `test/maintainer/fixtures/restricted/rt/fgc_*.pb` |
| TMB (APIs; synthetic responses keeping real pairings and counts) | **UNRESOLVED** | none | `test/maintainer/fixtures/restricted/tmb-synthetic/`, `…/rt/static-rows/tmb/served-by.json` |
| AMB (GTFS-RT; synthetic feeds keeping real references) | **UNRESOLVED** | none | `test/maintainer/fixtures/restricted/rt/amb_synthetic_*.pb` |
| ICGC municipal boundaries | not redistributed (only names and codes in `docs/coverage/`) | `docs/coverage/` (names, codes) | the boundary file is never committed |
| CRTM GTFS and ArcGIS layers (Madrid) | share-alike redistribution under the CRTM licence; **not used**: no CRTM row in the public tree (section 8) | none (synthetic feeds in the CRTM format: `test/fixtures/region-madrid/`) | — (private captures stay outside the repository) |
| EMT Madrid (GTFS, alerts, arrivals) | ODC-BY / ODbL plus MobilityLabs terms; **not used**: no EMT row or response in the public tree (section 8) | none (synthetic feeds and responses in EMT's format) | — |
| EMT Fuenlabrada | **UNRESOLVED** (no licence published) | none; not used at runtime | — |
| Synthetic data written for the tests | no third-party data | `test/fixtures/region-demo/`, `test/fares/synthetic-network.ts`, inline payloads in tests | — |

The maintainer-only paths are tracked in the development repository but are excluded from the
public candidate (see [release-checklist.md](release-checklist.md)), together with
`test/maintainer/`, `docs/reviews/` and `docs/transcripts/` (recorded tool answers built from
ATM, FGC, TMB and AMB data).

## 1. Renfe Cercanías — Renfe Operadora

- **Terms:** dataset pages [horarios-cercanias](https://data.renfe.com/dataset/horarios-cercanias),
  [horarios-viaje-cercanias](https://data.renfe.com/dataset/horarios-viaje-cercanias),
  [incidencias-avisos](https://data.renfe.com/dataset/incidencias-avisos) state
  "Licencia: Creative Commons Attribution 4.0". Portal legal page: https://data.renfe.com/legal.
- **Redistribution — VERIFIED.** The legal page allows commercial and non-commercial reuse and
  lists copying, dissemination, modification, adaptation, extraction, reordering and combination,
  with a worldwide grant of reproduction, distribution and transformation. CC BY 4.0 allows sharing
  and adapting.
- **Modified / extracted datasets — VERIFIED** (same wording).
- **Attribution:** "Origen de los datos: Renfe Operadora"; state the update date of the data;
  indicate changes (CC BY 4.0).
- **Restrictions:** do not distort the meaning; do not suggest Renfe endorses the use; keep the
  metadata (update date); Renfe excludes liability.
- **Open point (interpretation):** the legal page does not itself name CC BY; the dataset pages do.
  Both list the kinds of reuse made here (copying, distribution, extraction), so the difference does not change the decision.
- **Files:** `test/fixtures/gtfs-slice/renfe-cercanias/` (subset of Rodalies lines R2, R2N, R2S,
  R4, RT2, rows unmodified; see `test/fixtures/gtfs-slice/README.md`), `test/fixtures/rt/renfe_*.pb`
  (6 snapshots of Renfe's national Cercanías GTFS-RT feeds, every núcleo, unmodified) and
  `test/fixtures/rt/static-rows/base/renfe/` (the Rodalies `51T…` static rows those snapshots
  reference, unmodified). Changes made: selection of rows only.

## 2. ATM aggregated GTFS (incl. GTFS-Fares v2), obtained through the Spanish NAP

Two sets of terms apply.

**a) NAP licence** — https://nap.transportes.gob.es/licencia-datos

- Allows commercial and non-commercial reuse, including copying, dissemination, modification and
  extraction (VERIFIED for the NAP licence itself).
- Data shared onwards go under "el mismo tipo de licencia"; derived works that add value "pueden
  ofrecerse bajo licencias diferentes".
- Attribution: cite MITRAMS and say whether the data are raw or processed; on digital platforms
  show "Powered by MITRAMS" linking to https://www.transportes.gob.es/; keep update metadata; no
  endorsement; do not distort.
- Its final paragraph says the original source's own licence also applies, and the more
  restrictive one prevails. That sends the question to ATM's conditions.

**b) ATM / T-mobilitat open-data conditions** — https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes

- Grants free reuse under Llei 37/2007 and Llei 19/2014.
- Obligations: "El contingut de la informació no pot ser alterat"; "No es pot desnaturalitzar el
  sentit de la informació"; cite the source; state the date of the last update.
- Creative Commons is mentioned only conditionally (when a dataset says so); no licence is named
  for the GTFS feed, and the catalogue entry could not be read.
- No explicit clause on publishing copies or extracts, or on commercial use. Liability disclaimer.

- **Redistribution of copied rows — UNRESOLVED.** The NAP licence permits it, but defers to the
  more restrictive source terms; ATM's terms neither grant nor refuse it explicitly.
- **Modified / extracted datasets — UNRESOLVED** (ATM forbids altering content; whether a subset
  of unmodified rows is "altered" is an interpretation).
- **Attribution (runtime, when the server uses ATM data):** the MITRAMS and ATM lines in
  [NOTICE](../NOTICE), shown in each answer's `attribution` list (see below).
- **Decision:** every ATM-derived fixture moved to `test/maintainer/fixtures/restricted/`: the ATM
  GTFS subset and the full `stop_areas.txt`, the FGC, AMB and TMB static rows (all come from the ATM
  feed) and `served-by.json` (computed from it). The tests that need them run only in the
  maintainer suite; the public suite uses the Renfe subset and synthetic data instead.

## 3. FGC GTFS-RT — Ferrocarrils de la Generalitat de Catalunya

- The portal's dataset metadata (trip-updates, alerts, vehicle-positions and gtfs_zip datasets on
  https://dadesobertes.fgc.cat) states "Creative Commons Attribution License 4.0 (cc-by 4.0)",
  attribution "Ferrocarrils de la Generalitat de Catalunya".
- The portal's "Termes i condicions" link leads to https://www.fgc.cat/avis-legal/, which forbids
  modification, copying, reproduction, distribution and transformation without authorisation and
  allows only private, non-commercial downloads; it says it applies to information obtained through
  FGC's websites.
- **Redistribution — UNRESOLVED.** The two FGC pages say opposite things, and whether the legal
  notice covers the open-data portal is an interpretation.
- **Attribution (runtime):** "Font: Ferrocarrils de la Generalitat de Catalunya (FGC),
  dadesobertes.fgc.cat".
- **Decision:** the six recorded FGC snapshots moved to the maintainer tree. Synthetic FGC-shaped
  payloads (`test/realtime/synthetic-adapters.test.ts`) cover the fetch path publicly.
- **Also open for deployers:** the server fetches FGC data at runtime. Whether a given deployment
  may show it under these terms is the deployer's question. A deployment can switch it off with
  `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS=fgc`; the Vercel deployment (`api/mcp.js`) switches
  off FGC live data by default until its terms are resolved. (AMB was switched off the same way
  until its terms were read word for word on 2026-12-15, section 5.)

## 4. TMB — Transports Metropolitans de Barcelona

- **Terms:** https://developer.tmb.cat/docs/terms-conditions. Clause 4 grants a non-exclusive
  licence to reproduce, distribute, communicate publicly and make derivative works, covering static
  GTFS and real-time API data; reuse is limited "únicament i exclusivament per a l'aplicació i/o
  servei indicat a la sol·licitud"; do not alter or distort; cite the source and last update date
  in the application. Clause 6: termination and indemnity. Nothing about test fixtures or public
  repositories. `developer.tmb.cat/data` needs a login and was not read.
- **Redistribution of the synthetic fixtures — UNRESOLVED.** The responses in
  `tmb-synthetic/` are invented, but they keep which real lines and stops each alert named and how
  many entries the real responses had. Whether those pairings and counts are TMB content limited to
  the registered application is an interpretation.
- **Attribution (runtime):** "Font: TMB", with TMB's response time (arrivals) or the fetch time
  (alerts).
- **Derived counts and pairings in the docs — UNRESOLVED, removed.** The measured TMB results
  (alert selectors matched per feed, alerts and buses per response, which alert named which line or
  stop) were in the public docs and in the coverage baseline. On 2026-12-14 they were replaced by
  outcomes only ("metro alerts passed the 90% gate, bus alerts did not"), in
  `src/regions/catalonia.coverage-baseline.json`, `src/regions/catalonia.ts`, the README,
  `docs/realtime-sources.md`, `docs/entity-resolution.md` and `docs/tmb-credentials.md`.
  `test/realtime/review3-low.test.ts` (L11) checks that none comes back into the baseline or the
  operator text the server shows; the docs were checked by hand on 2026-12-14. The measured counts
  stay pinned on the real data by the maintainer suite.
- **Decision:** `tmb-synthetic/` and the TMB static rows moved to the maintainer tree. Public tests
  of the TMB parsers use payloads written from the published format with invented lines and stops
  (`test/realtime/review3-low.test.ts`, `test/realtime/synthetic-adapters.test.ts`,
  `test/realtime/service.test.ts`). Real TMB captures were never public.

## 5. AMB — Àrea Metropolitana de Barcelona

Read word for word on **2026-12-15** (the pages' own text, not a summary). Quotes in Catalan, as
published, with an English gloss.

- **Dataset pages.** Both real-time datasets carry the same licence line:
  - "Servei GTFS Real time autobusos"
    (https://www.amb.cat/ca/web/area-metropolitana/dades-obertes/cataleg/detall/-/dataset/servei-gtfs-real-time-autobusos/6332347/11692):
    "temps real de pas, per les parades, dels autobusos de l'AMB (excepte els de TMB)";
    "Freqüència d'actualització: Cada 30 segons"; "Font de les dades: AMB Informació";
    "Llicència: Autorització segons Llei 37/2007".
  - "Servei GTFS Alertes"
    (https://www.amb.cat/ca/web/area-metropolitana/dades-obertes/cataleg/detall/-/dataset/servei-gtfs-alertes/10869345/11692):
    "Alertes del servei de transport d'autobusos de l'AMB (excepte autobusos TMB)";
    "Font de les dades: AMB Informació"; "Llicència: Autorització segons Llei 37/2007".
- **Conditions of use** (https://www.amb.cat/web/area-metropolitana/dades-obertes/condicions-d-us).
  The licence named on the dataset pages is the first of the options listed there:
  - "Segons el tipus de dades facilitades per baixar, l'usuari s'acollirà en cada cas a
    l'autorització, llicència o condició clarament establerta per a cada conjunt de dades:
    Autorització lliure i gratuïta de reutilització de la informació pública segons la Llei
    37/2007." (Each dataset states its own authorisation or licence; this one is the free, no-cost
    authorisation to reuse public-sector information under Spanish law 37/2007.)
  - The other options on that page, CC BY 4.0 and, "En el cas de dades on hi ha participació de
    tercers", CC BY-ND 4.0, are not the ones these two datasets name.
  - Obligations: "Que el contingut de la informació no sigui alterat. Que no es desnaturalitzi el
    sentit de la informació. Que se'n citi la font i que compleixi amb els requisits establerts en
    la llicència d'ús de les dades. Que s'esmenti la data de l'última actualització." (Do not
    alter the content; do not distort its meaning; cite the source; state the date of the last
    update.)
- **Runtime use — VERIFIED.** The dataset pages authorise reuse under Llei 37/2007, whose purpose
  is the reuse of public-sector information by third parties for commercial or non-commercial
  ends. No key, registration or rate limit is stated. How the server meets the four obligations:
  - not altered: predicted times are shown as published; alert text is only decoded from HTML
    character references ("Pla&ccedil;a" → "Plaça"); delays are computed by the server
    (predicted − scheduled) and labelled as derived;
  - meaning not distorted: AMB data is used as live only when it matches the timetable (the 90%
    gate) and is fresh; otherwise the answer says scheduled-only and why;
  - source: every answer that fetched AMB data lists "Font: Àrea Metropolitana de Barcelona (AMB)."
    (AMB Informació, named on the dataset pages, is AMB's information company);
  - last update: every real-time answer carries the feed's own timestamp (`feedTimestamp`).
  This is a reading of the published terms, not legal advice.
- **Redistribution of the synthetic feeds — UNRESOLVED.** `amb_synthetic_*.pb` invent every
  prediction and text but keep real trip, route and stop references, which resolve against AMB rows
  taken from the ATM feed (section 2).
- **Attribution (runtime):** "Font: Àrea Metropolitana de Barcelona (AMB)".
- **Decision (runtime):** AMB live data is on in every deployment, the Vercel one included since
  2026-12-15.
- **Decision (repository):** the synthetic feeds were moved to the maintainer tree with the AMB static rows. An AMB alert quoted as an
  example in the README (its stop and the lines its text named) was replaced by a generic example.
  No AMB real-time observations are published either: the coverage baseline and
  `docs/entity-resolution.md` give AMB's results as outcomes (status `verified-trip-level`, no
  counts, rates, delays or feed times; guarded by `test/coverage/amb-outcomes.test.ts`).

## 6. ICGC municipal boundaries

- CC BY 4.0, attribution "Font: Institut Cartogràfic i Geològic de Catalunya (ICGC)", as recorded
  in [NOTICE](../NOTICE) on 2026-12-13 (the licence page was not re-read on 2026-12-14). The
  boundary file downloaded again on 2026-12-14 was byte-identical (sha256 `d27b31e0…`). It is not
  committed; `docs/coverage/` carries municipality, comarca and province names and codes.

## 7. Derived figures in the public tree

The public tree holds no third-party rows or captures other than Renfe's, but it does hold figures
this project computed from ATM and FGC data (AMB: outcomes only, section 5; TMB: section 4):

- `docs/coverage/`: per municipality and operator, counts of stops and routes and support levels,
  computed from the ingested store (ATM + Renfe) and ICGC boundaries. Configured operators are
  named; every other agency appears only by its ATM agency id, because some agency names in the
  ATM feed are names of private individuals (sole-trader licence holders). No GTFS rows,
  coordinates or timetables. Generated from store `90687bd97997` (the file ingested on 2026-12-12);
  `npm run coverage:geo -- --check` reproduces it exactly from that file. Regenerated by `npm run coverage:geo`; can be left out of
  the public tree without breaking the build or the tests.
- `src/regions/catalonia.coverage-baseline.json` and the tables in `docs/entity-resolution.md`
  and `docs/realtime-sources.md`: how many real-time trips, stops, stop-time updates and alert
  selectors of Rodalies and FGC matched the timetable, and the live share of running service.
  The server reports the baseline in `coverage_report`.
- Other figures in `docs/entity-resolution.md` measured on ATM and FGC data: the number of FGC
  alert selectors of one form in a recorded snapshot.
- Stop ids, stop names and line names from the ATM feed used as examples in docs and code
  comments (e.g. `TMB_2.108.698907`, "Gran Via - Bilbao").

Real-time values from FGC captures (trip ids, predicted times, delays of single trips) are not
reproduced in the public docs, and no AMB real-time observation is.

Whether publishing such figures needs anything beyond the attribution above is **UNRESOLVED**.
They are kept public pending the maintainer's decision. TMB's are the exception: its terms limit
reuse to the registered application, so its counts and pairings were removed (section 4).

## 8. Madrid: CRTM, EMT Madrid, EMT Fuenlabrada (read 2026-12-16)

Recorded in the Madrid research report of 2026-12-16 from each publisher's page; summary in
[madrid.md](madrid.md#sources-and-licences-re-validated-2026-12-16).

- **CRTM**, "Licencia de datos abiertos y estáticos", https://www.crtm.es/licencia-de-uso/ (VERIFIED): static downloads,
  commercial and non-commercial reuse; cite CRTM and say whether the data is raw or processed; on apps and websites
  "Powered by CRTM" with a link; redistributed data under the same licence (share-alike); keep update dates; no
  endorsement implied. Silent on APIs, real time and widgets: the widgets service is not used. Registration is
  recommended, not required, and was not done.
- **EMT Madrid**, MobilityLabs terms, https://mobilitylabs.emtmadrid.es/sip/terms-of-use (VERIFIED): reuse allowed with
  "Powered by EMT de Madrid"; dynamic data needs a personal identifier EMT may block; data obtained must be deleted when
  the agreement ends (live data is kept in memory only). Dataset pages add ODC-BY (GTFS) and ODbL (alerts, arrivals).
  Whether a personal key may serve a public audience is **UNRESOLVED**: the terms do not say.
- **EMT Fuenlabrada**: no licence is published with its Optibus feeds (**UNRESOLVED**). Not enabled.

Public tree: no CRTM or EMT row, capture or response; fixtures are synthetic, written from the official formats. Real
captures used during development stay outside the repository. Figures derived from CRTM and EMT data are outcomes and
aggregate counts only (`docs/madrid.md`, `src/regions/madrid.coverage-baseline.json` for Renfe, `docs/perf-baselines.md`).

## 9. Castilla y León (2026-12-25)

- **Salamanca urban buses**, dataset 1389 of the Spanish NAP through the Mobility Database mirror `mdb-2823`: the NAP licence of
  section 2a, with the MITRAMS credit. Any terms of the operator itself were not read: its website excludes robots.
- **AvilaBus, Avanza Soria, Autocares Viagón, Autos Álvarez and Ancebus**: NAP files through the mirrors `mdb-2772`, `mdb-2818`,
  `mdb-2786`, `mdb-2787` and `mdb-2795`: the same licence and credit.
- **AUVASA** (Valladolid), GTFS and GTFS-RT: CC BY 3.0 ES, credit "Fuente: AUVASA" (https://www.auvasa.es/empresa/datos-abiertos/).
- **Cercanías León**: Renfe's Cercanías files, CC BY 4.0, as in the other regions.
- **Burgos** (`https://www.aytoburgos.es/GTFS/Google_transit.zip`): no licence is published with the file, and the site's legal notice
  forbids copying its contents for public use without written permission (**UNRESOLVED**). Not used.
- **Decision:** no row of these feeds is in the public tree; the fixtures are synthetic, written from the formats. Figures derived
  from them are aggregate counts only ([castilla-y-leon.md](castilla-y-leon.md)).

## Runtime attribution

The terms ask that the source (and the update date) be cited where the data is shown. An MCP
server cannot see where its answers end up, so:

1. Every tool answer but `transport_card`'s, which uses none of these sources, carries
   `attribution`: the credit lines (NOTICE wording) of every feed of the timetable store the
   answer was computed with (store-wide: an answer may draw on stop names, lines or fares of
   any of them), and of each operator whose real-time payload was fetched for
   it, even when that payload was then judged stale or unmatched. Error answers the server builds
   carry them too; arguments the MCP SDK rejects before the tool runs (schema validation) get the
   SDK's plain error, with no credits, because no data was used.
   Input the client sent and the answer echoes back is not read. Update dates are already in each answer's provenance
   (`sourceLastModified`, `feedTimestamp`). Configured per region (`RegionConfig.attribution`);
   built in `src/mcp/attribution.ts`; tested in `test/mcp/attribution.test.ts`.
2. The server instructions tell agents that the publishers' terms require these lines to be shown with
   their data, and to end a reply with one short "Sources:" line naming them.
3. Deployers should also show the full NOTICE wording, including "Powered by MITRAMS" with its link,
   on a page their users can reach (README, "If you deploy this server").

No attribution requirement beyond the quoted terms was added.
