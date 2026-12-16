# TMB Tickets as a route to a rider's T-mobilitat data

Question: can Vialo, with the rider's consent, connect to their TMB Tickets account (`tickets.tmb.cat`, section "Soportes T-mobilitat") and read their real T-mobilitat data, read-only?

Research date: 16 Dec 2026. Method:
- the public page and its public JavaScript bundles (the code every visitor's browser downloads);
- public help pages and TMB's published conditions.

What was not done:
- no login;
- no call to any `api.tmb.cat` endpoint, including the ones the bundle calls with TMB's embedded keys;
- no sign-in or registration request to TMB's identity server;
- no transaction, and no contact with anyone.

Field names below come from the frontend code. The responses themselves were not seen.

Follows [the read-only connection research](t-mobilitat-read-only-connection.md), which found that TMB runs a Keycloak OIDC server but found no account API. **This route changes that part of the finding:** a TMB account API that returns a rider's T-mobilitat supports and titles does exist, behind TMB's OIDC tokens. What has not changed is that nothing authorises Vialo to use it.

## Verdict: CONDITIONAL (NO for today)

**Technically feasible, closer than any route found before.** TMB Tickets is a browser app that signs the rider in with standard OpenID Connect (Keycloak realm `tmb`, authorization code with PKCE). It then reads the rider's supports, titles, profiles and orders from TMB's API with an ordinary bearer token. A third-party read is therefore a standard OAuth integration in shape. It needs no password handling, no scraping and no card cryptography.

**Not available to Vialo today.** Every piece Vialo would need is TMB's to grant, and none is offered:

1. A Vialo client registration in realm `tmb`. TMB Tickets uses its own client, `tickets`; Keycloak accepts its redirect URIs for TMB's site only.
2. Permission at TMB's API gateway for tokens issued to that client, ideally limited to read-only calls by a dedicated scope.
3. Terms that allow a third party to use the API. The API is undocumented and not part of TMB's developer offer, which covers transport data only.
4. Because the data comes from T-mobilitat's central system (ATM), ATM's permission for TMB to share it with a third party.

The specific mechanism that would make it YES: OAuth 2.0 authorization code with PKCE (RFC 6749, RFC 7636) at `auth.tmb.cat`, for a client registered to Vialo, with a read-only scope accepted by `api.tmb.cat` for the support, customer and order reads listed below.

Using TMB's own client or keys, or a token copied out of the rider's browser, would not be a legitimate substitute:
- it impersonates TMB's website;
- it relies on endpoints TMB has not offered to third parties;
- it puts the rider's session credentials in Vialo's hands.

## 1. Architecture and authentication

```text
 Rider's browser
   │
   ▼
 tickets.tmb.cat ── static Angular app ("ecommerce-resident-webvenda"), S3 + CloudFront
   │  keycloak-js: url https://auth.tmb.cat/auth, realm "tmb", clientId "tickets",
   │  onLoad "check-sso" (silent SSO), PKCE S256, token refresh
   ▼
 auth.tmb.cat (Keycloak, realm "tmb")
   ·  same realm as developer.tmb.cat (client "developer-portal-next")
   ·  TMB account / JoTMBé: email + password, or Google, Facebook, Apple, AMB
   │  access token (Bearer)
   ▼
 api.tmb.cat (TMB API gateway)
   ├─ /v3/ecommerceresidents/v2/…     authenticated: the bearer token is added to every /v3 call
   │     tmobilitat/mediums, tmobilitat/customer…, sell-service/orders…, atm/…
   ├─ /v3/jotmbe/clients/v1/customer   authenticated: TMB account (JoTMBé) profile
   └─ /v1/ecommerceresidents/v2/…     public: catalogue, technical parameters, translations
         (app_id / app_key query keys embedded in the bundle)
   │
   ▼
 T-mobilitat central system (ATM's SIC), behind TMB's backend
```

Findings:

| Question | Finding | Evidence |
|---|---|---|
| How does login work? | OpenID Connect through `keycloak-js`: authorization code flow with PKCE S256, silent SSO on load, token refresh | Bundle config `keycloak:{url:"https://auth.tmb.cat/auth",realm:"tmb",clientId:"tickets"}`; `onLoad:"check-sso"`, `silentCheckSsoRedirectUri`; keycloak-js defaults to `pkceMethod "S256"` |
| Same identity provider as TMB? | Yes: realm `tmb` at `auth.tmb.cat`, the realm whose discovery document was read earlier | Same issuer |
| Same account as TMB App? | Same TMB account (JoTMBé) per TMB's help pages. Same realm for the app: likely, not confirmed (app internals not examined) | [TMB App FAQ](https://www.tmb.cat/ca/barcelona/tmb-app-t-mobilitat/centre-ajuda-tmb-app/faq) |
| OAuth for external applications? | No third-party client is offered: no documentation, developer programme or consent scope for account data. Keycloak's registration endpoint is advertised but its policy is unknown, and it was not tried | Discovery document; [developer tools page](https://tmb.cat/en/tmb-app-and-other-apps/tools-for-developers) offers transport data APIs |
| Account APIs after login? | Yes, for TMB's own frontend: `api.tmb.cat/v3/ecommerceresidents/v2/…` with the rider's bearer token | Bundle: interceptor adds `Authorization: Bearer` to every `api.tmb.cat/v3` call (`bearerExcludedUrls: ["^((?!://api.tmb.cat/v3).)*$", …]`) |

Other observations from the bundle:

- **Embedded keys.** The bundle carries app_id / app_key pairs used for the public `/v1` calls, plus a second pair named `appIdTmbPrivate` / `appKeyTmbPrivate`. Values are not reproduced here. They are TMB's credentials for TMB's website; Vialo must never use them.
- **Pre-production remnants.** The bundle also names a pre-production host (`pre.c1.cloud-2.tmb.cat`) and `testEndPoint` paths. These are not relevant to a legitimate integration and were not touched.
- **Feature flags** show what the site does today:
  - on: linking a T-mobilitat account by PIN, invoice requests for T-mobilitat purchases, Bizum and Apple Pay;
  - off: recharges of T-mobilitat titles, quick purchase, quick recharge, refunds of subscriptions.

## 2. API map and access restrictions

All of these are **internal frontend (backend-for-frontend) endpoints of TMB's web shop**. None appears in public documentation; a search for "ecommerceresidents" finds nothing public. Their existence does not authorise anyone but TMB's own clients.

| Endpoint (base `api.tmb.cat/v3/ecommerceresidents/v2/`) | Method | Used for | Access |
|---|---|---|---|
| `tmobilitat/mediums?equipmentCode=…&includeProfiles=true&includeUnderAge=true` | GET | The supports page: every support of the rider and their dependants | Rider's bearer token (client `tickets`) |
| `tmobilitat/mediums/medium/{id}`, `…/searchByProduct/{code}`, `…/defaultMediumProductCode` | GET | One support; supports holding a given title | Same |
| `tmobilitat/mediums/medium/{id}/block`, `/unblock`, `/pin`, `/sendPin`, `/linkProfile`, `/unlinkProfile`, `…/product/{code}/block` | POST | Changes: block, unblock, PIN, link or unlink a fare profile | Same. **Write operations: out of scope** |
| `tmobilitat/customer`, `tmobilitat/customer/{id}?includeProfilesIncludingExpired=…`, `customer/customers`, `customer/authorized`, `customer/profileHistory` | GET | T-mobilitat customer, fare profiles (current and expired), people the rider manages, profile history | Same |
| `tmobilitat/customer/…PICA`, `linkCustomerAndTransferProfileToTMobilitat`, `verifyByMail`, `verifyByPin…`, `underAgeCustomer/unlink` | POST | Account creation, linking, identity checks, profiles | Same. **Write: out of scope** |
| `tmobilitat/customerRequest/…`, `customerRequest/statusHistory/{id}` | GET / POST | The rider's requests (profiles, data changes) and their status | Same |
| `sell-service/orders`, `sell-service/ordersPendingPayment` | GET | Shopping and recharge history; invoices are requested and downloaded from here | Same |
| `/v3/jotmbe/clients/v1/customer` (and `/billing-data`) | GET | TMB account profile, billing data | Same |
| `/v1/ecommerceresidents/v2/business-parameters/…`, `technical-parameters/…`, `translation/…` | GET | Catalogue, prices, settings, UI text | Public gateway keys embedded in the site |

## 3. Account data the supports section shows

The supports page makes one read, `GET tmobilitat/mediums` with profiles and minors included. It needs no transaction. From the code, a signed-in rider sees the following for each support:

| Data | Field (frontend) | Shown |
|---|---|---|
| Card or phone support, its serial number | `serialNumber`, `mobile`, `format` (e.g. PVC ATM T-16, AMB T-metropolitana) | Yes |
| Support status | `applicationList[0].mediadataStatus`: NOT_ACTIVATED, ACTIVATED, CANCELED, BLOCKED, INSTANTIATED, UNKNOWN; `canceled` | Yes |
| Blocked, by whom, blacklist date | `blocked`, `blockType` (system or customer), `blacklistDate` | Yes |
| Support expiry | `endValidate` | Yes |
| Titles loaded on the support | `applicationList[0].productInstanceList[].productCode`, named from the public catalogue | Yes |
| The title currently in use | `titlePositionInUse` | Yes |
| Fare profiles on the support, with validity | `profiles[]`: `profileCode`, `agencyId`, `startValidity`, `endValidity` | Yes |
| Dependants' supports | `includeUnderAge=true` | Yes |
| Language, accessibility setting | `locale`, `sensorialAidType` | Yes |

Elsewhere in the signed-in area:

- **Orders** (purchases and recharges): order code, date, quantity, zone, price, refund status, and invoice request and download.
- **T-mobilitat customer:** profiles, including expired ones, profile history, people managed, request status.
- **TMB account profile.**

Not found in the frontend code:

- **Remaining trips or balance per title, and an expiry date per title.** The code only lists titles by product code. TMB says a duplicate keeps "the number of trips and the validity left" ([guide](https://www.tmb.cat/ca/atencio-al-client/guia-usuari/com-fer-servir-t-mobilitat)), so the central system has these. The API response might carry them, but this website does not display them.
- **Validation (trip) history.** No endpoint for it in this site.

This list is what TMB's frontend reads. The response may hold more fields; that cannot be known without calling the API, which was not done.

## 4. Feasibility of each mechanism

| Mechanism | Status | Why |
|---|---|---|
| Official OAuth / OIDC flow for Vialo | POSSIBLE WITH AUTHORIZATION | Realm `tmb` supports the right flow (authorization code + PKCE, PAR, refresh). TMB would have to register a Vialo client, define a read-only scope and let `api.tmb.cat` accept it |
| Officially supported API or SDK | NOT FOUND | `ecommerceresidents` and `tmobilitat/mediums` are undocumented internal endpoints of TMB's shop. The developer portal offers transport data only |
| Supported account integration ("connect with TMB") | NOT FOUND | No such feature or programme |
| Reusing TMB's client `tickets` or the keys in the bundle | RESTRICTED | Impersonates TMB's site. Keycloak only redirects to the client's registered URIs anyway |
| Rider pastes a session token, or Vialo drives their browser | RESTRICTED | Handing session credentials to a third party; TMB's account terms forbid passing credentials to unauthorised third parties ([terms](https://www.tmb.cat/es/terminos-y-condiciones-cuenta-tmb)) |
| Rider's password | RESTRICTED | Same terms, and never acceptable for Vialo |
| Other read-only routes (invoice emails, files exported by the rider) | Possible, but not "without manual entry" | The rider could forward the order email TMB sends, or upload an invoice. Both are explicitly out of the goal |

## 5. Comparison of channels

| Data | TMB Tickets (web) | TMB App | T-mobilitat official app / web | Documented third-party integration |
|---|---|---|---|---|
| Supports and serial numbers | Yes | Yes | Yes | None |
| Support status, blocks, support expiry | Yes | Yes (TMB help) | Yes | None |
| Titles loaded, title in use | Yes | Yes | Yes | None |
| Per-title validity and remaining trips | Not in the web code | Likely (the app reads the card by NFC); not confirmed | Yes (account and card) | None |
| Fare profiles and their validity | Yes | Yes | Yes | None |
| Dependants | Yes | Yes | Yes ("people I manage") | None |
| Purchase and recharge history, invoices | Yes, TMB channel purchases | Yes | Yes, invoices | None |
| Validation history | Not found | Not confirmed | Yes (central system) | None |
| Identity provider | `auth.tmb.cat` realm `tmb`, client `tickets` | TMB account; same realm likely | T-mobilitat account (username and password); no OAuth endpoint | — |
| API behind it | `api.tmb.cat/v3/ecommerceresidents` (internal) | Not examined | ATM SIC API restricted to operators' apps | — |

Compared with the previous investigation:

| | Before | Now |
|---|---|---|
| Account API | NOT FOUND | Found: TMB exposes a rider's T-mobilitat supports, titles and profiles to its own website, through a standard OIDC-secured API. That API is TMB's internal one, not offered to third parties |
| What a Vialo integration would need | Two parties to build something new: a consent scope and an API | Mainly authorization on parts that already exist: a client registration, a scope and gateway permission at TMB, plus ATM's consent to share. The fields Abonos needs most are already in the response: supports, titles, title in use, support expiry, profile validity, orders |
| Verdict | NO today, CONDITIONAL | Still NO today. The condition is now specific and smaller |

Per-title expiry and remaining trips, which reminders would want, were not seen in this API's frontend use. A future integration would have to confirm them with TMB.

## 6. The simplest architecture, if TMB grants the authorization

Shown only because the mechanism is clear. Nothing here may be built until a real client registration and permission exist.

```text
 Rider ── chat client ── Vialo (MCP, OAuth 2.1 for Vialo's own users)
                           │  "Connect my TMB account"
                           ▼
          auth.tmb.cat: authorization code + PKCE, client "vialo" (registered by TMB),
          scope e.g. "tmobilitat.read" (consent screen shows exactly what is read)
                           │ code → tokens (server side; refresh token encrypted at rest)
                           ▼
          TmbAccountProvider (read-only adapter): GET tmobilitat/mediums, GET tmobilitat/customer,
          GET sell-service/orders — nothing else, enforced by the scope and by the adapter
                           │
                           ▼
          Abonos: supports and titles view; reminders created from real dates
          with dateSource "verified-account" (e.g. support expiry endValidate, profile endValidity)
```

What it needs:

- a stateful deployment with a small database for linked accounts;
- the AccountProvider port already designed in [the Abonos architecture](../abonos/architecture.md);
- the existing reminders.

Revoking happens at TMB, or through a Vialo "disconnect" that deletes the tokens. No password ever reaches Vialo.

## Sources

- `https://tickets.tmb.cat/es/soportes-t-mobilitat` and its bundles (`main.*.js` and the lazy chunks for supports, shopping history and account), read 16 Dec 2026.
- `https://auth.tmb.cat/auth/realms/tmb/.well-known/openid-configuration` (see the [previous report](t-mobilitat-read-only-connection.md)).
- [TMB App FAQ](https://www.tmb.cat/ca/barcelona/tmb-app-t-mobilitat/centre-ajuda-tmb-app/faq); [How to use T-mobilitat](https://www.tmb.cat/ca/atencio-al-client/guia-usuari/com-fer-servir-t-mobilitat).
- [TMB account terms](https://www.tmb.cat/es/terminos-y-condiciones-cuenta-tmb); [General purchase conditions](https://www.tmb.cat/es/condiciones-generales-compra) (order history and invoices in TMB Tickets and TMB App).
- [Tools for developers](https://tmb.cat/en/tmb-app-and-other-apps/tools-for-developers) (TMB's public APIs: transport data).
