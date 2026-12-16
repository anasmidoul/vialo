# Several regions in one Vialo

Vialo is heading towards one MCP endpoint for all of Spain: regional networks (Catalonia, Madrid, later others)
and national Renfe rail, from one process and one Vercel deployment. This page describes what exists (a region
router, off by default) and how national rail and cross-region journeys fit into it.

**Status (2026-12-16):**
- The router is merged behind `TRANSIT_MCP_REGIONS`. Production does not set it, so production still serves
  Catalonia alone, exactly as before.
- National rail (`feat/spain-rail`) is not integrated yet: see [National rail](#national-rail-feat-spain-rail).

## Design

```text
mcp.vialoo.es/mcp
  RegionRouter (src/mcp/router.ts)           picks one region per tool call
    AppContext catalonia  -> data/store/catalonia   own store, real-time service, fares
    AppContext madrid     -> data/store/madrid      own store, real-time service
    AppContext spain-rail -> data/store/spain-rail  (planned) national rail layer
```

- **One database per region**, never merged. A merged database would make every Catalonia journey scan Madrid's
  connections too (4.30 M + 4.47 M instead of 4.30 M), roughly doubling the CPU of `plan_journey`, which is the
  call that limits the Hobby plan.
- **Tools are unchanged.** Every handler still reads its region through `ctx.get()` and `ctx.region`. The router
  implements the same `ToolContext` interface and runs each call inside the chosen region's context.
- **With one region nothing changes:** the process builds a plain `AppContext`, as before. Tool schemas,
  instructions, answers and `/health` are identical; the tests in `test/mcp/router.test.ts` and
  `test/remote/stateless.test.ts` check this.

### How a call picks its region

| The call contains | Region |
|---|---|
| `region` (an enum of the served regions, added to every tool's input only when several are served) | That region |
| Stop ids (`stop_id`, `from_stop_id`, itinerary legs…) | The region whose store has the stop. The default region is checked first, so another region's store opens only when needed. |
| A point (`lat`/`lon`, `from_lat`/`from_lon`, walk-leg coordinates) | The region whose `bbox` contains it |
| An `operator_id` that only one region has | That region |
| Places in two regions | Error `several-regions`: no cross-region answers yet (see [Journeys across regions](#journeys-across-regions)) |
| Nothing region-specific | The default region (the first listed), as a one-region server would. Exception: `resolve_stop` asks every region. If one region has matches, its own answer is returned unchanged. If several do, one `ambiguous` answer lists each region's candidates. It never picks. |

Ids must be unique across regions for stop-id routing to be exact. The build checks this after ingesting
(`src/store/region-ids.ts`): a stop, route or trip id present in two stores fails the build. Today Catalonia and
Madrid share none (40,161 and 14,612 stops).

**Behaviour change for name searches only.** 30 of Catalonia's 27,341 stop names also exist in Madrid (Sol, Zoo,
Bilbao, Sevilla, Velázquez, La Rambla…). With both regions served, a bare name search for one of them answers
"ambiguous" across regions instead of resolving. Stop ids, points and `region` are unaffected.

### Configuration

| Variable | Meaning |
|---|---|
| `TRANSIT_MCP_REGIONS` | Comma-separated region ids, default region first, e.g. `catalonia,madrid`. Unset: `TRANSIT_MCP_REGION` alone, as before. If both are set, the first entry must equal `TRANSIT_MCP_REGION`. |
| `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` | With several regions, an id may be written `<region>:<operator>`. A bare id applies to every served region that has it. An id that no served region has stops startup, as before. `api/_defaults.js` keeps FGC off whenever Catalonia is served. |

- **Vercel build** (`scripts/vercel-build.sh`): ingests every listed region, then runs the id check. Any failure
  fails the build, and production keeps its last good deployment.
- **Startup:** only the default region's store opens. The others open on their first call.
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

- **Bundle:** Catalonia 405 MB + Madrid 365 MB of stores. That is under the 5 GB limit of Vercel's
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
- a public JSON API for the live map (`src/remote/public-api.ts`: `/trains/live.json`, `/trains/network.json`,
  `/trains/status.json`, `/stations.json`) and the map page `website/trenes.html`.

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
| `train_status` and the map JSON | Enabled when `ctx.region.trains` is set. With the router, `ctx.region` outside a call is the default region (Catalonia, no trains), so both would stay off. | Register `train_status` when any served region has `trains`. Route it, and the public JSON paths, to that region. Add the four rewrites from `vercel.spain-rail.json` to `vercel.json`. |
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
- **A station board covers both layers.** `stop_board` at a linked station also lists the other layer's
  departures (Rodalies and AVE at Sants).

**No duplicated Cercanías.** The national store skips the Cercanías núcleos that a served region already
carries:
- `51T` while Catalonia is served, `10T` while Madrid is;
- the rule is set at ingest from `TRANSIT_MCP_REGIONS`;
- regional copies stay, because they carry the region's fares, alerts matching and local planning;
- a núcleo with no regional store (Valencia, Sevilla, Bilbao…) stays in the national layer.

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

| | Catalonia (today) | + Madrid | + national rail |
|---|---|---|---|
| Stores in the bundle | 405 MB | 770 MB | about 920 MB |
| Peak RSS (local) | 364 MB | 448 MB | not measured; the spain-rail process alone was about 250 MB after serving the map |
| Build | 2–4 min | + Madrid ingest | + about 30 s ingest (local 26.6 s) |
| Hobby limits | function memory 2 GB, build 45 min, bundle 5 GB: none is close | | |

**Monthly CPU (Hobby: 4 CPU-hours for the whole team) is the binding limit, and the live map is the main risk:**
- with `s-maxage=20`, each CDN region can ask the origin for `live.json` 3 times a minute;
- at 0.35 s of CPU per snapshot locally (about 0.9 s on Vercel), a map watched around the clock from one CDN
  region could use about 2.6 s of CPU a minute, about 30 CPU-hours a month: seven times the Hobby allowance;
- `docs/spain-rail.md` estimates 20–60 s an hour, but at 3 misses a minute its own figures give 60–180 s an hour
  locally;
- decide before enabling the map: a longer cache (`s-maxage` of minutes), a snapshot built once per interval
  whoever asks, or the map on another plan.

Tool calls cost what they cost today, plus `train_status` (one snapshot build when the feeds have changed).

## Migration

1. **PR #13 (this change):** the router and the multi-region build, off by default. Production keeps serving
   Catalonia alone, unchanged.
2. **Preview with Catalonia + Madrid:** set `TRANSIT_MCP_REGIONS=catalonia,madrid` for the **Preview** environment
   only (a Vercel project setting: needs the maintainer's approval).
   - Rerun the production/preview Catalonia comparison.
   - Measure on Vercel: Madrid answers, cold start, memory, CPU, bundle size and build time.
3. **PR #14, national rail:**
   - port `feat/spain-rail` onto main with the adaptations above;
   - station identity and cross-layer boards;
   - exclude the served núcleos from the national store;
   - the shared Renfe fetch;
   - rerun its tests;
   - the map stays off until its CPU is decided.
4. **PR #15, composed cross-region journeys.**
5. **Production:** set `TRANSIT_MCP_REGIONS` for Production (approval). To undo, remove the variable, or use an
   instant rollback.
6. **When stores outgrow the bundle** (5 GB, or the 45-minute build): move them to object storage, downloaded per
   region on first use. This is not needed for these three.
