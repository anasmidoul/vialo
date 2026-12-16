# Official real-time sources: what exists and what each needs

Checked 2026-12-12. No accounts were created, no keys or tokens requested and no terms accepted
to produce this survey; the TMB checks below use a key the maintainer already held. Labels: **VERIFIED** means seen in an official spec or page and, where possible,
confirmed live; **REPORTED** means from a secondary source; **NOT FOUND** means searched for and
absent.

## Summary

| Operator | Official real-time source | Access | In this server |
|---|---|---|---|
| Rodalies (Renfe) | GTFS-RT trip updates, alerts, vehicle positions (data.renfe.com) | Open | **Live**, measured |
| FGC | GTFS-RT (dadesobertes.fgc.cat) | Open | **Live**, measured |
| AMB buses | GTFS-RT trip updates + alerts (ambmobilitat.cat) | Open | **Live**, verified (alerts only while fresh) |
| TMB bus | iTransit stop arrivals (api.tmb.cat) | Free TMB key, per deployment | **Live, stop-level** with a key; verified against real responses 2026-12-12 (stop 108) |
| TMB metro | i-Metro station arrivals (api.tmb.cat) | Same TMB key | **Live, stop-level** with a key; verified against real responses 2026-12-12 (station 122) |
| TMB metro alerts | Alerts API (api.tmb.cat/v1/alerts/metro) | Same TMB key | **Live**: passed the 90% matching gate on 2026-12-12 (one distinct dataset: all captures byte-identical; separate feed, own gate) |
| TMB bus alerts | Alerts API (api.tmb.cat/v1/alerts/bus) | Same TMB key | Integrated; **not live**: below the 90% matching gate when measured, see below |
| TRAM | TRAM Open Data API (opendata.tram.cat): GTFS-RT trip updates + alerts, active vehicles, occupancy; vehicle positions Trambesòs only | Free self-service registration (OAuth2 client credentials) | Not integrated: unverified with real authenticated responses, shared-use terms unanswered. Steps: [tram-access-request.md](tram-access-request.md) |
| Sagalés | None found | — | Scheduled only |

## Madrid (checked 2026-12-16)

