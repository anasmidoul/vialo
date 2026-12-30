# Several regions in one Vialo

Vialo is heading towards one MCP endpoint for all of Spain: regional networks (Catalonia, Madrid, later others)
and national Renfe rail, from one process and one Vercel deployment. This page describes what exists (a region
router) and how national rail and cross-region journeys fit into it.

**Status (2026-12-25):**
- Production serves Catalonia and Madrid (`TRANSIT_MCP_REGIONS=catalonia,madrid`). Without the variable a deployment
  serves one region, as before.
- National rail (`feat/spain-rail`) is not integrated yet: see [National rail](#national-rail-featspain-rail).

## Design

```text
mcp.vialoo.es/mcp
  RegionRouter (src/mcp/router.ts)           picks one region per tool call
    AppContext catalonia  -> data/store/catalonia   own store, real-time service, fares
    AppContext madrid     -> data/store/madrid      own store, real-time service
    AppContext spain-rail -> data/store/spain-rail  (planned) national rail layer
```

- **One database per region**, never merged. A merged database would make every Catalonia journey scan Madrid's
  connections too (4.30 M + 4.33 M instead of 4.30 M), roughly doubling the CPU of `plan_journey`, which is the
  call that limits the Hobby plan.
- **Tools are unchanged.** Every handler but `transport_card`'s, which needs no region, still reads its region through
  `ctx.get()` and `ctx.region`. The router implements the same `ToolContext` interface and runs each call inside the
  chosen region's context.
- **With one region nothing changes:** the process builds a plain `AppContext`, as before. Tool schemas,
  instructions, answers and `/health` are identical, except the region names in an unresolved place's answer; the tests
  in `test/mcp/router.test.ts` and `test/remote/stateless.test.ts` check this.

### How a call picks its region

| The call contains | Region |
|---|---|
| `region` (an enum of the served regions, added only when several are served, to every tool's input but `transport_card`'s, which answers for all of Spain) | That region. A stop id or a point of another served region contradicts it: error `region-mismatch`, naming the stop's or point's region. |
| Stop ids (`stop_id`, `from_stop_id`, itinerary legs…) | The region whose store has the stop. The default region is checked first, so another region's store opens only when needed. |
| A point (`lat`/`lon`, `from_lat`/`from_lon`, walk-leg coordinates) | The region whose `bbox` contains it |
| An `operator_id` that only one region has | That region |
| A journey's place names only (`from_query`/`to_query`) | The region every name [points to](#the-region-a-place-name-points-to), by the same lookup `resolve_stop` does (never a planner run); if that splits the journey, the region where every name is found. Names pointing to several regions: error `region-ambiguous`, which asks for `region`. Names in different regions, or just two cities ("Barcelona" to "Madrid"): `several-regions`. Names found nowhere: the default region. |
| Places in two regions | Error `several-regions`: no cross-region answers yet (see [Journeys across regions](#journeys-across-regions)) |
| Nothing region-specific | The default region (the first listed), as a one-region server would; `recommend_fare_title` by zones then says which region it answered for. Exception: `resolve_stop` asks every region. If one region has matches, or the name [points to](#the-region-a-place-name-points-to) one, that region's own answer is returned unchanged. Otherwise one `ambiguous` answer lists each region's candidates (a region that alone would have resolved is listed as a candidate too), with one `attribution` and one Sources line. When nothing matches, one region's suggestions are returned as on its own, several regions' are merged and tagged by region. A region that could not be searched (no store) is named in the summary. It never picks. |

The assistant knows more than one call shows (the conversation, the town the rider lives in), so the server's instructions
ask it to work out the region and pass `region`. The rules above are for the calls that come without it.

A name of a city elsewhere ("Zaragoza") often matches streets here. So the instructions start with the regions served and
say that the rest of Spain is not covered yet, and every ambiguous or not-found place answer ends with the regions served.

### The region a place name points to

Among the regions where the name matches a stop, in this order:

1. **The region whose city the name gives** (`cityNames` in the region's config), at either end: "Plaza España,
   Barcelona", "Madrid Atocha". Also a region with a stop of exactly that whole name.
2. **The regions with a stop of exactly that name, id or code**, after the region's own normalization (accents, case,
   abbreviations, Spanish and Catalan forms), leaving out generic words: "Plaza España" is also Madrid's "Plaza de
   España", so it asks. When the name is only exact as a translation ("Aeropuerto" is Catalonia's "Aeroport"), a region
   that has the rider's own words in a longer name ("Aeropuerto T4") stays too.
3. **Every region that matched.**

One region left: it answers. Several: the rider is asked.

Ids must be unique across regions for stop-id routing to be exact. The build checks this after ingesting
(`src/store/region-ids.ts`): a stop, route or trip id present in two stores fails the build. Today Catalonia and
Madrid share none (40,161 and 14,612 stops).

**Behaviour change for name searches only.** At least 30 of Catalonia's 27,341 stop names also exist in Madrid (Sol,
Zoo, Bilbao, Sevilla, Velázquez, La Rambla…). With both regions served, a bare name search for one of them answers
"ambiguous" across regions instead of resolving. A name that is exact in one region and only part of a name in the
other (Sagrada Família: the TMB station, and Madrid's EMT stop "Camarena - Sagrada Familia") answers from the exact
region alone. Stop ids, points and `region` are unaffected.

**Stop codes collide far more than names.** 4,368 of Catalonia's 13,022 stop codes also exist in Madrid. A bare code
(`resolve_stop "1075"`: AMB Pl Universitat, or EMT stop 1075) gives a cross-region question, because nothing in the
call says which region's sign the rider is reading. An agent that knows the city passes `region` or `operator_id`.

**Preview after the routing and Madrid fixes** (2026-12-16, `6dd9d97`, one instance for 64 calls):
- Catalonia: 19 calls paired with production, all identical apart from feed ages; "Sagrada Família" now included.
  CPU 6,395 ms (6,272 before these fixes).
- Madrid: 17 calls, 3,766 ms CPU in total (4,078 before). Moncloa's board lists each bus run once.
- A journey routed by its place names costs 24–43 ms CPU; a region-mismatch answer 2–5 ms.
- Instance start 342 ms at 162 MB; peak memory 661 MB.

**Checked on the real stores** (offline, fixed clock, 61 Catalonia and 39 Madrid calls across all tools):
- one region: identical to `main` (61/61, 39/39);
- two regions, Catalonia: 57/61 identical. The rest are Sol, Bilbao and the code 1075 (in both regions) and
  `coverage_report`'s line naming the other region;
- two regions, Madrid: 38/39 identical to a Madrid-only server; the exception is Sol.

**Coverage messages name every served region.** A location outside every region's bbox gets the usual
`out-of-region` refusal, naming all served regions ("outside the area this server covers (Catalonia … and Comunidad
de Madrid …)"). `resolve_stop`'s `operator_id` lists (by region) and accepts every served region's operators. `coverage_report` without
`region` answers for the default region and adds one line naming the other regions. With one region the texts are
unchanged.

### Configuration

| Variable | Meaning |
|---|---|
| `TRANSIT_MCP_REGIONS` | Comma-separated region ids, default region first, e.g. `catalonia,madrid`. Unset: `TRANSIT_MCP_REGION` alone, as before. If both are set, the first entry must equal `TRANSIT_MCP_REGION`. |
| `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` | An id may be written `<region>:<operator>`. A bare id applies to every served region that has it. An entry for a known region that is not served is skipped, so one value can serve every environment. An id that no served region has stops startup, as before. On Vercel the value adds to the default (`fgc` whenever Catalonia is served, `api/_defaults.js`): it never turns FGC back on. |

- **Vercel build** (`scripts/vercel-build.sh`): ingests every listed region, then runs the id check. Any failure
  fails the build, and production keeps its last good deployment.
- **Startup:** only the default region's store opens. The others open on their first call, or on the first `/health` request, which reads every region's feed dates from its store.
- **`/health`:**
  - the top level is the default region's (`region` stays `catalonia`, so the monitor's check holds);
  - `regions[]` gives each region's status, store and problems;
  - the overall status is the worst of them;
  - a region without a store makes the status `degraded`, not `unavailable`.
- **Self-hosted HTTP:** the in-process refresh scheduler ingests one region. With several, it refuses to start;
  run `npm run ingest -- --region <id>` for each region (cron) instead.

### Measured locally (2026-12-16, MacBook, real stores, offline, best of 5)

| | Catalonia only | Catalonia + Madrid |
|---|---|---|
| Startup (open the default store) | 186 ms CPU | 147 ms CPU |
| RSS after the Catalonia calls | 364 MB | 425 MB (name searches also open Madrid's store) |
| Peak RSS | 364 MB | 448 MB |
| `plan_journey` (2 queries) | 465 / 468 ms | 531 / 451 ms |
| `check_journey_disruptions` | 326 ms | 331 ms |
| `resolve_stop`, `stop_board`, `nearby`, `lines_at_stop` | 6–26 ms | 6–32 ms |
| Catalonia answers | | identical, 9/9 calls |
| Madrid first call (store opens) | | `stop_board` 109 ms, then 12 ms |

- **Bundle:** Catalonia 405 MB + Madrid 371 MB of stores. That is under the 5 GB limit of Vercel's
  large-functions support, which the project already uses.
- **Build:** one more ingest per region. Catalonia builds in 2–4 minutes on Vercel; Madrid's build time is not
  measured there yet.
- **Not measured on Vercel yet:** these are laptop figures. Vercel runs about 2.5× slower per call
  ([vercel.md](vercel.md#limits-and-cost-hobby-plan)).

## National rail (`feat/spain-rail`)

`~/Desktop/vialo-spain` (branch `feat/spain-rail`, local, not pushed) holds a complete national Renfe region, built as a
separate deployment. It was read, never changed, for this page.

- First read: uncommitted work on `4de2542`, before PR #12.
- Second read: committed as `6a190cc` on top of `main` (`1c1ab1e`), with more uncommitted edits, so work on it is
  still in progress.

**What it adds:**
- region `spain-rail` (`src/regions/spain-rail.ts`): Renfe AV/LD/MD with prefix `LD_`, every Cercanías núcleo
  with prefix `CER_`, the station register `estaciones.csv`, and optional OUIGO/ALSA from the NAP with a key;
- live data: the `_LD` trip updates and vehicle positions through a quirk-correcting adapter
  (`src/realtime/adapters/renfe-ld.ts`), plus the Cercanías feeds;
- the `train_status` tool (`src/mcp/tools/trains.ts`, `src/trains/`);
- national station resolution: aliases, "did you mean", town groups (`src/stops/places.ts`,
  `src/store/place-catalogue.ts`);
- long-distance planning: an arrival horizon of 16 h, transfer buffers, and train numbers on legs;
- a public JSON API and page for a live train map (`src/remote/public-api.ts`, `website/trenes.html`).

**Out of scope: the map.** Vialo is an MCP server for AI agents, not a train-tracking website. The map page and its
public JSON paths are not integrated, and no CPU is spent on map snapshots. What the map was built on stays, as MCP
functionality: `train_status`, train positions and the Renfe live-data handling.

**Measured there (local):** 26.6 s ingest; store 151–158 MB (2,138 stops, 1.75 M connections); train snapshot
350–458 ms CPU per build.

### How it fits

It is a region like the others, so the router serves it as a third context. It already follows the same pattern:
its code reads `ctx.get()` and `ctx.region`.

**What it shares with main, and what must be adapted before merging:**

| Item | Finding | Adaptation |
|---|---|---|
| Overlap with PR #12 | The first snapshot conflicted with `1c1ab1e` in 8 files. `6a190cc` is already rebased on main. | Done in `6a190cc` |
| `SCHEMA_VERSION` | Both branches had set `ws-a.6` for different layouts | Done: `6a190cc` uses `ws-a.7` |
| `RegionConfig.coverageNotes` | Added by both, with the same meaning | Done: one definition |
| `api/mcp.js` | Its own Catalonia check, written before `api/_defaults.js` existed | Done: uses `_defaults.js` |
| Overlap with this PR | `git merge-tree` of `feat/multi-region` and `6a190cc`: one conflict, in `src/mcp/server.ts` (the instructions line in `createServer`) | Combine: regions line when routing, trains line when a served region has trains |
| `train_status` | Registered when `ctx.region.trains` is set. With the router, `ctx.region` outside a call is the default region (Catalonia, no trains), so it would stay off. | Register it when any served region has `trains`, and route it to that region |
| Map JSON paths and page | `src/remote/public-api.ts`, the four rewrites in `vercel.spain-rail.json`, `website/trenes.html` | Not integrated: out of scope |
| Instructions | `TRAIN_INSTRUCTIONS` appended when the region has trains | Append when any served region has trains |
| Separate deployment | `docs/spain-rail.md` plans a separate Vercel project | Dropped: same project, `TRANSIT_MCP_REGIONS=catalonia,madrid,spain-rail` |

### Sharing national data with the regions

**Station identity.** Renfe uses Adif's 5-digit station codes in every feed, so one station appears as
`ROD_71801` (Catalonia), `LD_71801` and `CER_71801` (spain-rail). Madrid uses `REN_` with the same codes. The
same code across stores means the same station.

**Needed before national rail can be enabled:**
- **One candidate per station.** `resolve_stop` merges candidates that share an Adif code into one, listing
  each region's id (as it already does for one stop served by several operators). Without this, "Sants" would
  be "ambiguous" between Catalonia and spain-rail.
- **Points go to regional stores first.** The router gives a point to the first listed region whose `bbox` contains
  it, and a national bbox contains every region's. List the national layer last in `TRANSIT_MCP_REGIONS` (it is then
  never the default region either), or give it a point rule of its own. Otherwise `nearby` in Madrid or Barcelona would
  go to national rail.
- **A station board covers both layers.** `stop_board` at a linked station also lists the other layer's
  departures (Rodalies and AVE at Sants).

**The national layer carries what connects regions, not what a region already has.** Measured on the spain-rail
store built from Renfe's 2026-12-16 files (read-only queries):

| | Trips | Connections |
|---|---|---|
| Renfe AV/LD/MD | 5,955 | 48,754 (2.8 %) |
| Cercanías `51T` + `10T` (already in the Catalonia and Madrid stores) | 73,830 | 921,634 (53 %) |
| Cercanías, other núcleos | 59,181 | 781,531 (45 %) |

- **No duplicated Cercanías.** The national store skips the núcleos a served region carries: `51T` while Catalonia
  is served, `10T` while Madrid is. The rule is set at ingest from `TRANSIT_MCP_REGIONS`. That removes 53 % of its
  connections. The regional copies stay: they carry the region's fares, alert matching and local planning.
- **Other núcleos stay national** (Valencia, Sevilla, Bilbao…) until a regional store takes them over. They are not
  duplicated anywhere.
- **The same train in both Renfe files.** Some trains are published in both the AV/LD/MD file and the Cercanías file.
  These are long-distance trips with the same train number and the same time at a shared station:
  - 499 duplicate a `51T` train (mostly the Catalan regionals R11, R13–R16);
  - 43 duplicate a `10T` train;
  - about 300 duplicate other núcleos.

  The national ingest drops a long-distance trip when a served region's Cercanías copy covers all of its stops (the
  regional copy keeps the fares). It keeps the trip when it runs beyond the region. Inside the national store, one
  copy is kept per train and service day, as spain-rail's own analysis also requires.

**Station links need distance as well as codes.**
- By code: 102 of the 1,006 long-distance stations share their code with a Catalonia stop (`ROD_`), and 46 with a
  Madrid stop (`REN_`).
- Madrid's main high-speed terminal, Puerta de Atocha (`60000`), is **not** in the Madrid store, which has Atocha
  Cercanías (`18000`) next to it.
- So the layers are joined by same-code links **and** by walking links between a national station and nearby
  regional stops (within the planner's footpath radius), computed at build time across stores.

**One fetch per Renfe feed.** Catalonia, Madrid and spain-rail each fetch `gtfsrt.renfe.com/trip_updates.pb`,
`vehicle_positions.pb` and `alerts.pb`:
- a fetch cache keyed by URL, injected through `RealtimeServiceOptions.fetch`, makes that one download per TTL
  for the whole process;
- each region still filters the decoded feed to its own trips;
- the `_LD` feeds are used by spain-rail only.

**One refresh.** The daily deploy hook rebuilds every store; Renfe's timetables cover about 4–5 weeks. A failed
feed fails the build, and every region keeps yesterday's data.

## Journeys across regions

Today a journey stays inside one store. The plan, in order:

1. **Station to station on national rail**: the spain-rail planner as it is (arrival horizon, transfer buffers,
   train numbers), for endpoints that are rail stations.
2. **Composed journeys**: a local part, a national part and a local part, linked at stations that share an Adif
   code:

   ```text
   origin (region A store)      --CSA-->    hubs of A (linked stations with long-distance service)
   hubs of A (+ change buffer)  --CSA-->    hubs of B          on the national store, arrival horizon 16 h
   hubs of B                    --CSA-->    destination (region B store)
   ```

   - The first scan already gives the earliest arrival at every hub in one pass.
   - The national scan starts from all hubs at once, each with its own ready time.
   - Legs keep their own labels and live status.
   - Fares are given for regional legs where the region has fare data; the long-distance leg says "no official
     price data".
3. **Journeys inside one region never touch the national store**, so Catalonia's `plan_journey` cost stays as it
   is. Only cross-region requests pay for three scans.

Until step 2 exists, a request naming two regions gets the `several-regions` answer.

## Infrastructure

| | Catalonia (today) | + Madrid (measured on a Vercel preview) | + national rail |
|---|---|---|---|
| Stores in the bundle | 405 MB | 788 MB (Madrid store 383 MB) | about 870 MB (spain-rail's 151 MB store without the served núcleos: estimated) |
| Instance start | | 327 ms, 154 MB (only the default store opens) | |
| Memory (RSS) | 364 MB peak locally | 430 MB after Catalonia calls, 676 MB peak during Madrid planning, 570 MB settled (local peak was 448 MB) | not measured |
| Build | 2–4 min | 4 min 23 s; Madrid ingest 109 s, 304 MB peak | + about 30 s ingest (local 26.6 s for the full store) |
| Hobby limits | function memory 2 GB, build 45 min, bundle 5 GB: none is close | | |

**Preview of 2026-12-16** (`TRANSIT_MCP_REGIONS=catalonia,madrid`, commit `ceeddd0`, one instance for 52 calls):
- **Catalonia:** 19 calls paired with production. 18 have the same structured answer apart from feed ages and
  timestamps. Their CPU total was 6,272 ms, against 6,263 ms on the Catalonia-only preview.
- **One difference: "Sagrada Família".** The name fans out to every region. Madrid adds two partial matches
  ("Camarena - Sagrada Familia", EMT), so the answer becomes a two-region ambiguity. It was already ambiguous inside
  Catalonia, with 10 candidates. Fixed since (`4d4b29f`): when one region has an exact name match and the others only
  partial ones, that region answers alone. Sol, Zoo, Bilbao and La Rambla have exact matches in both regions
  and stay ambiguous, as they should.
- **Madrid:** 17 calls, 4,078 ms CPU in total:
  - first call 290 ms CPU, including the store open;
  - `plan_journey` 716–982 ms;
  - `check_journey_disruptions` 787 ms;
  - boards and alerts 2–107 ms;
  - `fare_quote` answers "no fare data configured".
- **Routing:** cross-region `plan_journey` and `check_journey_disruptions` answer `several-regions` in 2–5 ms.
  A fanned-out `resolve_stop` costs 7–64 ms CPU.
- A point outside both regions (Valencia) got "outside the area this server covers (Catalonia …)". Fixed since
  (`4d4b29f`): it names every served region.

**Monthly CPU (Hobby: 4 CPU-hours for the whole team) is the binding limit.** It is spent only on MCP tool calls:
- regional calls cost what they cost today;
- `train_status` builds a train snapshot (350–458 ms CPU locally, about 2.5× that on Vercel) when the feeds have
  changed. That snapshot should be cached for the feeds' TTL (15–20 s) and shared by every call in the interval;
- cross-region journeys pay for three planner scans;
- nothing runs without a tool call: no polling, no map.

## Migration

1. **PR #13 (this change):** the router and the multi-region build, off by default. Production keeps serving
   Catalonia alone, unchanged.
2. **Preview with Catalonia + Madrid:** done on 2026-12-16 (`TRANSIT_MCP_REGIONS=catalonia,madrid` for the Preview
   environment only); results above.
3. **National rail** (owned by the national Renfe workstream, not by this PR):
   - port `feat/spain-rail` onto main with the adaptations above;
   - station identity and cross-layer boards;
   - exclude the served núcleos from the national store;
   - the shared Renfe fetch;
   - rerun its tests;
   - the map page and its JSON paths are not ported (out of scope).
4. **Composed cross-region journeys** (national workstream).
5. **Production, Catalonia and Madrid:** done on 2026-12-25 ([madrid-readiness.md](madrid-readiness.md)). To undo,
   remove the variable and redeploy, or use an instant rollback.
6. **When stores outgrow the bundle** (5 GB, or the 45-minute build): move them to object storage, downloaded per
   region on first use. This is not needed for these three.
