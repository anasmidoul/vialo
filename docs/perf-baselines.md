# Store performance baselines

Measured by `scripts/perf-baseline.ts` on **2026-12-12** — darwin arm64 (27.0.0), Apple M1 × 8, 8 GB RAM, Node v24.22.1.
The machine was shared with other work: every figure in the ingest, serving and latency sections is
the median of 2 repeats (latency: median of the per-repeat medians / p95s).
Store `90687bd97997` (schema ws-a.5), built 2026-12-12T21:24:32.071Z.
Re-run with `npx tsx scripts/perf-baseline.ts` (add `--skip-ingest` to only re-measure queries).

## Full ingest (ATM 95 MB zip + Renfe Cercanías 16 MB zip, streamed from the zips)

| metric | value |
|---|---|
| wall clock (child process, incl. tsx startup) | 50.6 s |
| ingest duration (in-process) | 50.3 s |
| **peak RSS** (`/usr/bin/time -l`) | **302 MB** |
| peak RSS (child `process.resourceUsage().maxRSS`) | 302 MB |
| input (uncompressed text, shapes skipped) | ~575 MB ATM + ~300 MB Renfe |
| runs (median shown) | 2: wall 45.6 / 50.6 s, peak RSS 302 / 277 MB |
| DB size (served store) | 425.1 MB |

Peak RSS is bounded by design: SQLite page cache capped at 64 MiB during the build, one trip's
stop_times buffered at a time, and the only JS structures that grow with the feed are the stop-id
registry (~40k entries) and the (stop, route) pair set.

### Row counts

| table | rows |
|---|---|
| stops | 40161 |
| routes | 2539 |
| trips | 241329 |
| stop_times | 4543538 |
| connections | 4302205 (dropped 4 with arrival < departure) |
| footpaths (directed) | 378780 |
| services | 12658 |
| calendar_dates | 1254744 |
| stop_areas | 68089 |

### Per feed (kept / filtered[/ merged])

| feed | time | routes | trips | stop_times | stops (kept / filtered / merged) | interpolated times | frequency trips |
|---|---|---|---|---|---|---|---|
| atm | 22.5 s | 2436 / 11 | 200707 / 17401 | 4064527 / 327869 | 40100 / 0 / 0 | 719017 | 218 |
| renfe-cercanias | 9.8 s | 103 / 185 | 40468 / 93102 | 479011 / 1346478 | 61 / 943 / 149 | 0 | 0 |

## Serving

| metric | value |
|---|---|
| RSS before open | 21 MB |
| RSS after open (stop-id index loaded) | 62 MB |
| RSS steady state after all benchmarks | 293 MB |
| open time | 112 ms |
| fareTables() first load (cold, median of 5) | 29.6 ms |

### In-process memory after the benchmarks