| Operator | Official real-time source | Access | In this server |
|---|---|---|---|
| Cercanías Madrid (Renfe) | The national Renfe GTFS-RT feeds (trip updates, alerts, vehicle positions) | Open | **Live**, measured: 381/381 trips and 389/389 stop updates match the timetable over 3 snapshots; 97.6 % of running trips carry an update |
| EMT Madrid alerts | GTFS-RT ServiceAlerts (`openapi.emtmadrid.es/v1/bus/servicealerts/proto`) | Open | **Live**: 109/109 selectors match the timetable |
| EMT Madrid arrivals | MobilityLabs REST, stop arrivals | Login (account or app credentials), per deployment | Adapter built, **unverified**: never labelled live until real responses are captured ([emt-credentials.md](emt-credentials.md)) |
| CRTM (interurban, urban, Metro Ligero) | None open (CRTM's live data goes to Google Maps under a private agreement) | — | Scheduled only |
| Metro de Madrid | None open (the app backend is not a public API and is not used) | — | No timetable, no live data |
| EMT Fuenlabrada | GTFS-RT via Optibus | Open, **licence not published** | Not enabled |

## TMB metro and alerts (developer.tmb.cat)

- **i-Metro arrivals — VERIFIED** (official spec; a live call without a key returns `401`).
  - Endpoint: `GET https://api.tmb.cat/v1/itransit/metro/estacions?estacions=122,321&app_id=…&app_key=…`
  - Spec: https://developer.tmb.cat/assets/api-docs/v1/imetro/swagger.json
  - Shape: `{timestamp (ms), linies:[{codi_linia, nom_linia, color_linia, estacions:[{codi_via,
    id_sentit, codi_estacio, linies_trajectes:[{codi_trajecte, desti_trajecte,
    propers_trens:[{codi_servei, temps_arribada (absolute epoch ms)}]}]}]}]}`. TMB says the
    data is refreshed about every 10–15 s.
- **Bus and metro alerts — VERIFIED** (official spec; a live call without a key returns `401`).
  - Base: `https://api.tmb.cat/v1/alerts`. Metro paths: `/metro/channels/WEB[/routes/{route}[/stops/{stop}]]`.
    Bus paths: `/bus/channels/WEB[/messagetypes/ALL/{routes|stops}/{code}]`.
  - Spec: https://developer.tmb.cat/assets/api-docs/v1/alteracions/swagger.json
  - Both return `{status, data:{alerts:[…]}}`. Metro alerts list affected lines, directions,
    stations and entrances, plus dates and published texts. Bus alerts list affected lines and stops,
    cause, type and begin/end times.
- **Join to the timetable — VERIFIED in the store.** `codi_estacio` is the `stop_code` of the
  `TMB_1.<code>` platforms (122 → `TMB_1.122` Espanya); parent stations are `TMB_P.6660<code>`. Lines
  join on `nom_linia` = `routes.short_name` (L1 → `TMB_1.1.1`).
- **NOT FOUND:** TMB GTFS-RT, vehicle positions, or a separate lift/escalator status API. Metro
  alerts can name station entrances.
- **Terms:** the same TMB licence as bus arrivals: free; cite TMB and the update time; don't alter;
  use only for the application declared at registration.

**What is integrated (built from real keyed responses captured 2026-12-12T13:23:34Z; those captures
are maintainer-only, as are the synthetic responses that kept real line/stop pairings. The public
tests use payloads written from the published formats with invented lines and stops).**

- **i-Metro arrivals** (`tmb-imetro`, feed `tmb-metro-arrivals`): keyed, stop-level, like iTransit.
  The platform's `stop_code` goes in; predictions come out with the line, the direction as
  published (`id_sentit`, with `codi_via` as the track), and the destination (`desti_trajecte`).
  The feed time is `timestamp`, and each prediction must be a plausible epoch-ms time. Metro
  platforms (`TMB_1.*`) are sent to this feed and bus stops (`TMB_2.*`) to iTransit, through
  `stopIdPrefixes` in the region config. Parent stations (`TMB_P.*`) go to neither. Verified with
  one metro station (station 122) on 2026-12-12.
- **iTransit bus arrivals:** checked against real responses for stop 108 (TMB buses attached; buses
  in the `amb` namespace left out). Real responses also carry `info_bus`
  (`accessibilitat.estat_rampa`). The spec does not document it, so it is ignored and never shown.
  `npm run verify:tmb` reports it as a known undocumented field, not as drift.
- **Alerts: two independent feeds.** `tmb-alerts-metro` (`/alerts/metro/channels/WEB`) and
  `tmb-alerts-bus` (`/alerts/bus/channels/WEB`), each fetched on demand and cached for 120 s, with
  no background polling. Each has its own fetch, failure and 90% resolution gate, so a bus matching
  problem never decides whether metro alerts are live (and a failed bus request never blanks the
  metro answer). Neither API returns a data timestamp, so an answer is TMB's current state at the
  time of the fetch, and the answer says so.
  - Lines map by short name within `TMB_1.*` (metro) or `TMB_2.*` (bus).
  - Metro stations map by `stop_code`. The L9N/L10N codes use another scheme (four digits where
    the GTFS `stop_code` has three). Codes are never rewritten: a station whose code is
    not a `stop_code` is accepted only when exactly one `TMB_1` stop has the same name (accents and
    case ignored) **and** is served by the resolved line.
  - Bus `ways[].stops` are, per the spec, "Parades afectades pel trajecte" (affected stops), so each
    affected stop becomes a stop-level entity on its line. A line with no listed stops is
    line-level. A stop that does not resolve is counted and **not** widened to the whole line.
  - Bus stop codes that `TMB_2` does not have resolve to the `AMB_` stop with the same code **and**
    identical name **only if the alert's line serves that stop** (shared TMB/AMB stop-code registry;
    evidence and rejected alternatives in [entity-resolution.md](entity-resolution.md)). In the
    current static data no TMB route serves an `AMB_` stop, so this never applies; such a stop stays
    unlocated on its line.
  - Effects (only codes whose meaning is known are mapped):
    - metro PP7/PP8/PP9 (entrance, lift, escalator) → `ACCESSIBILITY_ISSUE`: informational. These
      appear in `service_alerts` and as notes, and never mark a journey disrupted or at-risk.
    - metro PP2 (interchange passage closed) → `OTHER_EFFECT`: unclassified, because it can break a
      transfer.
    - bus typeId 1, 3, 4 → `STOP_MOVED`; 2 → `NO_SERVICE`; 6, 7, 8 → `DETOUR`.
    - bus typeId 30 → `OTHER_EFFECT`: unclassified, because the category ("Dispositius de
      mobilitat") does not say what changes; it can cover cancelled stops or suspended service.
    - Any other code → `OTHER_EFFECT`, never guessed. TMB's own codes are kept in `sourceCodes`.
  - **Measured on 2026-12-12 (`npx tsx scripts/measure-tmb-alerts.ts`, re-run after the shared-code
    fallback was made to require that the alert's line serves the stop).** The captures do NOT add up to independent evidence: the four bus captures of 13:23:34Z,
    13:43:50Z, 13:53:09Z and 14:38:38Z were **byte-identical** (one distinct alert dataset); two
    later bus captures (16:06Z, 16:18Z) had the same alert bodies, only TMB's `version` field
    changed. Every metro capture that day was byte-identical. Each figure below is therefore one
    measurement on one dataset per network. The real captures are maintainer-only (TMB's terms limit
    reuse to the registered application), so they are not in this repository. A deployer with their
    own key can repeat the measurement: `npm run verify:tmb`, then `npx tsx scripts/measure-tmb-alerts.ts`.
    - Metro: passed the 90% gate → **live**. `check_journey_disruptions`
      uses them for metro legs; `service_alerts` and `stop_board` present them as current.
    - Bus: below the 90% gate, none matched through the shared registry → **scheduled-only**
      (`low-resolution-rate`); the gate was not lowered. Matched bus alerts are listed with that
      label; alerts on nearby lines whose stops could not be located are reported as
      `unlocatedAlerts`, never dropped. Journey checks use only a live alert snapshot (the gate is
      re-applied on every fetch), so at this match rate they do not use bus alerts.
    - The unresolved bus references are: no stop given (code `0`), provisional detour stops with
      address-style names that are not in the timetable, codes in no namespace of the ATM GTFS, and
      codes whose only same-code, same-name stop is an `AMB_` stop the alert's line does not serve.
      No deterministic crosswalk exists for them.
    - The counts, alert contents and alert/line/stop pairings behind these results are
      maintainer-only, like the captures ([data-licensing.md](data-licensing.md)).
- **No trip-level join:** TMB has no GTFS-RT. Arrivals are stop-level only and are never matched to
  timetable trips, so `plan_journey` legs on TMB stay scheduled-only.

## TRAM (Trambaix / Trambesòs)

- **TRAM Open Data API — VERIFIED from the official manual** (https://opendata.tram.cat/manual_en.pdf,
  read 2026-12-12). Self-service registration at https://opendata.tram.cat/ (name, surname, DNI,
  phone, email). OAuth 2.0 client credentials at `POST https://opendata.tram.cat/connect/token`;
  Bearer token valid 1 h, then re-requested; base `https://opendata.tram.cat/api/v1/`. Real-time:
  `gtfsrealtime?networkId=` (GTFS-RT; vehicle positions "available only on the Trambesòs network"),
  `GtfsRealtimeAlerts?networkId=`, `activevehicles`, `Occupancy`, `Alterations`. Networks: TRAMBAIX
  (id 1 in the manual's example) and TRAMBESÒS (id not stated). Details, steps and open questions:
  [tram-access-request.md](tram-access-request.md).
- **Live checks without credentials (2026-12-12):** the token endpoint is live (an OpenIddict
  `invalid_request` error for a request without `client_id`), and `/api/v1/networks` answers `401` with a Bearer challenge.
  Several documented real-time paths answered `200` **without** a token. The manual requires a token
  on every call, so this is treated as unintended and is not used; see the access doc.
- **Correction:** an earlier pass recorded opendata.tram.cat as "NOT FOUND as a public API (a
  back-office app with no third-party registration)". That was wrong: the registration form and the
  manual exist.
- **NOT FOUND:** published terms of use, a licence, attribution wording or rate limits for the API, and
  any statement on whether one registration may serve a public server's users. The manual says the
  client secret is "non-transferable". Shared use is not assumed; TRAM is asked explicitly.
- **Not yet verified:** any authenticated response. Id formats, freshness and per-network capability
  are measured by `npm run verify:tram` once the operator has registered.
- **ATM T-mobilitat token (secondary):** https://t-mobilitat.cat/web/t-mobilitat/dades-obertes marks
  real time as available for TBX, TBS, TMB and AMB; the token request process, endpoint and format
  are not published. Terms: https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes. ATM
  contact channels (VERIFIED, https://t-mobilitat.cat/web/t-mobilitat/canals-de-contacte): no
  email; web form https://t-mobilitat.cat/web/t-mobilitat/atencio-i-ajuda/queixes, phone 900 928 900
  (07:00–23:00) and 012.
- **Transporta'm (third-party app, REPORTED):** an app listed on datos.gob.es
  (https://datos.gob.es/en/applications/transportam; GPL-3.0, by an individual developer) that
  shows TRAM among other operators. Its only stated source is ATM T-mobilitat open data. It says
  nothing about TRAM's API coverage, and its private endpoints were not inspected.
- The Mobility Database and Transitland list only the static TRAM feeds (mdb-1003, mdb-1004).

**What the code needs.** The token helper exists (`src/realtime/oauth.ts`, tested). A TRAM adapter will
be written once real captures show the id formats. If the ids join the static `TBX_`/`TBS_` GTFS, the
GTFS-RT trip updates and alerts plug into the existing generic GTFS-RT path. TRAM becomes live only
above the unchanged 90% gate, per feed, and only where TRAM's terms allow the deployment.

## Regulation (REPORTED)

EU Delegated Regulation 2017/1926 (MMTIS) originally made dynamic data optional. Amendment
(EU) 2024/490 phases in dynamic data, such as disruptions and real-time status, for large urban
nodes like Barcelona, with deadlines from 2025 to 2028 by data type. This supports asking ATM, TMB
and TRAM to publish real-time data on Spain's National Access Point (NAP). It gives no individual a
right to a private token.

- https://eur-lex.europa.eu/eli/reg_del/2017/1926/oj
- https://eur-lex.europa.eu/eli/reg_del/2024/490/oj

## Not yet checked

- The Generalitat open-data portal (analisi.transparenciacatalunya.cat) and data.europa.eu.
- NAP dataset search, which needs an API key. Only the Mobility Database mirror of it was checked.
- Barcelona's city portal (opendata-ajuntament.barcelona.cat), checked only briefly.

## Actions for the server operator

1. **TMB** (bus arrivals, metro arrivals, bus and metro alerts): register at https://developer.tmb.cat
   and follow [tmb-credentials.md](tmb-credentials.md). Ask quota questions, and whether GTFS-RT is
   planned, at developer@tmb.cat.
2. **TRAM:** register at https://opendata.tram.cat/, put `TRAM_CLIENT_ID`/`TRAM_CLIENT_SECRET` in
   `.env`, run `npm run verify:tram`, and send TRAM the questions in
   [tram-access-request.md](tram-access-request.md): shared use of one registration, attribution and
   caching, rate limits, DNI alternatives, id formats, and the tokenless responses observed.
3. **ATM (optional):** through https://t-mobilitat.cat/web/t-mobilitat/atencio-i-ajuda/queixes (as a
   "consulta"), ask for the T-mobilitat real-time token's endpoint, format and terms, and whether
   publication on the NAP under MMTIS (EU 2017/1926 as amended by 2024/490) is planned.
