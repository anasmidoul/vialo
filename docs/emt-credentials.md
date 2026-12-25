# EMT Madrid credentials: setup and verification (server operator)

Madrid region only (`TRANSIT_MCP_REGION=madrid`, or `madrid` in `TRANSIT_MCP_REGIONS`).

EMT's **service alerts** are open and need nothing. EMT's **live bus arrivals** come from EMT's MobilityLabs API,
which needs an account. The account belongs to **the deployment**, not to the people using it.

**The arrivals integration is unverified.** It was written from EMT's published OpenAPI document. It has never seen
a real keyed response. Until the steps in §3 are done, its answers are never presented as live, even with credentials
set:

- Rows keep their timetable time with SIN DATOS EN TIEMPO REAL (no reliable live data).
- The reason given is `unverified-source-shape`.

Without credentials, the server makes no EMT arrivals request at all, and EMT times are scheduled.

Never paste credentials into a chat, an issue, a commit, the README or a shared MCP client config. They live only
in `.env` (git-ignored) or in the server's environment.

## 1. Register (yourself)

1. Create an account at https://mobilitylabs.emtmadrid.es and read the terms of use
   (https://mobilitylabs.emtmadrid.es/sip/terms-of-use). Obligations relevant to this server, as of 2026-12-16:
   - **Credit EMT.** The server adds "Powered by EMT de Madrid (www.emtmadrid.es)." to every answer that uses EMT data.
   - **Dynamic data is tied to a personal identifier.** Use credentials registered for this deployment only.
   - **Deletion on termination.** If the licence ends, delete stored EMT data. This server stores no arrivals; its
     cache lives in memory for 20 s.
2. Note either your account's email and password, or a client id and pass key if the portal issues one for an app.

## 2. Configure

From the repository root (same steps as `docs/tmb-credentials.md`):

```sh
cp -n .env.example .env
chmod 600 .env
git check-ignore -v .env     # must print a .gitignore rule; if it prints nothing, stop
```

Fill in **one** set in `.env`:

```sh
EMT_EMAIL=<account email>
EMT_PASSWORD=<account password>
# or
EMT_CLIENT_ID=<client id>
EMT_PASS_KEY=<pass key>
# optional
EMT_API_KEY=<api key, if the portal gives one>
```

`coverage_report` lists these variable names under the EMT arrivals feed (`credentialEnvVars`), never their values.

## 3. Verify (required before EMT arrivals can be shown as live)

```sh
npm run verify:emt              # stop 72
npm run verify:emt -- 72 1234   # other EMT stop codes (= EMT stop_id)
```

What the script does:

1. It logs in and prints only the answer's code, its key names, the token lifetime and the daily counter.
   - It never prints the credentials or the token.
   - It never saves the login answer, because that answer names the account.
2. For each stop, it requests arrivals. It saves the raw answer, scrubbed, **outside the repository**: by default in
   `../vialo-madrid-private/emt/`, or in the folder set by `VIALO_PRIVATE_DIR`.
3. It compares the answer's keys with the keys the adapter reads, and prints a few rows.
4. It runs the same stop through the server's adapter.

Exit codes:

| Code | Meaning |
|---|---|
| 0 | The answer parsed end to end. |
| 1 | Failure. |
| 2 | No credentials set. |
| 3 | No network. |

Open points the captures must settle (listed at the top of `src/realtime/adapters/emt-arrivals.ts`):

| Question | How the adapter handles it today |
|---|---|
| Is a stop-wide request (`/stops/{stop}/arrives/`, no line) accepted? | The spec has a required `lineArrive` segment and documents no "every line" value. If EMT rejects the stop-wide form, the adapter reports `unrecognized-response`. |
| Which OK code do arrivals return: `"00"` or `"03"`? | Both are accepted. The spec documents `"03"` for arrivals. |
| Does `estimateArrive` hold seconds to arrival, with `999999` meaning no estimate? | The adapter reads it so. The spec's field descriptions are shifted by one row, so this is the only consistent reading. |
| Is `line` the public line name (`1`) or EMT's route_id (`001`, which is the public name of another line)? | The adapter reads it as the public name. If it is a route_id, the adapter must map it before anything is shown. |
| Which `apiCounter` keys hold the daily use and the limit? | `current` and `dailyUse`, read only when both are numbers. Otherwise there is no quota check. |

## 4. Marking the adapter verified (a code change, reviewed like any other)

Only a maintainer can mark the adapter verified, after reading real captures. It takes four steps, in one reviewed change:

1. Fix any open point the captures contradict.
2. In `src/realtime/adapters/emt-arrivals.ts`, set `verifiedLive: true`. Replace `EMT_UNVERIFIED_QUALIFIER` with a
   qualifier that names the verification date and stop, as `tmb-ibus.ts` does.
3. Update `test/realtime/emt-arrivals.test.ts`. The payloads stay synthetic: they follow the verified format, but no
   EMT response is committed.
4. Update the EMT operator's `noRealtimeReason` in `src/regions/madrid.ts`.

## 5. Quota

MobilityLabs counts calls per day. Two things keep this server within the quota:

- **Caching.** The server asks for a stop at most once every 20 s (`ttlSeconds`) and reuses one login while the token
  is valid.
- **A safety margin.** When the login reports a daily counter, the server stops requesting arrivals once 95% of the
  quota is used. Those answers carry the reason `daily-quota`, and EMT times stay scheduled until the next login
  reports a new day.
