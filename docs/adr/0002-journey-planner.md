# ADR 0002 — Journey planner (M2 spike)

- Status: accepted (2026-12-12)
- Deciders: Vialo maintainers

## Context

The planner must give two things to the rest of the system:

1. **Leg-level detail the fare engine can price**: platform stop ids that resolve to fare areas,
   route and operator, and boarding/alighting times for transfer windows.
2. **Real-time recomputation**: a plan that changes when live delays or cancellations apply, and
   that labels legs without live data as scheduled-only, never as on time.

The machine is a typical contributor laptop: 8 GB RAM, no JVM, no Docker.

## Candidates

**A. Self-hosted OpenTripPlanner 2.10 — infeasible here.**
- Needs Java 25 and a street graph built from Catalonia OSM (about 263 MB PBF) plus the GTFS.
- OTP's own documentation reports a heap of about 10 GB for a Finland-sized graph. We estimate
  5–10 GB for Catalonia.
- That does not fit in 8 GB of RAM, and there is no JVM or Docker to run it. Not spiked further.

**B. TMB planner API — not verified.**
- Keyed (`TMB_APP_ID` / `TMB_APP_KEY`); we cannot call it without a user's key.
- Covers Barcelona only, so it cannot plan Rodalies/FGC journeys across the region.
- It is a black box: we cannot control or check whether real-time is applied, which defeats
  guarantee 2.

**C. In-process Connection Scan Algorithm (CSA) over our own store — chosen.**
- Code: `src/journey/csa.ts` (router), `src/journey/connections.ts` (real-time applied to the
  connections before the scan).
- It is k-round earliest-arrival CSA with trip-boarding flags. It relaxes footpaths one hop,
  applies `minTransferSeconds` only when the rider changes vehicles, and accepts several
  sources/targets with access/egress walks.
- **Alternatives** come from two sources: the Pareto set over (arrival, number of trips), and
  re-runs that depart just after the previous best itinerary's departure. They are deduplicated
  and dominance-filtered.
- It sits behind the `JourneyPlanner` interface (`src/journey/types.ts`), so another planner can
  replace it later.

## Evidence for C (real data)

**C1. Leg-level fare detail** (`test/journey/real-data.test.ts`, real ATM + Renfe slice, real
ATM GTFS-Fares v2):
- Query: Sant Cugat Centre → Sants Estació, 08:00.
- Plan: FGC S2 `FGC_SC2 → FGC_PR2`, a 209 s walk, then metro L5 `TMB_1.521 → TMB_1.518`.
- Priced by `FareEngine.legOptions` from the legs' stop ids, route ids and epochs. The two legs
  join into **one 1-zone fare leg**, with no `new-fare-needed` transfer.
- Exact costs:
  - T-Casual: **130 cents** (1 of 10 journeys)
  - Bitllet senzill: 2 non-integrated tickets, **580 cents**
  - T-Usual: covered by the pass
- A second test plans from a coordinate in Sabadell to a Plaça Catalunya coordinate. FGC and
  Rodalies alternatives come back, compared on time, transfers and fare (T-Casual 2 zones,
  255 cents).

**C2. Real-time recomputation from REAL recorded feeds** (Renfe and FGC TripUpdates recorded
2026-12-11 ~21:45 local):
- I searched every O/D pair along every trip that has live state (Rodalies + FGC). On the
  fixture slice, 566 of 7,835 plans that changed with real-time changed their trip sequence;
  in the rest only the arrival time moved.
- Two cases are pinned in tests. On the **full store with the strict region config**, both feeds
  resolve 100 % and are `live` (`scripts/planner-bench.ts`):

| query (2026-12-11) | `applyRealtime: false` | `applyRealtime: true` |
|---|---|---|
| ROD_71708 → ROD_79004 @ 21:46 | R2 `ROD_5144V25464R2`, arr 22:13 | trip reported **CANCELED**; replanned via FGC S8 + metro L1, arr 22:28 |
| ROD_71801 (Sants) → ROD_71708 @ 21:40 | R2 `ROD_5144V28389R2`, arr 21:51 | that trip is **14 min late**; the earliest arrival is now R2 `ROD_5144V28558R2`, arr 22:02 |

- On the fixture slice (partial lines), the alternative to the canceled train is the next R2
  (arrival 22:34).
- The slice resolves below the 90 % floor, so the tests lower that floor to 50 % through config,
  as `test/realtime` does.
- `assessItinerary` (`src/journey/assess.ts`) detects both cases on the already-planned
  scheduled itinerary: the first leg is `canceled` (overall `disrupted`), and the second is
  `delayed` by 840 s.
- Legs of operators with no live feed (TMB metro) stay `scheduled-only`.

**C3. Performance on the full store** (`docs/perf-baselines.md` § Journey planner):
- Store: 40,161 stops, 4.3 M connections. 20 queries (10 O/D × 08:00 / 18:30), each with up to
  3 alternatives.
- Latency: **median ≈ 265 ms, p95 ≈ 330–370 ms**. About 180 ms of that is the store's 3 h
  `connectionsInWindow` fetch.
- **Peak RSS ≈ 460–490 MB**, most of which is the SQLite mmap window (the store alone reaches
  295 MB steady-state).
- Routing labels are dense typed arrays: about 1.9 MB per round for 40 k stops, short-lived. They
  are not significant next to the fetch, so they were not made sparse.

## Decision

**Adopt C.** It meets both guarantees on real data, runs in under 0.4 s and under 0.5 GB on the
target machine, and needs no extra runtime.

## Limitations (documented, not hidden)

- **Walking is straight-line distance × 1.3** (`walkDetourFactor`) at 1.2 m/s. There is no OSM
  street routing, so walks can be under- or over-estimated, and access is capped at 800 m.
- **Footpaths** are the store's precomputed links (400 m, ≤ 24 neighbours) and are relaxed one
  hop only.
- **Look-back of 1 h:** with real-time on, connections are fetched from `departSeconds − 3600`. A
  trip scheduled earlier than that but running more than 1 h late into the window is missed.
- **DST:** service-day seconds are counted from local midnight; GTFS counts from "noon − 12 h".
  The two differ only on DST-change days.
- **Real-time semantics:** a delay propagates downstream until the next entry. Upstream of the
  first entry there is no prediction (the time stays scheduled and is flagged). A skipped stop
  can be ridden through but not boarded or alighted at.
- **Search bounds:** 3 h window, ≤ 4 transfers. The re-run alternatives are a heuristic, not a
  full profile (range) query.
- The walk-only option is offered whenever origin and destination are within 800 m in a
  straight line.
