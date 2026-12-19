# Madrid readiness

State on 2026-12-19. Production serves Catalonia only. **Madrid is not ready for Production.** Three things block it:

- GitHub Actions refuses every job ("recent account payments have failed"). No CI has run on any Madrid PR since 2026-12-17.
- The daily data refresh and the 3-hourly monitor run on Actions, so they are stopped too. Production's data was
  loaded on 2026-12-17 at 11:56 UTC; `/health` turns "degraded" at 72 hours.
- Madrid has never run in Production, so it has had no operational validation there.

Merged means in `main`. Deployed means in a Vercel deployment. Enabled means the region is switched on with
`TRANSIT_MCP_REGIONS`.

## What Madrid supports

These are the capabilities in branch `feat/multi-region` (`bff9d19`): `main` plus #41, #42, #43, #46, #47 and #49.

| Network | Timetable | Live data | Notes |
|---|---|---|---|
| Cercanías (Renfe) | Yes; the file covers about four weeks (to 2027-01-16 today) | Departures, delays, cancellations, alerts | Alerts in `plan_journey` (#46); C9 Cercedilla–Cotos runs as a bus in Renfe's own file |
| EMT Madrid | Yes; times are nominal (EMT runs by frequency) | Alerts only | Arrival predictions need EMT credentials (see below) |
| CRTM interurban and town buses | Yes, with feed gaps that `coverage_report` lists | None | 19 interurban, 2 town and 1 EMT line are published without trips |
| Metro Ligero, Tranvía de Parla | Yes | None | |
| Metro de Madrid | **No** | None | Stations, entrances and static step-free data only; no departures or journey legs |
| Fares | **No** | | CRTM publishes no machine-readable fares |

## What has been validated

| What | Where | Result |
|---|---|---|
| `feat/multi-region` `bff9d19`, both regions | Vercel Preview `dpl_DQdGMctmm1syybU7LSddMjzPqeN5`, 2026-12-19 | Madrid calls answered; Catalonia answers matched Production |
| #41, #42, #43, #46, #47, #49, #56, #58 | Locally, each PR's head | tsc, eslint and vitest all pass (817–837 tests) |
| #58 gap fix | Locally on the real Madrid store; Catalonia on Preview `dpl_4pTRivyw83sEsJZbFYDEfsJpBXod` | 3 false Renfe gaps removed, 80 CRTM gaps unchanged, 7 simulated disruptions all reported; Catalonia unchanged |
| #60 alert dates, #61 accessibility notices | Locally on the real Madrid store with live Renfe alerts | See each PR |
| Anything | GitHub CI | **Not run** |

The two-region Preview environment variable is scoped to `feat/multi-region` only. Every other Preview, #58's included, serves
Catalonia only.

## What is missing, and what it would take

| Capability | Official data | Technically accessible | What would be needed |
|---|---|---|---|
| Metro de Madrid timetable | CRTM published a Metro GTFS; it expired on 2026-05-27. The national access point (NAP) lists Metro under dataset 933 | No. CRTM's item is private (HTTP 403 on 2026-12-19); none of CRTM's 5 public GTFS items covers Metro. The NAP API needs an account | CRTM republishing, or a NAP account (your decision). `npm run check:madrid-sources` (#41) watches for a republished file |
| Metro de Madrid live data | No open source found | Metro's app backend is excluded by policy | Written permission or an official open source |
| EMT live arrivals | EMT MobilityLabs API | Yes, after registration | An EMT account and acceptance of its terms (your decision; [emt-credentials.md](emt-credentials.md)). The adapter has never run against real responses, so times stay labelled as timetable until it is validated |
| CRTM bus live data | No open source found | No | An official source from CRTM |
| Renfe timetable | Open file, updated often | Yes | The daily refresh. Without it, Madrid's Renfe timetable runs out on 2027-01-16 and Catalonia's on 2027-01-15 |
| Replacement buses | Only in alert texts ("Plan Alternativo de Transporte por carretera"), except C9, which is in the timetable | Text only | Nothing structured exists; journeys do not plan on replacement buses, and alerts name them |
| EMT Fuenlabrada | GTFS exists | Yes | Licence decision (#48, unresolved; kept separate) |
| Fares | Official tables in the BOCM (PDF) | PDF only | A decision on transcribing published tariffs |

**Stop and route identity:**
- `resolve_stop` never picks a stop. Busy names ("Atocha", "Sol", "Chamartín") are ambiguous across Renfe, Metro, EMT
  and CRTM, and the tool lists the candidates.
- Ranking is imperfect: for "Atocha", Renfe's station ranks 7th of 10, after EMT stops and the Metro station.
  No change has been made yet.

## Known limitations and risks

- **Timetable gaps** (`coverage_report`, boards, journey notes) cover a weekday that stops while other days continue.
  - A route that stops on every day at once is not reported.
  - A loss that starts within 14 days of a route's last published date is not reported.
  - Stops are known per route, not per day.
  - #58 limits route variants hiding real gaps; its description lists the cases.
- **Renfe alerts have no end date.** Their dates are only in the text. #60 lists alerts whose text names other dates
  apart (never drops them). Without #60, the C5 works of 19–20 December appear on C5 journeys for days afterwards.
- **Lift notices** are 10 of 12 Madrid Renfe alerts, with no structured accessibility code. #61 (draft) proposes
  listing them apart. Journeys never avoid a station with a lift out of service.
- **Metro absence:** journeys use buses and Cercanías where a rider would take Metro.
- **Runtime, measured on the Preview:**
  - Two regions peak at 645 MB of memory, against 384 MB for Catalonia alone, on 2 GB instances.
  - The first `plan_journey` on a new instance takes 2.8 s.
  - Details in #56.

## Operational requirements

- **GitHub Actions working:** CI on every PR, the daily refresh (deploy hook) and the 3-hourly monitor.
  One deploy hook and one monitor cover both regions.
- **Production environment variable** `TRANSIT_MCP_REGIONS=catalonia,madrid`. The build then ingests both regions and
  generates Metro station data in `scripts/vercel-build.sh`.
- **Optional:** EMT credentials, only after the decision above.
- **Monitoring:** check memory and CPU cost for the first days ([vercel.md](vercel.md), "Limits and cost").

## Steps to enable Madrid in Production

Each step needs the approval listed under "Decisions".

1. Restore GitHub Actions billing.
2. Confirm CI runs and passes on every open PR, and that the daily refresh (03:17 UTC) and the monitor succeed for
   Catalonia. Do not dispatch the refresh by hand: it deploys Production.
3. Merge in order: #41, #42, #43, #46, #47, #49 (simulated: clean, result identical to `bff9d19`). Then #56, #58, #60,
   and #61 if accepted. Each merge deploys Production for Catalonia only.
4. Check Production after the merges: `/health` ok, the monitor passes, and the Catalonia call set matches the earlier
   answers.
5. Validate the merged `main` with two regions on a Preview. This needs the Preview variable's branch scope changed or
   a new branch, plus the full Madrid and Catalonia call sets.
6. Set `TRANSIT_MCP_REGIONS=catalonia,madrid` for Production and redeploy.
7. After deploying, run the same call sets on Production, check that `/health` lists both regions, and watch memory,
   CPU and cost.
8. To roll back: remove the variable and redeploy, or use Vercel's instant rollback.

## Decisions

- Restoring Actions billing.
- Merging each PR, in particular #42: it adds a daily schedule and a step to `.github/workflows/monitor.yml`.
- #60, and whether to accept #61's proposal at all.
- Changing the Preview variable's scope, and setting the Production variable.
- Creating an EMT MobilityLabs account and accepting its terms.
- A NAP account, for the Metro timetable.
- EMT Fuenlabrada's licence (#48).
- Fares from BOCM tables.
