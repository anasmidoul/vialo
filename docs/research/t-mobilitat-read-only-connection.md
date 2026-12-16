# Can a user connect their T-mobilitat account to Vialo, read-only?

Question: can a user link their existing T-mobilitat account to Vialo so that Vialo reads their real account data (cards, titles, validity, balance, history), strictly read-only, without the user typing anything in or uploading documents?

Research date: 16 Dec 2026. Method: public documents and public, unauthenticated metadata only. No login, no client registration attempt, no private endpoint, no app decompilation, no contact with anyone. Follows [the account-agent research](t-mobilitat-account-agent.md) and [the legitimate-integration investigation](t-mobilitat-integration-deep.md).

> Update, same day: TMB Tickets turned out to read a rider's T-mobilitat supports and titles from an internal, OIDC-secured TMB API. See [the TMB Tickets route](tmb-tickets-route.md). The verdict below stands, with a narrower condition.

## Verdict: NO today; CONDITIONAL in future

**NO today.** No authorization server will issue Vialo a token that covers T-mobilitat account data, and no API would accept such a token.

**CONDITIONAL in future.** It becomes possible only if both of these happen:

1. The data owner (ATM, which runs the T-mobilitat central system) allows a rider's account data to be read by an outside service with the rider's consent.
2. A party with access, ATM itself or TMB, exposes that read through a consent flow and an API that Vialo may register for.

Vialo cannot bring either about by itself.

One new fact sharpens the picture. TMB runs a standard, public-facing OpenID Connect server (Keycloak, `auth.tmb.cat`, realm `tmb`), which TMB's own developer portal uses. The sign-in machinery a delegated "connect your account" flow would need therefore already exists at TMB. Three things are missing:

- a client registration for Vialo;
- a scope that covers T-mobilitat data;
- an API behind that scope.

All three are TMB's and ATM's to grant. The server existing for TMB does not make it available to Vialo.

## Current architecture: how account data is reached today

```text
 Rider
   │  username + password, or social login (Google, Apple, Facebook, AMB)
   ▼
 ┌──────────────────────────────┐      ┌───────────────────────────────────────┐
 │ TMB App / tmb.cat web         │      │ T-mobilitat app / t-mobilitat.cat      │
 │ (TMB's official clients)      │      │ (ATM's official clients;               │
 │                               │      │  cat.atm.tmobilitat)                   │
 └──────────────┬───────────────┘      └───────────────────┬───────────────────┘
                │ sign-in: TMB account ("JoTMBé")           │ sign-in: T-mobilitat account
                ▼                                           ▼ (username + password)
 ┌──────────────────────────────┐                          │
 │ auth.tmb.cat (Keycloak OIDC)  │  public discovery doc;   │
 │ realm "tmb"                   │  identity claims only    │
 └──────────────┬───────────────┘                          │
                │ TMB account ↔ T-mobilitat account "link"  │
                ▼ (set up by the rider in TMB's channels)   ▼
 ┌──────────────────────────────────────────────────────────────────────────┐
 │ T-mobilitat central systems (SIC), run for ATM                            │
 │  · CAS: central authentication                                            │
 │  · API "restricted to the operators' specific applications" (C-18/2023)   │
 │  · virtual ccTIU: cloud card logic "for external actors" (C-18/2023)      │
 │  · accounts, supports, titles, balance, sales, invoices, validations      │
 └──────────────────────────────────────────────────────────────────────────┘
                ▲
                │ cryptographic keys in SAM / HSM (server side)
 ┌──────────────┴───────────────┐
 │ Card / phone support (NFC)    │  CIPURSE / DESFire; a reader needs the operator keys
 └──────────────────────────────┘

 Vialo: no path into any box above.
   · developer.tmb.cat app_id/app_key: transport data only (stops, buses, planner)
   · no client at auth.tmb.cat; no scope or API for account data; no SIC access
```

## Data fields and how they are actually reached

Legend:

| Label | Meaning |
|---|---|
| CONFIRMED | Public and usable by Vialo |
| POSSIBLE WITH AUTHORIZATION | A mechanism exists, but Vialo needs permission it does not have |
| PRIVATE | Reached only by official clients, through APIs not offered to third parties |
| RESTRICTED | Forbidden by terms, or protected by keys |
| NOT FOUND | No evidence it exists |

