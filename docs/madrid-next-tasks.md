# Madrid: next tasks and what each one needs (prepared 2026-12-17)

Three separate tasks, and the external steps they depend on (section D), follow the timetable work (PRs #36–#42). None of them is started (still so on 2026-12-25). Each needs a decision or an
action that only the maintainer can take. Decision codes (M1–M4) and findings (F…, B…, U…) refer to
[research/madrid-coverage-audit.md](research/madrid-coverage-audit.md).

| Task | Needs first | Credentials | Licence | Code ready |
|---|---|---|---|---|
| A. EMT live arrivals | M1: the maintainer registers | MobilityLabs account (personal) | EMT terms: commercial reuse allowed, credit required | Adapter written, unverified |
| B. Fares | M3: a policy exception, or wait | None | BOCM official gazette (reuse terms to confirm) | No |
| C. Other services | One decision per service (below) | Varies | Varies | No |

## A. EMT live bus arrivals

**What it adds.** Live arrival predictions at EMT stops (Madrid city buses). Today EMT departures are timetable only
(SEGÚN HORARIO); EMT's service alerts are already live.

**Registration (only the maintainer can do this; nothing has been registered).**

1. Register free at https://mobilitylabs.emtmadrid.es ("Regístrate gratis"; sign-up runs through the portal's own
   OAuth page). The form fields, email confirmation and any approval step are not readable without starting the
   sign-up, so they are not described here.
2. EMT's terms (https://mobilitylabs.emtmadrid.es/sip/terms-of-use, §5.3) say dynamic data needs a "identificador
   único y personal", which the user must keep confidential and use exclusively. The terms point to
   `opendata.emtmadrid.es/Formulario.aspx` to request it.
