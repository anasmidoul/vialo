# Remote MCP (Streamable HTTP)

Vialo runs in two ways from the same code:

- **stdio** (`npm start`, `dist/src/index.js`): the MCP client starts the server on your machine. This is unchanged from V1.
- **Streamable HTTP** (`npm run start:http`, `dist/src/http.js`): a long-running server that answers MCP at **`/mcp`**. People can then add Vialo to Claude, or to any MCP client that speaks Streamable HTTP, by pasting a URL.

Both modes expose the same tools, with the same schemas, answers and attribution. They serve Catalonia by default; Madrid, alone or beside it, is a setting ([multi-region.md](multi-region.md)). The rest of Spain is in development, except transport cards (`transport_card`).

The project runs a public server at `https://mcp.vialoo.es/mcp`, with Catalonia and Madrid. Every other URL below, such as `https://mcp.vialo.dev/mcp` or `mcp.example.org`, is a placeholder for your own deployment.

## Contents

- [Architecture](#architecture)
- [Run it locally](#run-it-locally)
- [Configuration](#configuration)
- [Limits for a public beta](#limits-for-a-public-beta)
- [Deploying it publicly](#deploying-it-publicly)
- [Choosing a host](#choosing-a-host)
- [Data: ingest, refresh, storage](#data-ingest-refresh-storage)
- [Health](#health)
- [Logs and monitoring](#logs-and-monitoring)
- [Security](#security)
- [Add it to Claude as a custom connector](#add-it-to-claude-as-a-custom-connector)
- [Other MCP clients](#other-mcp-clients)
- [Limitations](#limitations)

## Architecture

```
src/mcp/runtime.ts       one shared core: region + data dir → AppContext (store, real-time service, fares)
src/mcp/server.ts        createServer(ctx): the tools, used by BOTH transports
src/index.ts             stdio entry:  createServer(ctx) ↔ StdioServerTransport
src/http.ts              HTTP entry:   config, refresh scheduler, signals
src/remote/http-server.ts  node:http server: checks, sessions, /mcp, /health
  └ per session: createServer(ctx) ↔ the SDK's StreamableHTTPServerTransport
src/remote/config.ts     environment → validated HTTP config (refuses unsafe combinations)
src/remote/rate-limit.ts per-client token bucket; client address with an explicit proxy-hop count
src/remote/refresh.ts    scheduled re-ingest in a child process, never two at once
src/remote/health.ts     GET /health
src/vercel.ts            Vercel Functions entry (api/mcp.js): the same server, stateless (docs/vercel.md)
```

- **Transport.** The official MCP TypeScript SDK (`@modelcontextprotocol/sdk` 1.32.2) handles the protocol: `StreamableHTTPServerTransport` does initialization, protocol-version negotiation (2025-11-25 down to 2024-10-07), JSON-RPC, SSE responses and the `Mcp-Session-Id` header. Vialo adds no custom transport.
- **Sessions.** Each MCP session gets its own `McpServer` instance and transport. All sessions share one `AppContext`, which means one read-only SQLite store and one real-time cache. A session ends when the client sends `DELETE /mcp`, when it has been idle too long, or when the server shuts down.
- **No new dependencies.** The HTTP layer uses only `node:http`, `node:crypto` and the SDK that is already installed.

## Run it locally

You need a built store first; see the Quick start in the README.

```bash
npm ci
npm run ingest            # builds data/store (about 1 minute; downloads the public feeds)
npm run build
npm run start:http        # http://127.0.0.1:3000/mcp   (dev: npm run dev:http)
curl -s http://127.0.0.1:3000/health
```

The server prints a line like this on stderr: `[transit-mcp] ready: Streamable HTTP on 127.0.0.1:3000/mcp (region catalonia, real-time online, anonymous, rate limit 120/min per client)`. All logs go to stderr. Nothing is written into MCP responses.

To try it with Claude Code:

```bash
claude mcp add --transport http vialo-local http://127.0.0.1:3000/mcp
```

With Docker (builds the store in a named volume on first start, then re-ingests every 24 h):

```bash
docker compose up --build        # http://localhost:3000/mcp ; /health is 503 until the first ingest finishes
```

## Configuration

All variables are optional except `TRANSIT_MCP_HTTP_ALLOWED_HOSTS`, which is required as soon as the server listens on a non-loopback address. The stdio variables (`TRANSIT_MCP_DATA_DIR`, `TRANSIT_MCP_REGION`, `TMB_APP_ID`/`TMB_APP_KEY`, `TRANSIT_MCP_OFFLINE`, …) work the same way in HTTP mode. An invalid value stops the server at startup with exit code 2 and a message naming the variable.

| Variable | Default | Purpose |
|---|---|---|
| `TRANSIT_MCP_HTTP_HOST` | `127.0.0.1` | Listen address. Use `0.0.0.0` in a container (the image sets it). |
| `TRANSIT_MCP_HTTP_PORT` | `3000` | Listen port. |
| `TRANSIT_MCP_HTTP_ALLOWED_HOSTS` | `localhost,127.0.0.1,[::1]` | Host names accepted in the `Host` header (any port). Required for a non-loopback listen address: set it to your public name, e.g. `mcp.example.org`. `*` turns the check off; don't. |
| `TRANSIT_MCP_HTTP_ALLOWED_ORIGINS` | `https://claude.ai,https://claude.com` | Browser origins allowed to call the server, and the only ones that get CORS headers. Requests without `Origin` (server-to-server, CLI clients) are not affected. `none` allows no browser origin. Wildcards are refused. |
| `TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS` | `0` | Number of reverse proxies in front of the server. With `0`, the client is the TCP peer and `X-Forwarded-For` is ignored. Set it to the exact number of proxies you run, never more, or clients can forge their address. |
| `TRANSIT_MCP_HTTP_RATE_LIMIT_PER_MINUTE` | `120` | Requests per minute per ordinary client address (burst of the same size); `0` disables it. Over the limit: 429 with `Retry-After`. |
| `TRANSIT_MCP_HTTP_SHARED_CLIENT_CIDRS` | Anthropic's outbound ranges `160.79.104.0/21,153.61.208.0/20` | Address ranges that carry many users' traffic. Addresses there get the shared allowance below and no per-address session cap. `none` treats every address as ordinary. |
| `TRANSIT_MCP_HTTP_SHARED_RATE_LIMIT_PER_MINUTE` | `1200` | Requests per minute per address in a shared range; `0` disables it. |
| `TRANSIT_MCP_HTTP_SESSION_RATE_LIMIT_PER_MINUTE` | `60` | Requests per minute per MCP session, whatever the address; `0` disables it. Over it: 429. |
| `TRANSIT_MCP_HTTP_MAX_CONCURRENT_REQUESTS` | `16` | POST requests handled at once, server-wide. Over it: 503 with `Retry-After: 2`, at once, instead of a growing queue. |
| `TRANSIT_MCP_HTTP_MAX_SESSIONS` | `500` | Open MCP sessions in total. At the cap, the least recently used session idle for at least 60 s is closed to admit a new one; if none is, 503 with `Retry-After`. |
| `TRANSIT_MCP_HTTP_MAX_SESSIONS_PER_CLIENT` | `20` | Open sessions per ordinary client address; over it: 429. Not applied to shared ranges. |
| `TRANSIT_MCP_HTTP_SESSION_IDLE_MINUTES` | `30` | Idle sessions are closed after this. The client then gets 404 and starts a new session, as the MCP spec says. |
| `TRANSIT_MCP_HTTP_MAX_BODY_BYTES` | `262144` | Largest request body; over it: 413. |
| `TRANSIT_MCP_HTTP_HEADERS_TIMEOUT_MS` / `_REQUEST_TIMEOUT_MS` | `15000` / `30000` | Time allowed to receive a request's headers / the whole request (slow clients get 408). |
| `TRANSIT_MCP_HTTP_AUTH_TOKEN` | unset (anonymous) | If set (at least 32 characters, e.g. `openssl rand -hex 32`), `/mcp` requires `Authorization: Bearer <token>`. `/health` stays public. |
| `TRANSIT_MCP_INGEST_ON_START` | unset | `1`: if there is no store yet, ingest at startup in the background. |
| `TRANSIT_MCP_REFRESH_INTERVAL_HOURS` | `0` (off) | Re-ingest every N hours in a child process. |
| `TRANSIT_MCP_STORE_MAX_AGE_HOURS` | `72` | `/health` reports `degraded` when the store is older than this. |
| `TRANSIT_MCP_HTTP_STATELESS` | unset | `1`: no MCP sessions. Every POST gets its own server and transport, and GET and DELETE answer 405. For hosts that may send consecutive requests to different instances; the Vercel entry sets it. Session limits then do not apply. |
| `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` | unset | Operator ids whose live feeds are never fetched, e.g. `fgc,amb` (see [data-licensing.md](data-licensing.md)). |

Placeholders for all of them are in [.env.example](../.env.example). Never put real secrets in the image, in `docker-compose.yml` or in the repository. Pass them through your host's secret store or environment.

## Limits for a public beta

**What is known about Claude's traffic.** Claude's connectors reach your server from Anthropic's infrastructure. Anthropic publishes the outbound ranges at https://platform.claude.com/docs/en/api/ip-addresses: `160.79.104.0/21` and `153.61.208.0/20`, read on 2026-12-14. Anthropic notes that these addresses are shared by all its customers, so an address shows that a request came through Anthropic, not who sent it. Vialo therefore never treats an address as a user. Anthropic's documentation does not say whether Claude keeps one MCP session per conversation or starts a new one more often, so the limits work either way.

**What one server can do** was measured on the real Catalonia store, on an Apple-silicon laptop: one process, offline real time, over HTTP.

| Measure | Result |
|---|---|
| `plan_journey` | about 180 ms of CPU per call |
| Every other tool | 1–30 ms per call |
| Mixed load (one plan in five calls) | about 20 calls/s in total |
| Latency at 8 concurrent clients | p95 0.7 s |
| Latency at 32 concurrent clients | p95 5.8 s |
| Memory per open session | about 250 KB |

The tools share one event loop, so more concurrency only adds waiting. Expect similar or lower figures on a small cloud vCPU.

**The limits, and why:**

| Limit | Default | Purpose |
|---|---|---|
| Per MCP session | 60 requests/min | Bounds any one conversation, wherever it comes from. A conversation driven by a model makes a few calls per turn. |
| Per ordinary address | 120 requests/min, 20 open sessions | One person or script with their own address. |
| Per address in a shared range | 1,200 requests/min, no session cap | Many Claude users behind one Anthropic address. 1,200/min is about what the whole server can serve, so this limit is a ceiling, not the main protection. |
| Server-wide concurrency | 16 requests in progress | Protects the server: beyond it, requests fail fast with 503 and `Retry-After` instead of queueing to Claude's 240 s timeout. |
| Server-wide sessions | 500 | About 125 MB. At the cap, the least recently used session idle for at least 60 s is closed, so many short sessions never lock users out. The client then gets 404 and starts a new session, as the MCP spec requires. |

Tests cover both sides. With the defaults, 40 concurrent Claude-like conversations from one Anthropic address all succeed. The same traffic from one ordinary address is throttled. A session over its own limit is refused while another session from the same address keeps working. The concurrency cap, session eviction and range parsing are tested too (`test/remote/limits.test.ts`).

**Tuning.** All limits are environment variables (see [Configuration](#configuration)). If `/health` shows `sessions.active` near the cap, or the logs show many `"reason":"busy"` rejections, the server is at capacity: give it more CPU before raising the limits. The shared ranges come from Anthropic's page; check it when you deploy, and set `TRANSIT_MCP_HTTP_SHARED_CLIENT_CIDRS` if it changes. These limits protect an anonymous read-only service. They are not access control: anyone can send requests through Claude. For a private server, set `TRANSIT_MCP_HTTP_AUTH_TOKEN`.

`TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS` must match your proxies exactly. With `0` behind a proxy, every request appears to come from the proxy, and the server logs a warning the first time it sees `X-Forwarded-For`. With too high a value, clients could claim an Anthropic address. `deploy/compose.yml` sets it to `1` for its single Caddy proxy, which replaces any `X-Forwarded-For` a client sends.

## Deploying it publicly

Claude connects to remote MCP servers **from Anthropic's cloud, not from the user's computer**. The server must therefore be reachable from the public internet over **HTTPS on port 443**, with a valid certificate. This repository does not pick, create or pay for a host.

**Minimum resources** (one region, `catalonia`):

| Resource | Minimum | Recommended | What uses it |
|---|---|---|---|
| Disk | 3 GB persistent | 10 GB | One download set (about 100 MB of zips, the newest kept), two store versions (about 0.4 GB each), room to build a third. |
| RAM | 1 GB | 2 GB | Server about 180 MB RSS idle with a store mapped, plus about 250 KB per open session. The refresh child process peaks at about 300 MB. |
| CPU | 1 vCPU | 2 vCPU | `plan_journey` is CPU-bound; ingest takes 1–2 minutes. |
| Network | inbound 80 and 443 | | Let's Encrypt and Claude. Outbound HTTPS to the public feeds. |

Ephemeral, read-only or network filesystems (NFS, SMB, object-storage mounts) do not work: SQLite needs a local or block-storage volume that survives restarts.

### With the bundled Docker Compose and Caddy

`deploy/compose.yml` runs Vialo and [Caddy](https://caddyserver.com) on one Docker host. Caddy obtains the certificate automatically, redirects HTTP to HTTPS, forwards to Vialo without buffering the SSE responses, and sets `X-Forwarded-For`. Vialo is not published on any host port. The data, certificates and logs live on named volumes, with log rotation.

1. Point a DNS record (A, and AAAA if you have IPv6) for your host name, e.g. `mcp.example.org`, to the server.
   - If your DNS is hosted at a CDN such as Cloudflare, set the record to **DNS only**, not proxied. Behind a CDN proxy every client would appear as a CDN address, which breaks the per-address limits, and the CDN may buffer or cut long MCP responses.
   - If the domain has CAA records, they must allow `letsencrypt.org`.
   - In the VM's firewall, allow inbound 22 (SSH, ideally from your address only), 80 and 443, and nothing else. Port 3000 is never published.
2. On the server, with Docker and the Compose plugin installed:
   ```bash
   git clone https://github.com/anasmidoul/vialo.git && cd vialo
   cp deploy/.env.example deploy/.env      # set VIALO_DOMAIN; optional token / TMB keys
   docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build
   docker compose -f deploy/compose.yml logs -f vialo   # wait for "refresh: ingest ok (store …)"
   curl -s https://mcp.example.org/health              # "status": "ok"
   ```
3. Check it from outside with an MCP client: `claude mcp add --transport http vialo https://mcp.example.org/mcp`, then ask for `coverage_report`.
4. Add it to Claude (see [below](#add-it-to-claude-as-a-custom-connector)).

To update: `git pull`, then the same `up -d --build`. The data volume is kept, and the new container opens the existing store.

### With another proxy or platform

Build the `Dockerfile`; the build fails if the native SQLite module cannot load on that platform. The image was built and tested locally on linux/arm64, and the CI workflow builds and smoke-tests it on linux/amd64.

- Mount a persistent volume at `/data`.
- Set `TRANSIT_MCP_HTTP_ALLOWED_HOSTS=<your host name>`, `TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS=<number of proxies>`, `TRANSIT_MCP_INGEST_ON_START=1` and `TRANSIT_MCP_REFRESH_INTERVAL_HOURS=24`.
- Forward `/mcp` and `/health` to port 3000. The proxy must keep the `Host` header, set `X-Forwarded-For`, and not buffer responses. Its idle upstream keep-alive must be shorter than Vialo's 75 s.

For nginx, that means: `proxy_set_header Host $host; proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_buffering off; proxy_http_version 1.1; proxy_read_timeout 300s;`. nginx's default upstream keep-alive timeout is 60 s.

## Choosing a host

| Option | Persistent storage | Operational complexity | Fit for the beta |
|---|---|---|---|
| **One small VM (any provider) + `deploy/compose.yml`** | The VM's local disk (Docker named volume) | Low to moderate: OS updates, firewall, Docker. TLS is automatic. | **Recommended.** Everything needed is in this repository, it costs least, and nothing is provider-specific. |
| Container platform with volumes (e.g. Fly.io Machines, Railway, Render with a persistent disk) | A platform volume attached to exactly one instance | Low: managed TLS and deploys, but platform-specific config not in this repo | Works if you keep exactly one instance (sessions and limits are in memory) and the volume is on block storage. |
| Serverless containers (e.g. Cloud Run, App Runner, scale-to-zero Container Apps) | None suitable: the local disk is ephemeral, and network filesystems are not safe for SQLite | Low to run, but needs changes | Not suitable: scale-to-zero stops the scheduled refresh, and several instances split sessions. |
| Vercel Functions (`api/mcp.js`, `vercel.json`) | None needed: each deployment carries its own read-only data snapshot, built by the deployment's build step | Low: no server to maintain; data is refreshed by redeploying (a daily deploy hook) | Works, stateless, on the free Hobby plan within its monthly limits. See [vercel.md](vercel.md). |
| Edge runtimes (e.g. Cloudflare Workers) | None | n/a | Not suitable: no native SQLite module, no local disk. |
| Kubernetes (StatefulSet + PersistentVolumeClaim) | PVC | High | Works, but out of proportion for a first beta. |

Check each provider's current prices and terms yourself; they change.

**Shutdown.** On SIGTERM the server stops accepting connections, lets requests in progress finish (up to 10 s), closes all sessions and exits 0. A scheduled ingest still running is stopped. Give the container at least 30 s to stop (`stop_grace_period` in compose).

## Data: ingest, refresh, storage

- **Storage.** `/data` (or `TRANSIT_MCP_DATA_DIR`) holds `downloads/` and `store/<region>/<version>/transit.sqlite`, plus `store/<region>/current.json`, which points at the live version. The server opens the store read-only. Nothing a tool receives can read or write files or the database: tools only run fixed, parameterized queries.
- **First ingest.** With `TRANSIT_MCP_INGEST_ON_START=1`, the server starts at once and, if there is no store, ingests in the background. Until it finishes, `/health` answers 503 and tools answer "no static data". You can also run it yourself: `docker exec <container> node dist/src/ingest.js --prune`.
- **Disk over time.** Each online ingest downloads into a new folder `downloads/<feed>/<UTC time>/`. With `--prune`, which the scheduler always passes, only the newest download per feed and the two newest store versions are kept, so disk use stays flat. A zip or folder you put in `downloads/` by hand is never deleted.
- **Refresh.** `TRANSIT_MCP_REFRESH_INTERVAL_HOURS=24` re-ingests daily in a child process. The new store is built next to the live one and becomes live with an atomic rename of `current.json`. Calls already running finish on the store they started with: each call that reads the store holds a lease, and an old store is closed only when its last lease ends. New calls use the new store. Tests check this under concurrent HTTP traffic with zero failed calls. `--prune` keeps the two newest versions.
- **No overlapping ingests.** Each ingest holds `store/<region>/ingest.lock`, created atomically. A second ingest exits with code 75 ("busy") and changes nothing, whether it comes from the scheduler, `docker exec` or another replica on the same volume. A lock whose process is gone, or that is more than 6 hours old, is taken over. A half-built file left by a crash is removed by the next ingest.
- **Failures.** A failed or timed-out ingest (45-minute limit) leaves the live store untouched. `/health` then reports `degraded` with `last scheduled refresh: failed`, and the next interval tries again.
- **Backup and recovery.** The store is derived data: the public feeds rebuild it byte-for-byte (the store version is a hash of the inputs). Recovery means running an ingest again. Backing up the volume only saves the ingest time. If you do back it up, copy a whole `store/<region>/<version>/` directory and `current.json` while no ingest is running.
- **Restarts** keep the data. The server opens the version named in `current.json` and does not re-ingest on restart (tested with the container).
- **SQLite in your environment.** `better-sqlite3` 13.2.0 is a native module. It needs Node ≥ 22.14 and a glibc Linux (the image uses Debian bookworm). The image build loads it once and fails if it cannot. It was verified in the image on linux/arm64 locally; the CI workflow repeats the check on linux/amd64. Network filesystems (NFS, SMB) are not supported for the volume; use a local or block-storage volume.
- **Freshness is not guaranteed** beyond what the feeds publish. Real-time answers keep their V1 semantics: `live` only for current operator predictions, stale feeds labelled as not current, missing feeds reported as unknown, never as "no disruption".

## Health

`GET /health` (also `HEAD`) returns JSON with no secrets, paths or credentials:

```json
{ "status": "ok", "service": "vialo", "version": "0.2.0", "transport": "streamable-http",
  "region": "catalonia", "realtime": "online",
  "store": { "available": true, "version": "90687bd97997", "ingestedAt": "…", "ageHours": 5,
             "feeds": [{ "feedId": "atm", "sourceLastModified": "…", "lastServiceDate": "…", "expired": false }] },
  "refresh": { "enabled": true, "intervalHours": 24, "running": false, "lastRun": { "outcome": "ok", … }, "nextRunAt": "…" },
  "sessions": { "active": 3, "max": 500 }, "problems": [] }
```

- `ok`: answers 200.
- `degraded`: answers 200, with the reasons in `problems`. It means the store is older than `TRANSIT_MCP_STORE_MAX_AGE_HOURS`, a feed's timetable has ended, or the last refresh failed or timed out.
- `unavailable`: answers 503. It means there is no store yet.

`/health` does not call the real-time feeds; their state is reported inside each tool answer.

## Logs and monitoring

All logs go to stderr as one line per event, with a JSON payload: `docker compose logs`, or your platform's log view.

| Line | Meaning |
|---|---|
| `[transit-mcp] ready: …` | Started; shows the address, region, real-time mode, access mode and rate limit. |
| `http call {"tool":"plan_journey","ms":182,"cpuMs":170,"status":200}` | One tool call: name, duration, process CPU time during the call (an upper bound when calls overlap) and HTTP status. Never the arguments. A stop name or a location is user content and is not logged. |
| `http session-opened` / `session-closed {"reason":…}` | Session lifecycle, with the active count. The reason is `transport`, `idle`, `evicted` or `shutdown`. |
| `http rejected {"reason":…}` | A refused request. The reason is `host`, `origin`, `rate`, `session-rate`, `client-sessions`, `max-sessions` or `busy`. Rejections tied to one client (`rate`, `session-rate`, `client-sessions`) include its address, so that abuse can be traced. That address is personal data: keep logs only as long as you need them (compose rotates them at 5 × 10 MB per container). |
| `http warning` | A configuration problem seen at run time, e.g. `X-Forwarded-For` arriving while no proxy is trusted. |
| `refresh: …` and `ingest: …` | Scheduled ingests and their outcome. |

For monitoring, poll `https://<your host>/health` from any uptime checker. Alert when it is not 200 (no store), and treat `"status":"degraded"` as a warning: an old store, an expired timetable or a failed refresh. The container also has a Docker `HEALTHCHECK` on `/health`. There is no metrics endpoint; the call lines are enough to count calls and latencies per tool.

## Security

- **Access.** By default the server is anonymous, with per-client rate and session limits. Setting `TRANSIT_MCP_HTTP_AUTH_TOKEN` requires a static bearer token on `/mcp`; the comparison is constant-time. In Claude this corresponds to a custom connector whose sign-in method is an API key / static header. **OAuth is not implemented.** The authentication check sits at one place in `src/remote/http-server.ts`, so an OAuth resource-server check can replace it later.
- **DNS rebinding and origins.** The `Host` header must be in the allowlist, and a browser `Origin` must be in the origin allowlist. Both are checked before anything else, and failures answer 403. CORS headers are only ever sent for an allowed origin, never `*`.
- **Limits.** Request body size (413), header and request timeouts (408), per-client rate limit (429), per-client and total session caps, and idle-session expiry. Methods other than POST, GET and DELETE on `/mcp` get 405. A request without a session that is not `initialize` gets 400. An unknown session gets 404.
- **Sessions.** Session ids are random UUIDv4s (`crypto.randomUUID`). A session can only be used with its id; closing one does not affect others.
- **No leakage.** Errors are generic JSON-RPC errors, with no stack traces, file paths, configuration or credentials. Every response carries `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The operator's TMB key is only sent to TMB and never appears in answers, logs or `/health`.
- **Attribution** is built by the server from the data actually used; tool arguments cannot change it.
- **Behind a proxy.** Set `TRANSIT_MCP_HTTP_TRUST_PROXY_HOPS` to the exact number of proxies so that rate limits apply to real clients and not to your proxy. HTTPS is terminated by the proxy; the container speaks plain HTTP on a private port only.

## Add it to Claude as a custom connector

Requirements: your server is public over HTTPS on port 443 (above). Custom connectors are available on Claude's Free (one custom connector), Pro, Max, Team and Enterprise plans; on Team and Enterprise an owner may have to add it for the organization.

1. Open https://claude.ai/customize/connectors (in the Claude app: **Customize → Connectors**), click **+ Add**, then **Add custom connector**.
2. Enter the full URL **including the path**, `https://<your-host>/mcp`, and click **Continue**. Check the name (e.g. `Vialo`).
3. Sign-in method: **No sign-in** for an anonymous server. If you set `TRANSIT_MCP_HTTP_AUTH_TOKEN`, choose the API key option, paste only the token, and under **Send as** pick `Authorization: Bearer`: Claude adds the word "Bearer" itself (not tried with this server). Click **Add**.
4. In a chat, enable it from **+ → Connectors**, then ask, for example, "Next trains from Barcelona Sants to Estació de França?".

These steps follow Anthropic's help page "Get started with custom connectors using remote MCP", read on 2026-12-27.

Claude uses Streamable HTTP (the legacy SSE transport is deprecated) and the tools capability, which is all Vialo needs. Claude limits a tool result to about 150,000 characters and a tool call to 240 seconds. Vialo's answers are far below both.

**What was verified:** the server was tested with the official MCP SDK client over Streamable HTTP, on the protocol version Claude currently negotiates, and the project's own public server, `https://mcp.vialoo.es/mcp`, has been used from claude.ai as a custom connector since December 2026.

## Other MCP clients

Any client that supports Streamable HTTP can use `https://<your-host>/mcp`, for example:

```bash
claude mcp add --transport http vialo https://<your-host>/mcp
claude mcp add --transport http vialo https://<your-host>/mcp --header "Authorization: Bearer <token>"
```

Clients that only speak stdio keep using `dist/src/index.js` locally.

## Limitations

- Two regions exist, Catalonia and the Community of Madrid; the rest of Spain is in development, except transport cards (see the [README](../README.md#all-of-spain)).
- Live data depends on each operator's feed. TMB live data needs the operator's own TMB registration.
- Throughput is bounded by one process and one CPU core (about 5 journey plans per second measured on a laptop). The concurrency cap makes overload fail fast rather than slow.
- One process, one volume. Rate limits and sessions live in memory, so they are per instance and reset on restart. Several replicas need sticky sessions, since a session lives on the instance that created it, and their limits add up. The ingest lock does protect a shared volume.
- No OAuth, no per-user accounts, no usage metering.
- One JSON-RPC message per request: a batch of several is refused with 400, whatever the protocol version, also 2025-03-26, which allows them.
- The bundled Docker setup is for testing and as a starting point. TLS, the domain, backups of the volume, monitoring and log retention are the operator's job.