| Data | Where it lives | How official clients reach it | Route for Vialo | Status for Vialo |
|---|---|---|---|---|
| Identity: name, email, account id | TMB account (Keycloak realm `tmb`) | OIDC sign-in at `auth.tmb.cat` | OIDC authorization code + PKCE, **if TMB registered Vialo as a client**. Gives identity only | POSSIBLE WITH AUTHORIZATION (identity only) |
| Cards and phone supports on the account | SIC (ATM) | TMB App / T-mobilitat app, through the operator-restricted API | None | PRIVATE |
| Titles loaded (T-usual, T-casual…) | SIC; the support itself | Same | None | PRIVATE |
| Validity and expiry dates | SIC | Same | None | PRIVATE |
| Remaining trips or balance | SIC | Same | None | PRIVATE |
| Purchase history and invoices | SIC / sales systems | Private area: "invoices and post-sale" in TMB App | None | PRIVATE |
| Validation (trip) history | SIC (the card keeps little; history is central) | Official apps | None | PRIVATE |
| Dependants and "people I manage" | SIC | Official apps | None | PRIVATE |
| Any of the above via the rider's password | — | — | Forbidden: TMB's account terms forbid using another person's identity or password and passing credentials to unauthorised third parties; T-mobilitat's notice forbids unauthorised use and systematic extraction | RESTRICTED |
| Any of the above by reading the card over NFC | Support, protected by operator keys | Official apps, with keys held server-side (SAM / HSM, virtual ccTIU) | No public SDK; no keys | RESTRICTED |
| A read-only consent scope ("read my T-mobilitat account") | — | — | — | NOT FOUND |
| A public account, title or history API | — | — | — | NOT FOUND |
| Transport data (stops, real-time, planner) | TMB open data | developer.tmb.cat app_id/app_key | Already used by Vialo | CONFIRMED (not account data) |

## OAuth 2.0 / OIDC: exact feasibility

### TMB has a real OIDC server: CONFIRMED

`https://auth.tmb.cat/auth/realms/tmb/.well-known/openid-configuration` is public (read 16 Dec 2026). It advertises:

| Item | Value |
|---|---|
| Issuer | `https://auth.tmb.cat/auth/realms/tmb` (Keycloak) |
| Grant types | `authorization_code`, `refresh_token`, `client_credentials`, `password`, `implicit`, device code (`urn:ietf:params:oauth:grant-type:device_code`), CIBA |
| PKCE | `S256` and `plain` |
| Other endpoints | Pushed authorization requests (PAR); device authorization |
| Scopes | `openid`, `profile`, `email`, `phone`, `address`, `offline_access`, `roles`, `api_scopes`, `api_audience`, `service_account`, `microprofile-jwt`, and a few more |
| Claims | `sub`, `name`, `given_name`, `family_name`, `preferred_username`, `email`, `acr`. Identity only |
| `registration_endpoint` | `…/clients-registrations/openid-connect` |

Other public facts:

- `developer.tmb.cat` signs in through this realm, as client `developer-portal-next`, with the authorization code flow and S256 PKCE. So the realm is customer-facing, not only internal.
- TMB's help pages say the TMB account (JoTMBé) is the sign-in for all TMB digital channels, with email and password or Facebook, Google, Apple or AMB social login. T-mobilitat in TMB App works through a "link" between the TMB account and the T-mobilitat account.
- Social sign-in is consistent with Keycloak identity brokering. That TMB App's own sign-in uses this same realm is likely, but not confirmed by any public document.

### Third parties registering a client: NOT AVAILABLE TO VIALO (status not tested)

- Keycloak publishes a registration endpoint in every realm by default. Whether it accepts a request is decided by the realm's client-registration policies: anonymous registration, trusted hosts, or initial access tokens. Nothing public says this realm allows outside registrations, and nothing invites them.
- We did not send a registration request. Creating a client in TMB's system without being invited would be using an access control in a way its owner never offered.
- No developer programme for account access exists. The developer portal's API key covers transport data only, and its terms are a licence for TMB's transport data.

### A T-mobilitat scope: NOT FOUND

- No advertised scope names T-mobilitat, titles, supports or history; the claims are identity only.
- `api_scopes` and `api_audience` suggest TMB's own APIs use this server. None is documented for third parties.
- Even a Vialo client at `auth.tmb.cat` would get the user's TMB identity, not their passes, unless TMB also exposed a T-mobilitat read API for that scope.

### T-mobilitat (ATM) side: no OAuth found

- `t-mobilitat.cat/.well-known/openid-configuration` and `/.well-known/oauth-authorization-server` answer 404.
- The account sign-in documented in the T-mobilitat conditions of use (DOGC 9069) is username and password.
- The site's app-link files name only ATM's own apps:
  - Android `cat.atm.tmobilitat`, handling all links;
  - iOS `cat.atm.tmobilitat`, plus `.dev` and `.test` builds, for one path `/*/web/t-mobilitat/link-mobil-preview`, labelled "Account validation path".
