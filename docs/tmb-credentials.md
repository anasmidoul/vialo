# TMB credentials: setup and verification (server operator)

TMB bus arrivals (iTransit), metro arrivals (i-Metro) and metro/bus service alerts come from TMB's
API, which needs one free developer key for all three. The key belongs
to **the deployment**, never to the people using it. Each deployment registers its own app: TMB
licenses reuse "únicament i exclusivament per a l'aplicació i/o servei indicat a la sol·licitud",
so one app per service.

Never paste the keys into a chat, an issue, a commit, the README or an MCP client config that is
shared. They live only in `.env` (git-ignored) or in the environment of the server process.

## 1. Register

1. Open https://developer.tmb.cat, create an account and sign in.
2. Create an application in the portal (one per service). Name and describe **this deployment**,
   for example "Vialo — <your deployment>: an MCP server that answers public-transport
   questions on demand". TMB's terms limit the keys to the service you declare here.
3. Read and accept the conditions ("He llegit i accepto les condicions"). The obligations that apply
   (https://developer.tmb.cat/docs/terms-conditions):
   - cite the source and the time of the last update. The server does this on every TMB answer
     ("source: TMB", "TMB response time …" — TMB's APIs publish no data timestamp, only the time they
     answered, so that is what is cited, labelled as query time);
   - do not alter or distort the content;
   - use the keys only for the declared service;
   - send usage statistics to TMB if they ask.
4. Open the app page and note its `app_id` and `app_key`.

## 2. Configure (keys stay on your machine)

From the repository root:

```sh
cp -n .env.example .env      # -n: never overwrite an existing .env
chmod 600 .env
git check-ignore -v .env     # must print ".gitignore:…:.env  .env"; if it prints nothing, stop
```

Open `.env` in your editor and fill in the two lines:

```sh
TMB_APP_ID=<app_id from the TMB portal>
TMB_APP_KEY=<app_key from the TMB portal>
```

Don't use `echo … >> .env`: it leaves the key in your shell history.

`npm start`, `npm run dev`, `npm run ingest` and `npm run verify:tmb` read `.env` automatically.
An MCP client that starts the server with `node` does not, so point Node at the file instead of
copying the keys into the client config:

```jsonc
// Claude Desktop: ~/Library/Application Support/Claude/claude_desktop_config.json
"transit": {
  "command": "/absolute/path/to/node",
  "args": ["--env-file-if-exists=/absolute/path/to/vialo/.env",
           "/absolute/path/to/vialo/dist/src/index.js"],
  "env": { "TRANSIT_MCP_DATA_DIR": "/absolute/path/to/vialo/data" }
}
```

```sh
# Claude Code
claude mcp add transit -e TRANSIT_MCP_DATA_DIR="$PWD/data" -- \
  "$(which node)" --env-file-if-exists="$PWD/.env" "$PWD/dist/src/index.js"
```

## 3. Verify against real responses

```sh
npm run verify:tmb                 # stop code 108 (Pl. Espanya)
npm run verify:tmb -- 108 <code>   # optional: more TMB bus stop codes
```

The script calls `GET https://api.tmb.cat/v1/itransit/bus/parades/{code}` with your keys. It never
prints or stores them: URLs show `app_id=REDACTED&app_key=REDACTED`. For each stop it:

1. prints the HTTP status and content type;
2. saves the raw response, with keys scrubbed, to `data/verify/tmb/<time>-stop<code>.json`
   (git-ignored);
3. compares every key with the official iTransit spec and prints `DRIFT none` or the differences;
4. runs the server's own adapter end to end and lists the first arrivals, with other operators'
   buses (AMB) marked as dropped;
5. prints `PASS`, `WARN` (no buses at that moment) or `FAIL`.

Undocumented fields that are known (`info_bus`, a ramp status the spec does not describe) are
printed as `KNOWN … tolerated and not interpreted`, not as drift.

It then saves redacted raw responses for i-Metro station 122 (Espanya) and for the metro and bus
alerts. After that it runs both through the server's `RealtimeService` and the local static store
(run `npm run ingest` first). Each source gets its own result:

- **metro arrivals:** `PASS` when the station's predictions are live and attached to its static
  platform (`TMB_1.122`); `WARN` when no train is listed (outside service hours).
- **alerts:** two separate checks, `tmb-alerts-metro` and `tmb-alerts-bus`, because they are
  independent feeds, each with its own match-rate gate. `PASS` when an answer parses end to end. The
  coverage line shows whether it is used as live, plus the match rate, the effects, and (bus) how
  many stops resolved through the shared TMB/AMB stop-code registry. On 2026-12-12 (re-measured
  after the serving-line check was added): metro live, bus "not used as live (low-resolution-rate)",
  because some bus alerts name provisional or unknown stops, or AMB stops their line does not
  serve. The counts stay with the maintainer-only evidence ([data-licensing.md](data-licensing.md)). `npx tsx scripts/measure-tmb-alerts.ts` repeats the per-feed
  measurement offline over every capture saved under `data/verify/tmb/`.

| Exit code | Meaning | What to do |
|---|---|---|
| 0 | Verified: official shape, parsed end to end | Nothing more is needed. If you report a problem, the console output is already redacted; never share the saved raw files under `data/verify/tmb/` |
| 1 | `HTTP 401` (keys rejected), shape drift or parse failure | 401: re-check the two values and that the app is active. Shape: keep the saved file and report it |
| 2 | Keys not configured | Step 2 |
| 3 | Network unavailable | Retry |

A TMB bus stop code is the middle part of a stop id `TMB_2.<code>.<n>` (e.g. `TMB_2.108.698907` → `108`);
`resolve_stop` shows the code of each candidate. Run during service hours; a `WARN` at night is expected.

Optional end-to-end check through MCP: `npm run build && npm start`, then from your client call
`stop_board` with `stop_id: "TMB_2.108.698907"` (bus) or `"TMB_P.6660122"` (Espanya metro). The live
predictions are listed separately from the timetable rows and qualified "verified against a real TMB
response (2026-12-12, stop 108)" or "(…, station 122)". The timetable rows stay scheduled, so the
board's coverage is `scheduled-only` (`partial-live`), never `live`.

## 4. Verification: done (2026-12-12)

The operator's run on 2026-12-12 (13:23:34Z, repeated at 13:43:50Z and 13:53:08Z) returned
`TMB VERIFY: OK`. From that evidence:

- the real responses are maintainer-only test fixtures (no key in any of them; not part of the
  public release). The public tests use payloads written from the published formats with invented
  lines and stops;
- the bus and metro adapters are labelled "verified against a real TMB response (2026-12-12, stop
  108 / station 122)", and with a key they count as available stop-level live sources in
  `coverage_report`;
- the coverage baseline records TMB as `verified-stop-level`, with what each source returned.

Stop-level only: TMB arrivals are never matched to timetable trips, so journey legs on TMB stay
scheduled-only. Each alert feed is used as live only when that fetch matches at least 90% of its references, checked again on every fetch:
metro alerts passed on 2026-12-12 (one distinct dataset: every capture that day was byte-identical) and 2026-12-13;
bus alerts did not (see [realtime-sources.md](realtime-sources.md)). The counts are maintainer-only. Re-run `npm run verify:tmb` after TMB
announces an API change.

## 5. If a key leaks

Regenerate the key on the app page at developer.tmb.cat, update `.env`, and restart the server.
Before any push, `git grep -n "<first 6 characters of the key>"` must return nothing.
