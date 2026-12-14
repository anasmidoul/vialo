# TRAM real-time: registration, verification and the questions to ask TRAM

Status on 2026-12-12: **TRAM answers are scheduled-only.** This is not because no API exists. TRAM
publishes a documented Open Data API with self-service registration. It stays scheduled-only for two
reasons: the API has not yet been checked against real authenticated responses, and TRAM has not said
whether one registration may serve a public server's users.

Official manual: https://opendata.tram.cat/manual_en.pdf (portal: https://opendata.tram.cat/). An
earlier pass of this project wrongly called opendata.tram.cat "a back-office app with no
third-party registration". That conclusion is withdrawn.

Only the server operator can register. The project never creates accounts or requests credentials
for anyone.

## What the manual documents (VERIFIED by reading it, 2026-12-12)

- **Registration.** Fill in the form at https://opendata.tram.cat/. The credentials (a client id and
  a client secret) arrive by email. The form asks for name, surname, **DNI**, phone and email, plus a
  captcha. The manual says of the secret: "This password is non-transferable and must be stored
  safely to prevent security breaches."
- **Token.** OAuth 2.0 client credentials:
  - `POST https://opendata.tram.cat/connect/token`, body `application/x-www-form-urlencoded` with
    `grant_type=client_credentials`, `client_id`, `client_secret`;
  - the response is `{"token_type":"Bearer","access_token":"…","expires_in":3600}`;
  - a token lasts 1 hour, then a new one must be requested (this flow has no refresh token);
  - every API call sends `Authorization: Bearer <token>`, otherwise `401`.
- **API base.** `https://opendata.tram.cat/api/v1/`. Lists are paginated (`page`, `pageSize` up to
  100; `page=0` returns everything) with `X-Pagination-*` and `X-Total-Count` headers.
- **Networks.** "There are currently two networks: TRAMBAIX and TRAMBESÒS." The manual's example gives
  TRAMBAIX `id: 1`. **It never states the TRAMBESÒS id** (probably 2, unverified): `GET /networks`
  returns it once registered. Lines T1–T3 belong to TRAMBAIX and T4–T6 to TRAMBESÒS. In the alerts
  feed, `routeId` "1"–"6" stands for T1–T6.
- **Real-time and service endpoints:**

  | Endpoint | Content | Networks (per the manual) |
  |---|---|---|
  | `gtfsrealtime?networkId=` | GTFS-RT protobuf (trip updates) | both |
  | same URL, "GTFS real time vehicle position" | GTFS-RT vehicle positions | **Trambesòs only** |
  | `GtfsRealtimeAlerts?networkId=` | GTFS-RT alerts: JSON by default, protobuf with `Accept: application/x-protobuf`; ids `rt-` (ongoing) and `sc-` (scheduled); `cause` only on ongoing ones | both |
  | `activevehicles?networkId=&lineId=` | vehicles with next stop, metres since origin stop, `delay` (seconds, positive = late) | both |
  | `Occupancy`, `Occupancy/{networkId}[/{vehicleId}]` | occupancy level, EMPTY … FULL | both |
  | `Alterations` | service changes, type 0 Warning / 1 Info, lines T1–T6 | both |
  | `stopTimes[/{code}]` | next **scheduled** trams (not live); one code per direction | both |

- **Static reference.** `networks`, `lines`, `stops` (with `gtfsCode`, `outboundCode`, `returnCode`),
  `routes`, `trips`, `connections`, `pointsOfSale` and `offices`.
- **Not in the manual:** terms of use, a licence, attribution wording, rate limits, or any statement
  that one registration may serve other people.

## What has NOT been verified

- No call has been made with credentials, because nobody has registered yet. So the trip and stop id
  formats, the freshness of the data, and whether vehicle positions really exist only on Trambesòs
  are all unchecked. Our static ATM GTFS uses `TBX_<n>`/`TBS_<n>` route ids, `TBX_2546_0002`-style
  trip ids and `TBS_2034`-style stop ids with `stop_code` values such as `A_VERD`. How the
  API's ids map onto these is exactly what `npm run verify:tram` measures.
- **Observed without a token (not used):** during the first check, several documented real-time paths
  (`gtfsrealtime`, `GtfsRealtimeAlerts`, `activevehicles`, `Alterations`, `Occupancy`, `stopTimes`)
  answered `200` with no `Authorization` header, while `/api/v1/networks` answered `401`. The manual
  says every call needs a token, so this is treated as unintended. The project does not use, decode or
  build on tokenless access, and it stopped probing after confirming the status codes. It is worth
  telling TRAM (question 6 below).