- That is no redirect for third parties.

### The "June 2022 OAuth 2.0 / OpenID Connect specification": NOT FOUND

No June 2022 TMB document describing OAuth 2.0 or OpenID Connect for customers was found. The nearest is TMB's **July 2022 tender for a new employee intranet** (contractaciopublica.cat, document 108370637). It says TMB's internal SAP Launcher and tools "are secured with Keycloak (OpenID Connect protocol)", with a browser token valid 30 days that is invalidated after 72 hours unused. That describes workforce single sign-on, not access for riders or third parties. It does show Keycloak OIDC has been TMB's standard since at least 2022, and it matches the customer realm found above.

## Official mobile apps and NFC

| Item | Finding | Status |
|---|---|---|
| TMB App (iOS id387847254) and T-mobilitat app (`cat.atm.tmobilitat`, iOS id1586790838) | Public store metadata only. No public SDK, deep-link scheme for third parties, or "connect another app" feature | NOT FOUND |
| Reading a card in TMB App | Android 7+ with NFC, iPhone with iOS 17.4+ (TMB help pages). The app works with TMB's and ATM's servers | PRIVATE |
| NFC raw access | CIPURSE / DESFire, with keys in SAM / HSM on the server side. The card keeps little; history is central. Reading the titles needs keys that only authorised systems hold | RESTRICTED |
| NFC SDK for third parties | None published | NOT FOUND |

App internals were not examined (no decompilation, no traffic capture), by design.

## The most promising legitimate route

Recorded for completeness; Vialo is not pursuing it, and no contact is planned.

1. **Standard OAuth at TMB's existing server.** TMB would register Vialo as a confidential client at `auth.tmb.cat` with a narrow read-only scope (for example "read my linked T-mobilitat account"), shown on a consent screen. A TMB API would then return the linked account's supports, titles and validity for that scope.
   - Everything else the flow needs is already deployed: authorization code with PKCE, PAR, refresh tokens, social sign-in and the account link.
   - Vialo would never see a password.
   - Vialo would keep only the refresh token, encrypted, and the user could revoke it.
2. **ATM's authorisation is the gate either way.** The data is ATM's (the SIC). TMB could not open it to third parties without ATM's permission. ATM's own routes for outside parties (the virtual ccTIU, the external-channel platform, the PIM; see the deep investigation) are built for operators and contracted channels, not consumer consent.

Until then, the only legitimate source of a user's pass dates is the user. That is what Vialo's reminders use, labelled as `user-provided` (see [Abonos reminders](../abonos/reminders.md)).

## The precise technical blocker

1. **No token for account data.** No authorization server issues Vialo a token with a scope over T-mobilitat account data:
   - TMB's OIDC server registers only the clients TMB chooses and publishes identity claims only;
   - T-mobilitat's own sign-in has no OAuth endpoint at all.
2. **No API for the data.** The data sits in ATM's central system behind an API "restricted to the operators' specific applications". No public or partner API returns a rider's supports, titles, validity, balance or history.
3. **No way around it:**
   - the card cannot be read without operator keys held on the server side;
   - the terms forbid acting with the user's password and systematic extraction.

## Sources

- TMB OIDC discovery: `https://auth.tmb.cat/auth/realms/tmb/.well-known/openid-configuration`; realm info at `https://auth.tmb.cat/auth/realms/tmb` (read 16 Dec 2026).
- developer.tmb.cat sign-in redirect to the `tmb` realm, client `developer-portal-next` (observed 16 Dec 2026); [TMB developer terms](https://developer.tmb.cat/docs/terms-conditions).
- [TMB account terms and conditions](https://www.tmb.cat/es/terminos-y-condiciones-cuenta-tmb); [TMB App FAQ](https://www.tmb.cat/ca/barcelona/tmb-app-t-mobilitat/centre-ajuda-tmb-app/faq) (TMB account, social sign-in, the T-mobilitat link, invoices and post-sale, NFC requirements).
- `https://www.t-mobilitat.cat/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association` (read 16 Dec 2026); OIDC and OAuth discovery paths answer 404.
- TMB "Nova intranet" tender, July 2022, contractaciopublica.cat document 108370637 (Keycloak OpenID Connect for internal systems).
- ATM tender C-18/2023 (operator-restricted SIC API; virtual ccTIU) and the other procurement documents cited in [the deep investigation](t-mobilitat-integration-deep.md).
- [TMB App on the App Store](https://apps.apple.com/app/tmb-app/id387847254); [T-mobilitat on the App Store](https://apps.apple.com/us/app/t-mobilitat/id1586790838).
