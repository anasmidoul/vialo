# Vialo on Vercel Functions

This guide covers running the remote MCP endpoint (`/mcp`) on Vercel without a server to maintain. It uses the same server code as the Docker deployment ([remote-mcp.md](remote-mcp.md)) and stdio, with the same tools and schemas. The [Docker deployment](remote-mcp.md#deploying-it-publicly) still works unchanged.

## How it works

| Piece | What it is |
|---|---|
| `api/mcp.js` | The Vercel Function. It is a two-line shim over `src/vercel.ts`, which builds the same HTTP server as `transit-mcp-http` and hands it each request. |
| `vercel.json` | Holds the build command, the region (`cdg1`, Paris, close to the Catalan feed servers), the routes for `/mcp` and `/health`, and the rule that puts `data/store/**` in the function. |
| Data snapshot | The build command, `scripts/vercel-build.sh`, runs `node dist/src/ingest.js --region <id>` for each region in `TRANSIT_MCP_REGIONS` (without it, for `TRANSIT_MCP_REGION`, default catalonia), the same ingest as everywhere else (for Madrid it first generates the Metro stations feed). The resulting SQLite store (Catalonia about 420 MB, Madrid about 383 MB) ships **inside** the function, one per region. |
| Refresh | Data is refreshed by redeploying. `.github/workflows/refresh-data.yml` calls a Vercel Deploy Hook once a day. |
| Live data | Fetched on demand and cached in each running instance, as in the Docker deployment. |

This design gives the following guarantees:

- **Immutable, versioned snapshots.** Each deployment has exactly one store, read-only. Concurrent requests read the same file, and no ingest ever runs while serving.
- **Atomic publication.** A new snapshot goes live when Vercel switches production to the new deployment. Requests already running finish on the old deployment.
- **A failed ingest publishes nothing.** If the feeds cannot be fetched or fail validation, the build fails and production keeps serving the last good deployment. Instant rollback works as for any Vercel deployment.
- **Stale data is reported.** If refreshes keep failing, `/health` reports `degraded` once the store is older than `TRANSIT_MCP_STORE_MAX_AGE_HOURS` (72 h). Every answer from the timetables still carries its feed dates.

**The server is stateless.** Consecutive requests from one client may reach different instances, so `src/vercel.ts` always sets `TRANSIT_MCP_HTTP_STATELESS=1`:

- every POST is answered by a fresh MCP server over the shared, already-open store;
- no `Mcp-Session-Id` is issued;
- GET and DELETE answer 405.

None of the tools keeps per-session state, so their answers are identical to the stateful server's (`test/remote/stateless.test.ts`).

**Large function.** The function is larger than the classic 250 MB limit, so it uses Vercel's large-functions beta (up to 5 GB, Node.js runtime, Fluid Compute). New projects are enrolled automatically. An existing project opts in with the environment variable `VERCEL_SUPPORT_LARGE_FUNCTIONS=1`.

## Settings

`src/vercel.ts` and `api/mcp.js` set these. A project environment variable of the same name overrides a default; `TRANSIT_MCP_HTTP_STATELESS` cannot be overridden.

| Variable | Value on Vercel | Why |
|---|---|---|
| `TRANSIT_MCP_HTTP_STATELESS` | `1` (fixed) | Instances do not share sessions. |
| `TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS` | `1` | Vercel's edge sets `X-Forwarded-For` to the client address. |
| `TRANSIT_MCP_HTTP_ALLOWED_HOSTS` | the project setting, plus `VERCEL_URL`, `VERCEL_BRANCH_URL` and `VERCEL_PROJECT_PRODUCTION_URL` | Host check. Set it to your custom domain, e.g. `mcp.example.org`. |
| `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` | `fgc` | A project value adds to this default, never replaces it. FGC live data stays off until its reuse terms are resolved ([data-licensing.md](data-licensing.md)). Renfe and AMB live data stay on: their terms allow it (AMB checked word for word on 2026-12-15). TMB live data needs keys, which are not set, so TMB is scheduled-only. |

Do not set TMB keys or other secrets in a public deployment unless you intend to serve that data publicly.

## Deploying

1. **Create the project.** Use framework "Other" and Node.js 22.x. `vercel.json` provides the rest.
2. **Preview from a clean public tree only.** `vercel deploy` uploads the working directory minus `.vercelignore`. Run it from a checkout of the public repository, never from a tree with private material.
3. **Production from Git.** Connect the project to the GitHub repository, with production branch `main`. Pushes to `main` deploy.
4. **Daily refresh.**
   1. In the project's Settings > Git > Deploy Hooks, create a hook for `main`.
   2. Store its URL as the repository secret `VERCEL_DEPLOY_HOOK_URL`. Treat it as a secret: anyone with it can trigger builds.
   3. The workflow calls it daily. Without the secret it does nothing.
   4. GitHub pauses scheduled workflows in repositories with no activity for 60 days, so check that it still runs.
5. **Custom domain** (DNS hosted elsewhere): add only the subdomain to the project. At the DNS host, create the CNAME Vercel shows for it.
   - If the apex domain belongs to another Vercel team, Vercel also asks for a TXT record at `_vercel.<apex>`. That record proves access without moving the apex.
   - Leave the apex's existing records alone.
   - A CAA record, if present, must allow Let's Encrypt.
   - Set the project environment variable `TRANSIT_MCP_HTTP_ALLOWED_HOSTS` to the custom host (for example `mcp.example.org`) for Production. Otherwise the server answers 403 on that host, because the host names Vercel provides are fixed when each deployment is built.
6. **Monitoring.** Set the repository variable `VIALO_HEALTH_URL` to `https://<host>/health` (the monitor also checks that `/health` names Catalonia as the default region). Two workflows use it, and each fails on its own, so GitHub's failure email names which one broke. Without the variable both do nothing. Watch Active CPU under the team's Usage tab: Hobby pauses the whole team when an allowance runs out.
   - **`Monitor deployment`: is the server up?** Every 3 hours it reads `/health`. It fails when the endpoint is down, not `ok`, or its data is older than 48 hours. Timetable horizons are reported, not alarmed, until they are close: from 7 days before a feed's last service date `/health` lists a warning (with `daysLeft` per feed; status still `ok`), and every run shows it as an annotation and in the job summary, which sends no email. A daily run at 07:11 UTC (and a manual run) fails only when a timetable ends within 3 days, so a publisher that is late costs at most one email a day for the last few days. After the last date the first step fails as for any expired timetable.
   - **`Monitor AMB live data`: are AMB live arrivals flowing?** Five times a day (06:41 to 18:41 UTC, every 3 hours) it runs `scripts/amb-live-check.ts`. The script calls `stop_board` on `https://<host>/mcp`, the MCP endpoint next to `/health`, the way a client does. It reads the answer's own provenance and checks two signals:
     1. **Feed:** the `amb-trip-updates` feed is `live` and at most 180 s old. 180 s is the server's own limit for that feed (`staleAfterSeconds`), past which answers stop calling AMB data live. AMB publishes every 30 s and the server caches it for 30 s, so a normal answer is 30 to 90 s old.
     2. **Live rows:** at least one live AMB departure in the next 60 minutes at one of three hubs: Hospital de Bellvitge (`AMB_001789`), Badalona Pompeu Fabra (`AMB_100800`) and Plaça de la Vila, Santa Coloma (`AMB_001101`). Each has at least 10 scheduled AMB departures an hour between 07:00 and 21:00, Sundays and holidays included.

     It stops at the first hub with a live row, so a normal run is one call. A feed problem fails at once, since every stop shares the feed. It tries the next hub only when the feed is fresh but this hub has no live row, so the check fails only when the feed is fresh and all three hubs show no live row. It runs only between 07:00 and 21:00 Madrid time (DST handled), when every hub has buses. A scheduled run outside that window prints `skipped: outside service hours` and passes. A manual run (Run workflow) checks at any hour; at night, when few buses run, it can fail with `no live rows at hubs`. A normal run costs about 0.5 to 0.6 s of Active CPU, almost all of it fetching the AMB feeds, because a 30 s cache is always cold after 3 hours. That is under 1 % of the Hobby allowance, and at most 3 calls, about 2 %. A network error, timeout or gateway error (502, 503, 504) is retried once after 10 s, so a single blip does not fail the run. Any answer, a 403 or 429 included, is final. A healthy run makes no extra request, and the retry adds at most one call per hub, only when the endpoint could not be reached.

     The failure line in the job log and summary names the signal:

     | Signal | Meaning | First look |
     |---|---|---|
     | `endpoint` | No tool answer: network error, HTTP error (403 host, 429 firewall, 503 paused) or JSON-RPC error. Network errors, timeouts and 502/503/504 fail only after one retry | `Monitor deployment`, the Vercel project |
     | `AMB disabled` | `amb` is in `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` | The project's environment variables |
     | `AMB feed stale` | The feed's age in seconds is over 180 | Is ambmobilitat.cat publishing? Is the server clock right? |
     | `AMB feed fetch failed` | `fetch-failed`, `http-status`, `decode-failed` and similar, with the server's detail | The AMB feed URL, function logs |
     | `AMB feed not live` | Fetched but not usable, e.g. `low-resolution-rate` or `static-feed-expired` | The daily data refresh: the timetable no longer matches the feed |
     | `no live rows at hubs` | Feed fresh, but no live AMB row at any hub | Trip matching, or a large AMB disruption |
     | `no hub answered` | The hub stop ids returned no AMB data | Stop ids changed after a refresh: update `HUBS` in the script |

## More than one region

One project, one deployment, every region: set `TRANSIT_MCP_REGIONS` (for example `catalonia,madrid`; the first is the
default region). The build ingests each region and checks that no stop, route or trip id exists in two of them; the
function routes each tool call to the region it names. Unset, the project serves `TRANSIT_MCP_REGION` (Catalonia) alone.
Design, routing rules, measurements and the national rail plan: [multi-region.md](multi-region.md).

Production sets `catalonia,madrid` since 2026-12-25. Try a new region on a Preview first, then add it to Production,
each with the maintainer's approval. The deploy hook, monitor and firewall rule stay as they are: one of each covers
every region, and `/health` keeps `region` as the default region and lists each region under `regions`.

### Start-up time and memory with two regions

Measured on a Vercel preview serving `catalonia,madrid` (cdg1, 19 December 2026, commit bff9d19, 40 tool calls in
two passes about 4.6 s apart). The function's own log line (`http call`, `ms`, `cpuMs`, `rssMb`) is the source; the
same day's Production calls (Catalonia only) are the comparison.

| | Two regions (preview) | Catalonia only (Production) |
|---|---|---|
| New instance ready (stores open, no data read yet) | 332 ms, 164 MB | not measured |
| First `plan_journey` on a new instance | 2.8 s (1.56 s CPU) | not measured |
| Later Madrid `plan_journey` | 0.37–0.66 s (0.36–0.65 s CPU); one at 1.7 s | n/a |
| Catalonia `plan_journey` | 1.7–1.9 s (1.48–1.52 s CPU) | 1.9–2.0 s (1.59–1.66 s CPU) |
| First `stop_board` for a region on an instance | 0.16–0.91 s (64–611 ms CPU) | 1.0 s (0.77 s CPU) |
| Later `stop_board` | 4–18 ms | not measured |
| Memory in use (RSS) | 392–645 MB; Madrid alone 426–545 MB | 318–415 MB |

- **A region's data is read on its first use, not at start-up.** Each new instance pays it once per region: about
  2 s more for the first journey plan and up to 0.9 s for the first board. Vercel ran at least two instances during
  this sequential test, and each paid its own first calls.
- **Memory grows with use and stays well under the limit.** Two regions peaked at 645 MB against 415 MB for Catalonia
  alone. Instances run with 2 GB, so the margin is about 3×. Provisioned memory is billed on the 2 GB instance size,
  so two regions do not change that line of the bill; CPU per call is the cost that matters.
- **The wall time a client sees is not tool time.** From one laptop, calls took 0.1–6.2 s end to end while the function
  logged 4–18 ms for boards; Production showed 1.0–4.2 s for calls of 10 ms–2.0 s. The difference is outside the function
  (network, TLS, the client's MCP handshake and, on previews, Deployment Protection). It was not broken down further.
- **Nothing here is tuned.** Reading both regions at start-up would remove the first-call delay but bill that CPU on
  every new instance, including instances that only ever serve one region. Decide with traffic data.

## Limits and cost (Hobby plan)

| | Hobby includes (per month) | Vialo's use |
|---|---|---|
| Active CPU | 4 CPU-hours | The binding limit. Billed Active CPU per call, measured on a Vercel preview (cdg1, December 2026, 8 calls per tool, on a new and on a warm instance): `plan_journey` 0.8–1.1 s on average (up to 1.4 s); `check_journey_disruptions` 0.03–0.3 s on average (up to 1.2 s); `lines_at_stop` 0.03–0.14 s (up to 0.9 s at a large station on a new instance); `stop_board`, `nearby`, `resolve_stop`, `fare_quote` 25–60 ms; `coverage_report`, `service_alerts`, `recommend_fare_title` 10–16 ms; `initialize` plus `tools/list` about 40 ms. A new instance's first request was billed 50 ms. That is about 13,000 journey plans a month, or about 11,000 mixed conversations. Vercel ran about 2.5× slower per call than a recent laptop, so do not size from local measurements. |
| Invocations | 1,000,000 | Each tool call costs 1–4 HTTP requests (initialize, list, call). |
| Provisioned memory | 360 GB-hours | Instances run with 2 GB; measured peak use was 415 MB for Catalonia alone and 645 MB with two regions. |
| Fast Origin Transfer | 10 GB | Answers are a few KB each. |
| Builds | No byte limit; 45 min per build | About 2–4 minutes a day. |

**Hobby does not charge for overage. It pauses the whole team** (503 `DEPLOYMENT_PAUSED`), which does not resume on its own until the usage window allows. Run Vialo in a Hobby team of its own so a pause cannot affect other projects. Hobby is for "personal or non-commercial use" (Vercel Terms, section 4).

## Rate limiting on serverless

- **The built-in limiter counts per instance.** Its per-address token buckets are in memory, so on Vercel they limit each instance separately, not the service as a whole. Treat them as a local backstop.
- **For a service-wide limit**, add a Vercel Firewall rate-limiting rule. Hobby includes one rule (fixed window, keyed by IP, 1 M allowed requests a month), and it is enforced before the function runs.
- **Claude's requests come from Anthropic's shared outbound addresses.** A per-IP rule must therefore be generous, for example 1,200 requests a minute. It stops a single abusive address, not a distributed flood.
- **The limits protect availability, not the monthly CPU budget.** One client sending `plan_journey` at the default 120 requests a minute uses about 2 CPU-minutes a minute, so the whole month's 4 CPU-hours in about 2 hours. Keep the endpoint in its own Hobby team, so that a pause affects nothing else.
- **A true per-user limit across instances** needs a shared store such as Redis, which this setup deliberately does not use.

## Verifying a deployment

```bash
curl -s https://<host>/health                     # status ok, store version, feed dates
node <client> https://<host>/mcp                  # initialize, tools/list (11), tools/call
```

Check these as well:

- `coverage_report` names FGC live data as disabled on this server, and Renfe and AMB live as available.
- `X-Forwarded-For` sent by a client does not change the address the server logs.
- The function log shows `vercel instance ready in … ms` once per new instance.