After the benchmarks and a forced full GC: **RSS 294 MB**, of which V8 heap
28 MB used / 158 MB reserved, plus 18 MB external (Buffers / ArrayBuffers).
The remainder (≈136 MB) is native: SQLite page cache (32 MiB cap), the
mmap'd DB pages touched by the queries (file-backed, reclaimable by the OS) and Node itself.
V8 heap right after one `connectionsInWindow` call (3 h, ≈283k connections) started from a collected
heap, max of 10 calls: **61 MB** (live result + that call's garbage).

The before/after note on the `connectionsInWindow` memory fix is under "Server memory at rest".

## Warm query latency (200 runs each, after 20 warm-up runs, × 2 repeats)

| query | median | p95 | max |
|---|---|---|---|
| getStop (random id) | 0.015 ms | 0.587 ms | 1.043 ms |
| findStopsByCode (random code) | 0.028 ms | 0.587 ms | 3.263 ms |
| nearbyStops 500 m @ Pl. Catalunya, limit 50 | 0.126 ms | 0.179 ms | 1.092 ms |
| searchStopsByName (10 queries, limit 10) | 0.756 ms | 1.645 ms | 2.667 ms |
| departuresAtStops Sants (Renfe+metro) 1 h | 0.965 ms | 1.126 ms | 1.437 ms |
| routesServingStops (3 stops) | 0.100 ms | 0.114 ms | 0.178 ms |
| footpathsFrom (random stop) | 0.013 ms | 0.019 ms | 0.227 ms |
| connectionsInWindow Mon 07:00–10:00 (3 h) | 174.162 ms | 198.214 ms | 290.368 ms |

`connectionsInWindow` for Monday 07:00–10:00 returns **283,068** connections
(all of Catalonia, including previous-day trips past midnight).

Thresholds asserted by `test/perf/store.perf.test.ts` (`npm run test:perf`) are these numbers with
generous headroom for a loaded machine. That suite also EXPLAINs every hot query against the real
store, and `test/perf/ingest-memory.perf.test.ts` ingests a synthetic ≈330 MB feed (2M stop_times
≈ 80 MB, plus a ≈250 MB shapes.txt that must be skipped) in a child process under a 160 MB V8 heap
cap, with budgets on peak heap, peak RSS and peak RETAINED off-heap memory (Buffers, sampled after a
forced GC). Its negative controls keep stop_times resident as one string (fails: heap OOM) and as one
Buffer streamed out in 1 MB slices (fails: off-heap budget). It does not prove that every
non-streaming design fails (e.g. data parked in native memory). The real-store suite skips when no store is built; set
**`TRANSIT_MCP_REQUIRE_STORE=1`** (release checks) to make a missing store a failure instead.

## Journey planner

Measured by `scripts/planner-bench.ts` on **2026-12-12** — darwin arm64 (27.0.0), Apple M1 × 8, 8192 MB RAM, Node v24.22.1.
Store `90687bd97997`, query date 20261211, in-process CSA (`src/journey/csa.ts`), default region planner config
(3 h window, ≤ 4 transfers, up to 3 alternatives incl. re-runs). 10 O/D pairs × 2 departures = 20 queries,
3 timed runs each after one warm-up. Latency includes the store's `connectionsInWindow` fetch.

| metric | value |
|---|---|
| queries with ≥ 1 itinerary | 20 / 20 |
| **median latency** | **250 ms** |
| **p95 latency** | **289 ms** |
| max latency | 331 ms |
| median connections scanned (all rounds and re-runs) | 1262855 |
| **peak RSS** (process maxRSS) | **364 MB** |

Real-time recompute on this store (recorded feeds, strict region config):

| check | result |
|---|---|
| renfe-rodalies feed | coverage **live**, trip resolution 100 % |
| fgc feed | coverage **live**, trip resolution 100 % |
| ROD_71708 → ROD_79004 @ 21:46 | scheduled: R2 `ROD_5144V25464R2`, arr 22:13 — **live: walk → S8 (FGC) → walk → L1 (TMB) → walk, arr 22:29** |
| ROD_71801 → ROD_71708 @ 21:40 | scheduled: R2 `ROD_5144V28389R2`, arr 21:51 — **live: R2 `ROD_5144V28558R2`, arr 22:02** |

| O/D | depart | median ms | connections fetched | scanned | itineraries | best |
|---|---|---|---|---|---|---|
| Sant Cugat Centre → Sants Estació | 08:00 | 280 | 272346 | 1491170 | 3 | 33 min, 1 tr |
| Sant Cugat Centre → Sants Estació | 18:30 | 245 | 250921 | 1266753 | 3 | 34 min, 1 tr |
| Sabadell Nord → Barcelona - Plaça Catalunya | 08:00 | 265 | 272346 | 1322805 | 3 | 46 min, 0 tr |
| Sabadell Nord → Barcelona - Plaça Catalunya | 18:30 | 251 | 250921 | 1171187 | 3 | 46 min, 0 tr |
| Terrassa - Rambla → Diagonal | 08:00 | 249 | 272346 | 1204370 | 3 | 46 min, 0 tr |
| Terrassa - Rambla → Diagonal | 18:30 | 246 | 250921 | 1206895 | 3 | 46 min, 0 tr |
| Mataró → Barcelona Sants | 08:00 | 248 | 272346 | 1262855 | 3 | 47 min, 0 tr |
| Mataró → Barcelona Sants | 18:30 | 244 | 250921 | 1145372 | 3 | 47 min, 0 tr |
| Hospital de Bellvitge → Sagrada Família | 08:00 | 247 | 272346 | 978283 | 3 | 31 min, 3 tr |
| Hospital de Bellvitge → Sagrada Família | 18:30 | 246 | 250921 | 1365882 | 3 | 31 min, 2 tr |
| Granollers Centre → El Clot | 08:00 | 257 | 272346 | 1355989 | 3 | 43 min, 1 tr |
| Granollers Centre → El Clot | 18:30 | 246 | 250921 | 843174 | 3 | 39 min, 2 tr |
| Castelldefels → Passeig de Gràcia | 08:00 | 239 | 272346 | 738388 | 3 | 29 min, 0 tr |
| Castelldefels → Passeig de Gràcia | 18:30 | 232 | 250921 | 523533 | 3 | 29 min, 0 tr |
| Manresa-Baixador → Barcelona - Plaça Espanya | 08:00 | 259 | 272346 | 1673923 | 3 | 82 min, 0 tr |
| Manresa-Baixador → Barcelona - Plaça Espanya | 18:30 | 253 | 250921 | 1533243 | 3 | 87 min, 0 tr |
| Badalona Pompeu Fabra → Zona Universitària | 08:00 | 253 | 272346 | 1102457 | 3 | 39 min, 2 tr |
| Badalona Pompeu Fabra → Zona Universitària | 18:30 | 261 | 250921 | 1059005 | 3 | 41 min, 2 tr |
| Vilanova i la Geltrú → Trinitat Nova | 08:00 | 264 | 272346 | 1592181 | 3 | 76 min, 1 tr |
| Vilanova i la Geltrú → Trinitat Nova | 18:30 | 260 | 250921 | 1476866 | 3 | 76 min, 1 tr |
## Fares

Measured 2026-12-12 by `npx tsx scripts/fare-bench.ts --write` on the full store (90687bd97997); 300 warm runs after 20 warm-up.

| operation | median | p95 |
|---|---|---|
| single O/D fare (TMB_1.111 → FGC_AB, 3 zones, all titles) | 0.241 ms | 0.283 ms |
| title recommendation, 44 trips/month, by zone count | 1.075 ms | 1.882 ms |
| title recommendation, 44 trips/month, by O/D, under-30 declared | 0.650 ms | 0.705 ms |

FareEngine construction (indexes 68,089 stop_areas + 23,478 leg rules once): 59.4 ms. Queries never scan stop_areas (guarded by the maintainer's ATM-based perf test and, on a synthetic network of the same scale, by test/fares/perf.test.ts).
## Server memory at rest

Measured 2026-12-12 on store `90687bd97997` with `ps -o rss` on the built server (`dist/src/index.js`)
after the replay transcript scenario set (`scripts/mcp-transcripts.ts replay`: 30 tool calls incl. 14
`plan_journey` / `check_journey_disruptions` calls), 3 runs: 420 / 531 / 485 MB, median 485 MB. The spread between runs
is large (other processes, page cache): the maintainer's `docs/transcripts/replay.md` (not in the public tree), regenerated later the same day with
unchanged planner code, records one more run at 385 MB. The committed transcript of the previous store (`64d3f3c2d47f`,
same 30 calls) recorded 457 MB in one run. An earlier version of this section gave 348 MB for a smaller
22-call set; it was not re-measured when the set grew. The live run needs the network and was not repeated.

| state | RSS |
|---|---|
| store opened, no queries (Serving section) | 62 MB |
| built server after the 30 replay calls | 485 MB (420 / 531 / 485) |
| in-process, after all store benchmarks + forced GC (Serving section) | 294 MB, of which V8 heap 28 MB used / 158 MB reserved |

What remains after a GC is mostly not live JS: V8 keeps the heap it grew to reserved, and the rest
is native (SQLite page cache, capped at 32 MiB; the mmap'd DB pages the queries touched, file-backed
and reclaimable by the OS; Node itself).

Before/after (review cycle 1): the same replay set measured 406 MB on store `aa1b73917265` before
the `connectionsInWindow` fix. That version materialized every row of a 3 h window (≈283k
connections) as a JS array and pushed into boxed `number[]` columns (peak heap 159–216 MB per 10
windows). It now fetches one service at a time (`all()`, raw mode: a transient chunk of at most ≈18k
rows) into `Int32Array` columns. An intermediate `iterate()` version had the same memory profile but
was ~30 % slower and regressed the planner bench (median 338 ms, p95 777 ms), so it was replaced. An
earlier version of this section blamed the SQLite mmap window; measurement showed it accounts for
only ≈50 MB.

## Journey planner — Madrid

Measured by `scripts/planner-bench-madrid.ts` on **2026-12-16** — darwin arm64 (27.0.0), Apple M1 × 8, 8192 MB RAM, Node v24.21.0.
Store `6255b4ffe9e9` (CRTM interurban, urban, light rail + Renfe Cercanías Madrid + EMT; Metro stations without a timetable), query date 20261217,
same planner and method as the Catalonia section above. 10 O/D pairs × 2 departures = 20 queries, 3 timed runs each after one warm-up.
CPU is the process user + system time per query (one thread does the work, so it is close to the latency).

| metric | value |
|---|---|
| queries with ≥ 1 itinerary | 20 / 20 |
| **median latency** | **179 ms** |
| **p95 latency** | **220 ms** |
| max latency | 411 ms |
| median CPU per query | 181 ms |
| median connections scanned (all rounds and re-runs) | 1705093 |
| **peak RSS** (process maxRSS) | **364 MB** |

| O/D | depart | median ms | connections fetched | scanned | itineraries | best |
|---|---|---|---|---|---|---|
| Getafe-Centro → Sol | 08:00 | 184 | 344330 | 804433 | 3 | 23 min, 0 tr (C4b) |
| Getafe-Centro → Sol | 18:30 | 148 | 324781 | 794125 | 3 | 23 min, 0 tr (C4b) |
| Alcalá de Henares → Estación De Atocha | 08:00 | 171 | 344330 | 1339491 | 3 | 40 min, 0 tr (C7) |
| Alcalá de Henares → Estación De Atocha | 18:30 | 194 | 324781 | 1275173 | 3 | 40 min, 0 tr (C7) |
| Móstoles → Intercambiador de Príncipe Pío | 08:00 | 182 | 344330 | 1452512 | 3 | 43 min, 2 tr (C5 → 118 → C10) |
| Móstoles → Intercambiador de Príncipe Pío | 18:30 | 179 | 324781 | 2083123 | 3 | 44 min, 1 tr (C5 → 39) |
| ESTACIÓN-EST.ARANJUEZ → CHAMARTIN | 08:00 | 191 | 344330 | 2317365 | 3 | 62 min, 0 tr (C3) |
| ESTACIÓN-EST.ARANJUEZ → CHAMARTIN | 18:30 | 175 | 324781 | 2197600 | 3 | 62 min, 0 tr (C3) |
| Villalba de Guadarrama → Nuevos Ministerios | 08:00 | 191 | 344330 | 2062085 | 3 | 64 min, 3 tr (1 → 671 → F → C1) |
| Villalba de Guadarrama → Nuevos Ministerios | 18:30 | 185 | 324781 | 2492779 | 3 | 52 min, 3 tr (2 → 671 → F → C1) |
| Fuenlabrada → Intercambiador de Plaza de Castilla | 08:00 | 191 | 344330 | 1705093 | 3 | 51 min, 2 tr (C5 → C4a → 171) |
| Fuenlabrada → Intercambiador de Plaza de Castilla | 18:30 | 184 | 324781 | 1598888 | 3 | 49 min, 2 tr (C5 → C4b → 171) |
| Pozuelo → Intercambiador de Moncloa | 08:00 | 165 | 344330 | 1703898 | 3 | 28 min, 1 tr (C10 → C1) |
| Pozuelo → Intercambiador de Moncloa | 18:30 | 165 | 324781 | 1054482 | 3 | 17 min, 2 tr (C7 → 161 → 662) |
| AV.ESPAÑA-EST.ALCOBENDAS-S.S.REYES → Intercambiador de Avenida de América | 08:00 | 187 | 344330 | 2143521 | 3 | 41 min, 1 tr (C4a → C1) |
| AV.ESPAÑA-EST.ALCOBENDAS-S.S.REYES → Intercambiador de Avenida de América | 18:30 | 167 | 324781 | 1393205 | 3 | 46 min, 1 tr (827 → 261) |
| Parla → Aluche | 08:00 | 172 | 344330 | 1480195 | 3 | 47 min, 1 tr (C4a → C5) |
| Parla → Aluche | 18:30 | 171 | 324781 | 2148751 | 3 | 47 min, 1 tr (C4b → C5) |
| Torrejón de Ardoz → Méndez Álvaro | 08:00 | 169 | 344330 | 1895254 | 3 | 38 min, 1 tr (C2 → 331) |
| Torrejón de Ardoz → Méndez Álvaro | 18:30 | 171 | 324781 | 2000984 | 3 | 36 min, 1 tr (C7 → 351) |
