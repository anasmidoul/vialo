# Contributing

## Setup

```bash
nvm use            # Node 22 (see .nvmrc); Node ≥ 22.14 is required (22.12/22.13 crash in better-sqlite3)
npm ci             # exact lockfile install; `npm install` rewrites lockfile metadata under npm 10
npm run ingest     # optional: only needed to run the server, the perf guards or release:check against real data
```

## Before opening a pull request

The first five must pass on every change. The last two need an ingested store and must pass before a release. CI runs `npm ci`, typecheck, lint, `test:evidence` and build on Node 22.14.0, 22, 24 and 26 (ubuntu-latest):

```bash
npm run typecheck
npm run lint
npm test               # deterministic: Renfe timetable subset and recorded Renfe feeds, synthetic data for the rest; no network
npm run test:evidence  # what CI runs: the suite + fails on any skipped test or missing/altered evidence
npm run build
npm run test:perf      # with an ingested store; skipped if there is none
npm run release:check  # all of the above + perf on your ingested store (fails without one)
```

Add or update tests for behaviour changes and do not weaken existing ones. The honesty rules in the README (never invent times, delays or fares; never present scheduled data as live; always carry coverage and provenance) are part of the contract.

## Rules

- **No secrets.** Never commit `.env`, API keys (e.g. `TMB_APP_ID` / `TMB_APP_KEY`), tokens or personal data, including in fixtures, transcripts or logs. Do not commit real responses of keyed APIs (such as TMB's): use synthetic responses in the same format, labelled as such. Use `.env.example` for new variables, with empty values.
- **Feed data is untrusted input.** GTFS and GTFS-RT content comes from third parties. Parse it defensively, bound sizes and counts, never evaluate it, and never put it into shell commands or SQL without parameters.
- **Data licences.** New data sources or fixtures need an entry in `NOTICE` (and `test/fixtures/README.md` for fixtures) with the publisher's licence and required attribution, and in the region's `attribution` config if answers use them. Commit real data as a fixture only when the publisher's terms explicitly allow redistributing copies or extracts ([docs/data-licensing.md](docs/data-licensing.md)); otherwise write synthetic data in the same format, with invented ids, names and relationships.
- **Location.** Use a user's location only for the request that shared it. Never store or log it.
