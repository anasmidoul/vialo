# Madrid: next tasks and what each one needs (prepared 2026-12-17)

Three separate tasks follow the timetable work (PRs #36–#42). None of them is started. Each needs a decision or an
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
| Town names on stops, search by town | Measured privately (U4, #40) | Decision: use INE's municipality list | None | INE: reuse incl. commercial, attribution "Elaboración propia con datos extraídos del sitio web del INE"; licence name unclear (CC BY vs BY-SA) |
| Renfe long distance, OUIGO, iryo, ALSA | National Spain workstream, not Madrid's | Handled there | NAP key (OUIGO, ALSA) | Per operator, in that workstream |

Nothing above contacts an operator, accepts a licence or creates an account; each of those steps is the maintainer's.
