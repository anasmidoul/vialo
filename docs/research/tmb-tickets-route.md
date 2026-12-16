# TMB Tickets as a route to a rider's T-mobilitat data

Question: can Vialo, with the rider's consent, connect to their TMB Tickets account (`tickets.tmb.cat`, section "Soportes T-mobilitat") and read their real T-mobilitat data, read-only?

Research date: 16 Dec 2026. Method:
- the public page and all 95 public JavaScript files it loads (the main bundle and 94 lazy-loaded chunks: the code every visitor's browser downloads);
- TMB's public developer portal pages;
- public help pages, TMB's published conditions and privacy policy.

What was not done:
- no login;
- no call to any `api.tmb.cat` endpoint, including the ones the bundle calls with TMB's embedded keys;
- no sign-in or registration request to TMB's identity server;
- no transaction, and no contact with anyone.

Field names below come from the frontend code. The responses themselves were not seen. Section 3 separates what the frontend code shows from what TMB has documented: TMB has documented none of it.

**Correction (16 Dec 2026).** The first version of this report said per-title expiry and remaining trips were "not found in the frontend code". That was wrong: it had read only the main bundle and four chunks. The lazy-loaded chunk that renders each title on the supports page (`782.*.js`) reads and shows a title's own expiry date, its remaining units or balance, and its recharges. Section 3 and the comparison in section 5 are corrected; the verdict does not change.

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
| OAuth for external applications? | No third-party client is offered: no documentation, developer programme or consent scope for account data. Keycloak's registration endpoint is advertised, as Keycloak does by default, but no document invites its use or states its policy, and it was not tried | Discovery document; [developer tools page](https://tmb.cat/en/tmb-app-and-other-apps/tools-for-developers) offers transport data APIs |
| What does TMB's developer portal register? | Applications that get **app_id / app_key** pairs for the "TMB API". Its licence covers "static data of the public transport service in GTFS format and real-time data supplied through the TMB API" only, and its documentation lists "API v1" only. These are application keys for transport data, not delegation of a rider's account | [Portal terms](https://developer.tmb.cat/docs/terms-conditions) |
| A user-facing way to authorize a third party? | None. "People I manage" (`customer/authorized`) covers dependants inside TMB's system, not applications | Bundle |
| Account APIs after login? | Yes, for TMB's own frontend: `api.tmb.cat/v3/ecommerceresidents/v2/…` with the rider's bearer token | Bundle: interceptor adds `Authorization: Bearer` to every `api.tmb.cat/v3` call (`bearerExcludedUrls: ["^((?!://api.tmb.cat/v3).)*$", …]`) |

Inference, labelled as such: the portal's FAQ names 3scale (Red Hat's API manager), which can secure an API with OpenID Connect through Keycloak and create a Keycloak client per developer application. If TMB ever offered the account API as a product in its portal, that would be the natural registration path. Nothing shows TMB has done or plans this.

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
| `tmobilitat/mediums/medium/{id}`, `…/searchByProduct/{code}`, `…/defaultMediumProductCode`, `…/mediumRequest/{id}` | GET | One support; supports holding a given title; status of a support request | Same |
| `tmobilitat/mediums/medium/{id}/block`, `/unblock`, `/pin`, `/sendPin`, `/linkProfile`, `/unlinkProfile`, `…/product/{code}/block` | POST | Changes: block, unblock, PIN, link or unlink a fare profile | Same. **Write operations: out of scope** |
| `tmobilitat/customer`, `tmobilitat/customer/{id}?includeProfilesIncludingExpired=…`, `customer/customers`, `customer/authorized`, `customer/medium/{id}`, `customer/profileHistory` | GET | T-mobilitat customer, fare profiles (current and expired), people the rider manages, the customer behind a support, profile history | Same |
| `atm/subsidizedRegister` | GET | ATM certification for subsidised profiles | Same |
| `tmobilitat/customer/…PICA`, `linkCustomerAndTransferProfileToTMobilitat`, `verifyByMail`, `verifyByPin…`, `underAgeCustomer/unlink` | POST | Account creation, linking, identity checks, profiles | Same. **Write: out of scope** |
| `tmobilitat/customerRequest/…`, `customerRequest/statusHistory/{id}` | GET / POST | The rider's requests (profiles, data changes) and their status | Same |
| `sell-service/orders`, `sell-service/ordersPendingPayment`, `sell-service/order/{code}`, `…/existTMobilitatCompleteInvoice`, `sell-service/order/invoice/{id}/document/` | GET | Shopping and recharge history; one order; invoice status and PDF | Same |
| `/v3/jotmbe/clients/v1/customer` (and `/billing-data`) | GET | TMB account profile, billing data | Same |
| `/v1/ecommerceresidents/v2/business-parameters/…`, `technical-parameters/…`, `translation/…` | GET | Catalogue, prices, settings, UI text | Public gateway keys embedded in the site |

## 3. Account data the supports section shows

The supports page makes one read, `GET tmobilitat/mediums` with profiles and minors included. It needs no transaction.

### What is observed and what is documented

| Source | What it establishes | Status |
|---|---|---|
| TMB Tickets frontend code (main bundle and chunks, including `782.*.js`) | The endpoints and field names below, and how the site interprets them | **Observed**: TMB's implementation, can change without notice |
| A real API response | Date formats, time zone, which fields are present for which titles | **Not seen**: no call was made |
| A published API contract or schema from TMB | Anything a third party could rely on | **None exists** |
| TMB's public help pages | The rules only: each title's validity regime; a duplicate keeps "the number of trips and the validity left" ([guide](https://www.tmb.cat/ca/atencio-al-client/guia-usuari/com-fer-servir-t-mobilitat)) | Documented, no schema |

Everything in the tables below is in the first row: observed frontend fields, not a contract.

### Fields the frontend reads

| Object | Fields (frontend) |
|---|---|
| Support | `serialNumber`, `mobile`, `format` (e.g. PVC ATM T-16, AMB T-metropolitana), `canceled`, `endValidate` (support expiry), `profiles[]`. Under `applicationList[0]`: `mediadataStatus` (NOT_ACTIVATED, ACTIVATED, CANCELED, BLOCKED, INSTANTIATED, UNKNOWN), `blocked`, `blockType` (system or customer), `blacklistDate`, `locale`, `sensorialAidType`, `titlePositionInUse`, `productInstanceList[]` |
| Title on a support (`productInstanceList[]`) | `productCode` (named from the public catalogue), `instanceStatus` (UNKNOWN, ACTIVE, AVAILABLE), `blockType`, `regularizedAmount` (restitution balance), `productContRechargeList[]` |
| One load of a title (`productContRechargeList[]`) | `reloadDate`; `instanceProduct`: `startValidateDate`, `endValidateDate`, `remainingUnits`, `validationCounter`, `rechargeable` |
| Fare profile | `profileCode`, `agencyId`, `startValidity`, `endValidity` |
| Dependants | Their supports come in the same read (`includeUnderAge=true`) |
| Order | `orderCode`, `orderDatetime`, `paymentStatus`, `productAmount`, `discountAmount`, `finalAmount`, `refunded`, `productsDescription`, `items[]` (`productDescription`, `productType`, `productZoneNumber`, `quantity`, `supportSerialNumber`, `refunded`), `customerInvoices[]` (`invoiceNumber`, `invoiceType`) |

The T-mobilitat customer record (name, document, contact, birthday, profiles, manager) and the TMB account profile are also read elsewhere in the signed-in area. Abonos needs none of that personal data.

### Three different expiry dates

The frontend keeps these apart; none is derived from another, and Vialo must not derive one from another either.

| Date | Field (frontend) | How the site uses it |
|---|---|---|
| Support (card) expiry | `endValidate` on the support | Support validity |
| **Title expiry** | `instanceProduct.endValidateDate` of the latest entry in `productContRechargeList` by `reloadDate` | Shown as the title's expiration date (dd/MM/yyyy). The code treats the title as spent once `endValidateDate` plus one day has passed, so it is the **last valid day** |
| Title start | `instanceProduct.startValidateDate` | Progress bar of a time-based title |
| Fare profile validity | `startValidity` / `endValidity` on the profile | Profile list, "about to expire" warnings |

Other title data the site shows:

- **Remaining trips or balance:** `instanceProduct.remainingUnits`, with a progress bar for titles counted in units; `regularizedAmount` as a restitution balance.
- **Title states:** in use, spent (no units left, or past its last valid day), pending initialization, pending charge, pending recharge, cancelled, empty.
- **Pending initialization:** a time-based title loaded but not yet validated. Its validity starts at the first validation, so it has no expiry date yet. A reminder must not invent one.

Not found in the frontend code:

- **Validation (trip) history** beyond `validationCounter`. No endpoint for it in this site.
- **Any export or "share with an app" feature.**

Unconfirmed until a real response is seen under an authorised integration: date formats and time zone, whether every title carries `productContRechargeList`, and how trip-based titles without an end date appear.

## 4. Feasibility of each mechanism

| Mechanism | Status | Why |
|---|---|---|
| Official OAuth / OIDC flow for Vialo | POSSIBLE WITH AUTHORIZATION | Realm `tmb` supports the right flow (authorization code + PKCE, PAR, refresh). TMB would have to register a Vialo client, define a read-only scope and let `api.tmb.cat` accept it |
| Officially supported API or SDK | NOT FOUND | `ecommerceresidents` and `tmobilitat/mediums` are undocumented internal endpoints of TMB's shop. The developer portal offers transport data only |
| Supported account integration ("connect with TMB") | NOT FOUND | No such feature or programme |
| Reusing TMB's client `tickets` or the keys in the bundle | RESTRICTED | Impersonates TMB's site. Keycloak only redirects to the client's registered URIs anyway |
| Rider pastes a session token, or Vialo drives their browser | RESTRICTED | Handing session credentials to a third party; TMB's account terms forbid passing credentials to unauthorised third parties ([terms](https://www.tmb.cat/es/terminos-y-condiciones-cuenta-tmb)) |
| Rider's password | RESTRICTED | Same terms, and never acceptable for Vialo |
| GDPR right of access and portability (GDPR arts. 15 and 20) | Exists, manual | Per TMB's [privacy policy](https://www.tmb.cat/es/politica-de-privacidad), the rider writes to TMB's data protection officer, who answers within two months. A one-off copy, not a live feed |
| Other read-only routes (invoice emails, files exported by the rider) | Possible, but not "without manual entry" | The rider could forward the order email TMB sends, or upload an invoice. An order carries the title, zone and support serial, but not the title's expiry or remaining trips. Both are out of the goal |

## 5. Comparison of channels

| Data | TMB Tickets (web) | TMB App | T-mobilitat official app / web | Documented third-party integration |
|---|---|---|---|---|
| Supports and serial numbers | Yes | Yes | Yes | None |
| Support status, blocks, support expiry | Yes | Yes (TMB help) | Yes | None |
| Titles loaded, title in use | Yes | Yes | Yes | None |
| Per-title expiry and remaining trips | Yes: title expiry `endValidateDate`, `remainingUnits` (chunk `782`) | Likely (the app reads the card by NFC); not confirmed | Yes (account and card) | None |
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
| What a Vialo integration would need | Two parties to build something new: a consent scope and an API | Mainly authorization on parts that already exist: a client registration, a scope and gateway permission at TMB, plus ATM's consent to share. Every field Abonos needs is already read by TMB's frontend: supports, titles, title in use, support expiry, **title expiry and remaining trips**, profile validity, orders |
| Verdict | NO today, CONDITIONAL | Still NO today. The condition is now specific and smaller |

A future integration would still have to confirm the fields with TMB: they are observed, not documented.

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
          A provider implementing AccountProvider (src/abonos/account.ts), read-only:
          GET tmobilitat/mediums (and the customer's profiles) — nothing else, enforced by
          the scope and by the adapter; dates converted to the last valid local day
                           │  AccountSnapshot: supports, titles, profiles, each date with its field
                           ▼
          AccountReminderSync (src/reminders/sync.ts): reminders "verified-account" for the
          support expiry (endValidate), the title expiry (endValidateDate of the latest recharge)
          and the profile expiry (endValidity), moved on recharge, ended when gone
```

What it needs:

- a stateful deployment with a small database for linked accounts;
- a provider behind the read-only `AccountProvider` port, which exists and is tested with fictional data only ([Abonos architecture](../abonos/architecture.md), [reminders](../abonos/reminders.md));
- the existing reminders and their account sync, which already handle recharges, spent titles and titles pending initialization.

Revoking happens at TMB, or through a Vialo "disconnect" that deletes the tokens. No password ever reaches Vialo.

## Sources

- `https://tickets.tmb.cat/es/soportes-t-mobilitat` and all 95 of its JavaScript files (`main.*.js` and 94 lazy chunks; the title card is `782.8c3aabd31f88188f.js`), read 16 Dec 2026.
- `https://auth.tmb.cat/auth/realms/tmb/.well-known/openid-configuration` (see the [previous report](t-mobilitat-read-only-connection.md)).
- [TMB App FAQ](https://www.tmb.cat/ca/barcelona/tmb-app-t-mobilitat/centre-ajuda-tmb-app/faq); [How to use T-mobilitat](https://www.tmb.cat/ca/atencio-al-client/guia-usuari/com-fer-servir-t-mobilitat).
- [TMB account terms](https://www.tmb.cat/es/terminos-y-condiciones-cuenta-tmb); [General purchase conditions](https://www.tmb.cat/es/condiciones-generales-compra) (order history and invoices in TMB Tickets and TMB App).
- [Tools for developers](https://tmb.cat/en/tmb-app-and-other-apps/tools-for-developers) (TMB's public APIs: transport data); [developer portal terms](https://developer.tmb.cat/docs/terms-conditions) and [FAQ](https://developer.tmb.cat/docs/faq).
- [TMB privacy policy](https://www.tmb.cat/es/politica-de-privacidad) (GDPR rights, data protection officer).