## The legal question: one registration for every user?

**Unresolved: do not assume shared use is allowed.** The manual calls the secret "non-transferable".
That clearly rules out handing the secret to others, for example by committing it or shipping it in a
client. It does not say whether a server that keeps the secret private may use it to answer
questions from the public. No published terms answer this. Until TRAM confirms in writing:

- a self-hosted deployment where the operator uses **their own** registration for their own use is
  the safe reading;
- a public, multi-user deployment must not turn TRAM live on one person's registration;
- the secret is never committed, logged or shared (`.env` only, like the TMB keys).

## Steps for the server operator

1. **Register** at https://opendata.tram.cat/ with your own details. The form asks for a DNI. If you
   do not have one, ask TRAM first (question 4). Wait for the email with the client id and secret.
2. **Store the credentials** in `.env`, which is git-ignored; never commit them:

   ```
   TRAM_CLIENT_ID=...
   TRAM_CLIENT_SECRET=...
   ```

3. **Run** `npm run verify:tram`. The script:
   - requests a token;
   - calls `networks`, then for each network `gtfsrealtime`, `GtfsRealtimeAlerts` (protobuf),
     `activevehicles` and `Occupancy/{id}`, then `Alterations` and `stops`, about 12 requests in all,
     each with the Bearer token;
   - saves the captures under `data/verify/tram/` (git-ignored), with secrets scrubbed;
   - prints how the feed's trip, stop and route ids join the static GTFS, both as-is and with the
     `TBX_`/`TBS_` prefix.

   Run it 2–3 times at different hours, as was done for TMB.

4. **Send the questions below** to TRAM, and attach the run output if a question turns on what it
   shows.
5. **Integration, after steps 3–4.** A TRAM adapter will use the token helper in
   `src/realtime/oauth.ts` (cached until shortly before its 1-hour expiry; dropped after a `401`). The
   real-time feed will join through whatever id mapping the captures prove. TRAM becomes live only if:
   - the real snapshots pass the region's existing 90% resolution threshold, per network and per
     feed, as TMB metro and bus alerts are gated separately;
   - TRAM's answer on shared use allows the deployment it will run in.

   Until then every TRAM answer keeps its scheduled-only label.

## Questions for TRAM (send through https://opendata.tram.cat/ or tram.cat customer service)

> **Assumpte / Subject:** API Open Data TRAM — condicions d'ús per a un servidor de codi obert
>
> Bon dia / Hello,
>
> I develop Vialo, a non-profit open-source server that answers questions about public
> transport in Catalonia [project URL]. I would like to use the TRAM Open Data API
> (https://opendata.tram.cat/manual_en.pdf). It is fetched only when a user asks a question (no
> continuous polling), with the source and update time cited and the data unaltered.
>
> 1. **Shared use:** the manual says the client secret is non-transferable. May a server that keeps
>    the secret private use one registration to answer questions from members of the public? If
>    not, what is the right route for a public service?
> 2. **Redistribution and attribution:** may derived information (next trams, delays, alerts) be
>    shown to users, and briefly cached (≤ 2 minutes)? What attribution wording is required? Under
>    which licence or terms is the data published?
> 3. **Limits:** what rate limits apply, and what minimum interval between requests do you recommend?
> 4. **Registration:** the form asks for a DNI. Can non-residents register with an NIE or a
>    passport, and can an organisation register?
> 5. **Identifiers:** do the GTFS-RT `trip_id`, `stop_id` and `route_id` match the static GTFS
>    (`TBX.zip`/`TBS.zip`, or the ATM aggregated feed with `TBX_`/`TBS_` prefixes)? What is the
>    TRAMBESÒS network id? Are vehicle positions available only on Trambesòs?
> 6. **Unauthenticated access:** on 2026-12-12 some real-time paths (e.g. `gtfsrealtime`,
>    `GtfsRealtimeAlerts`, `activevehicles`) answered without a token, unlike `/api/v1/networks`. I am
>    reporting this in case it is unintended; I do not use it.
> 7. **Changes:** is there a channel announcing API changes or outages?
>
> Thank you. — [Full name] — [contact email]

## ATM T-mobilitat token (secondary path)

ATM's open-data catalogue (https://t-mobilitat.cat/web/t-mobilitat/dades-obertes) also marks TBX and
TBS real time as available behind an ATM token whose endpoint and format are not published. With
TRAM's own documented API, this is no longer the main path. The placeholder feed
`atm-aggregated-realtime` (`ATM_OPEN_DATA_TOKEN`) stays unverified and is never treated as live.
ATM's contact channels are listed in [realtime-sources.md](realtime-sources.md).