3. Two credential forms work with the login call (EMT's published OpenAPI 3.1 document, v1.1.0):
   `GET /v3/mobilitylabs/user/login/` with headers `email` + `password`, or with an application's `XClientId` +
   `passKey` (optional `XApiKey`). Application credentials come from registering an app in the portal
   ("Registra tu aplicación en el portal"). Use them if offered: they keep the personal password off the server.
4. **Permissions.** The arrivals call, `POST /v2/transport/busemtmad/stops/{stopId}/arrives/{lineArrive}/`, needs
   only the `accessToken` the login returns (security scheme `APIKeyHeader`). The OpenAPI document shows no other
   role, plan or service to enable. Whether the portal asks for one at sign-up is unverified.
5. **Quota.** No public figure. The login answer carries a daily counter, which `npm run verify:emt` prints. EMT
   monitors access and may block an identifier used abusively (§5.4), and may set an expiry with 15 business days'
   notice (§5.3).

**Terms that matter for a public server.** Commercial and non-commercial reuse is allowed (§5.1). Answers must
credit "Powered by EMT de Madrid" (already done). The agreement runs one year and renews by itself; on termination,
data received must be deleted (the server keeps arrivals 20 s in memory only). The terms say nothing either way on
one personal identifier serving a public audience (F21): that is the risk M1 accepts.

**After registration** ([emt-credentials.md](emt-credentials.md)): credentials go in a local `.env` only; run
`npm run verify:emt`; review the saved captures (kept outside the repository); fix the adapter's open points and
mark it verified in a PR. Putting the credentials on Vercel (Preview, then Production) is a settings change that
needs separate approval.

**Decision M1:** register and accept the unstated public-serving policy, or wait. Asking EMT about quota or public
serving means contacting them: also your call.

## B. Fares

**What it adds.** `fare_quote`, `recommend_fare_title` and fares in journeys. Today every Madrid answer says fares are
unknown.

**Sources.** Official 2026 prices exist only as a PDF (BOCM, 31 December 2025). CRTM's stops carry a fare zone
(`zone_id`), and the 8 zone polygons are public on CRTM's ArcGIS (`CoronasTarifarias_Vigentes_CRTM`). No operator
publishes GTFS-Fares (F23). No 2027 bulletin has been found; the press reports a new payment system for 2027.

**Credentials:** none. **Licence:** the BOCM is an official gazette; its reuse terms have not been read yet and must be
before any table is built. CRTM zones are covered by the CRTM licence already credited.

**Decision M3:** (a) transcribe the BOCM tables by hand into a dated, versioned table, an exception to the rule that
prices come from a feed; or (b) wait for GTFS-Fares. Under (a), the 2027 bulletin should be awaited first. Even then,
Metro's station-count rule was not found and Renfe singles would stay unknown.

## C. Additional services

| Service | Status | Needs | Credentials | Licence |
|---|---|---|---|---|
| Metro de Madrid timetable | CRTM's GTFS expired 2026-05-27; not republished (B1) | CRTM to publish; `npm run check:madrid-sources` watches (#41) | None | CRTM open data |
| Metro de Madrid live, incidents, lifts | Only on Metro's web and app (B2) | M4: permission or an open feed. Metro's legal notice is unread (U2). The app backend is never used. | Unknown | Unknown |
| CRTM live interurban and town buses, CRTM alerts | Exist, not open (F17, B3) | M4: CRTM data agreement, or open publication | Unknown | CRTM licence covers static data only |
| EMT Fuenlabrada (timetable + live) | Feeds respond; no licence stated (F22, B5) | M2: written licence from EMTF, or the NAP copy (needs a NAP login), or leave out | NAP login for option (b) | Unstated |
| Town names on stops, search by town | Measured privately (U4, #40); the join was prepared in #48, closed until the licence is settled | Decision: use INE's municipality list | None | INE: reuse incl. commercial, attribution "Elaboración propia con datos extraídos del sitio web del INE"; licence name unclear (CC BY vs BY-SA) |
| Renfe long distance, OUIGO, iryo, ALSA | National Spain workstream, not Madrid's | Handled there | NAP key (OUIGO, ALSA) | Per operator, in that workstream |

## D. External dependencies: exact steps (read 2026-12-17)

Every step below is the maintainer's: Vialo's tooling never registers, signs in, accepts terms or writes to anyone.
Pages were read without an account; where a page could not be read automatically, it says so.

### What any permission request must cover

So that a yes is usable, a written permission (EMTF, Metro, CRTM) should state: the data (feeds or endpoints); that it
may be served **through a public, free MCP server to AI assistants and their users**; commercial reuse or not; the
credit line; any rate limit; how long answers may be cached (Vialo keeps live data ≤ 20 s in memory); and whether the
permission can end, with what notice.

### EMT Fuenlabrada (decision M2)

The feeds Vialo found (Optibus, static GTFS valid two weeks at a time, plus GTFS-RT) state no licence (F22). Two routes:

1. **The NAP copy (dataset 1628, "GTFS, GTFS RT").** Register at https://nap.transportes.gob.es/Account/SignIn
   ("Formulario de Registro"). Required fields: email, password, first name, surname. Optional fields:
   organisation, position. No tax id is asked. Two boxes accept the
   [conditions of use](https://nap.transportes.gob.es/condiciones-uso) and the
   [data licence](https://nap.transportes.gob.es/licencia-datos); whether an approval step follows is not stated.
   Downloads through the API carry an `ApiKey` header. How the key is issued is only visible after sign-in. Licence
   (MITRAMS "LDA"):
   - commercial and non-commercial reuse allowed;
   - credit "MITRAMS" as the source, and on digital platforms "Powered by MITRAMS" with a link to transportes.gob.es;
   - redistribute "bajo el mismo tipo de licencia";
   - **where the original publisher's licence is more restrictive, it prevails.** EMTF states none, so this route
     reduces the risk without removing it.

   The key goes in a local `.env`, and on Vercel only with approval.
2. **A written licence from EMTF**, covering the points above.

After either route: a feed config with a local-env override (like the CRTM feeds) and `reportTimetableGaps: true`, a
daily refresh (the file is valid for only about two weeks), the credit line, and tests on invented rows.

### Official Madrid fares (decision M3)

- **BOCM:** its [legal notice](https://www.bocm.es/aviso-legal) has no reuse clause. It reserves the site's works and
  calls unauthorised reproduction, except for personal use, an infringement. It does not address the bulletins' content.
  Spanish copyright law (TRLPI art. 13) leaves legal provisions and official acts, such as a fares order, outside
  copyright. Whether that settles reuse is a legal judgement for the maintainer, not a finding here.
- **Comunidad de Madrid open data** (https://www.comunidad.madrid/gobierno/datos-abiertos, linked from the BOCM footer)
  was not checked for a machine-readable fares table. Check it first.
- **If (a) is chosen:**
  1. Use the 2027 fares order once it is published.
  2. Write one dated table per zone and product, each row citing the BOCM issue and page.
  3. Treat Renfe singles and Metro's station-count rule as unknown unless they are in the order.
  4. Give `fare_quote` the table's date and source.
  5. Test with an invented table.

### Metro de Madrid and CRTM live data (decision M4)

- **Metro:** no open data or developer programme was found. Its
  [legal notice](https://www.metromadrid.es/es/aviso-legal) blocks automated reads ("bloqueada por los sistemas de
  seguridad"), so U2 stays open: the maintainer reads it in a browser. Without a written permission, nothing is built:
  the app backend and the website are never used. With one: an adapter in `src/realtime/adapters/`, configured for
  the operator `metro-madrid`, which needs Metro trips first (see "When CRTM republishes a valid Metro GTFS" in
  [madrid.md](madrid.md)).
- **CRTM:** https://datos.crtm.es and its
  [conditions page](https://datos.crtm.es/pages/condiciones) render no text without a browser, so whether the open
  licence covers live data, and any request route, was not read. The maintainer checks both in a browser. Live
  interurban arrivals and CRTM alerts need either an open feed or a written agreement (F17, B3). The undocumented
  widgets API is never used.
- **INE (town names):** the footer's licence name (CC BY 4.0 or CC BY-SA 4.0) also needs a browser check. The reuse
  terms read earlier already allow commercial use with attribution.

Nothing above contacts an operator, accepts a licence or creates an account; each of those steps is the maintainer's.
