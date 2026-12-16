# Vialo as a T-mobilitat account and transaction agent: what is actually possible

Research only, 2026-12-16. Nothing was implemented, no account was used, nobody was contacted.

**Evidence labels**
- **VERIFIED**: official documentation, or a public file or page fetched on 2026-12-16 (sources in section 13).
- **UNOFFICIAL**: community research or reverse engineering.
- **INFERRED**: technically plausible, not demonstrated.
- **UNKNOWN**: only T-mobilitat/ATM, or an inspection of a real account, can settle it.

---

## 1. Executive summary

**Vialo can't run T-mobilitat transactions today, and it can't read a user's account through any supported interface.** It can still remove most of the user's work. It can find the right operation, check it against the published rules, do the calculations and prepare the exact steps. It can then send the user to the official channel at the right screen, keep the pending operation in the conversation, and help confirm the result afterwards. "Confirm" is the weak link: without account access, Vialo can only record what the user reports or shows. It can't verify the result on its own.

The facts that decide this:

1. **No third-party API.**
   - No public or partner API for T-mobilitat accounts, purchases or recharges is documented anywhere official. VERIFIED: none on t-mobilitat.cat; TMB's developer portal offers only transport information APIs.
   - ATM's own tender documents describe an API "restringida a las aplicaciones específicas de operador": restricted to the operators' own apps. VERIFIED, ATM exp. C-18/2023.
2. **A future official route exists on paper.** ATM's planned Mobility-as-a-Service platform (PIM) specifies an API for "operadores y proveedores de servicios de movilidad (PSM)". It recommends open standards (TOMP-API, REST/JSON) and a per-transaction commission model. VERIFIED, exp. C-9/2023. Its current status and any admission criteria for third parties are UNKNOWN. This is the only realistic path to automated transactions.
3. **The official app links don't help.** The T-mobilitat iOS app claims a single universal-link path, `/*/web/t-mobilitat/link-mobil-preview`, labelled "Account validation path". VERIFIED (apple-app-site-association file). No documented deep link opens a purchase, recharge or title change. No callback, webhook or OAuth flow is documented.
4. **"Annual to monthly" is not an operation in this tariff system.**
   - The ATM integrated range has no annual title. The monthly pass is the T-usual (30 days); the T-jove lasts 90 days. VERIFIED (t-mobilitat.cat fares page).
   - TMB App's "Cambiar título" only works once the previous title is exhausted. VERIFIED.
   - A refund is possible only within 24 h of purchase and before the first validation. VERIFIED.
   - So the request must be reinterpreted. Section 6 shows how.
5. **A physical card needs a tap.** Loading a title onto a physical card needs an NFC tap: the phone app or a metro machine. VERIFIED. A title bought for the phone wallet is loaded immediately. VERIFIED. Payment always happens in the official app or website (card, Apple Pay, Google Pay, Bizum). VERIFIED.
6. **NFC is not an alternative route.**
   - Useful card data is protected by operator keys held on the server. UNOFFICIAL (luu176 project, unchanged since 2026-02-25).
   - ATM itself writes that in 2024 its app showed "sólo el último viaje, que es el que está almacenado en su tarjeta". For physical cards, movement history can only come from the central systems. VERIFIED, exp. C-18/2023.

**Realistic product:** a personal *transport account copilot*. It advises on titles with Vialo's existing fare engine, prepares each operation exactly, makes a contextual handoff to the official channel and tracks the operation. It confirms the result from evidence the user provides, and later by reading the user's own account in their own browser. Automated execution only comes with an ATM partnership.

---

## 2. Capability matrix

Three columns, because "possible" depends on the route:
- **Today (official):** what Vialo can do now with no account access.
- **User-session read:** Vialo reads the user's own logged-in web session in the user's own browser, on request. This is technically plausible but not officially supported.
- **With ATM partnership:** through the PIM/PSM route.

| Operation | Today (official) | User-session read (unsupported) | With ATM partnership | Key facts |
|---|---|---|---|---|
| Read current title | MANUAL USER ACTION (the user reads it in the app or the personal area) | INFERRED possible; screen structure UNKNOWN | UNKNOWN (likely) | Title status is shown in the T-mobilitat personal area and app, and on TMB and FGC web. VERIFIED (T-mobilitat FAQ) |
| Read expiry / validity | MANUAL USER ACTION | INFERRED possible | UNKNOWN (likely) | Same as above. VERIFIED |
| Read card/support info | MANUAL USER ACTION | INFERRED possible | UNKNOWN | "Gestionar tarjetas": card info, linked bonus profiles, blocking. VERIFIED |
| Read balance (trips left) | MANUAL USER ACTION | INFERRED possible | UNKNOWN | "consulta su información y los saldos". VERIFIED |
| Read purchase history | MANUAL USER ACTION | INFERRED possible | UNKNOWN | TMB account: purchase history; T-mobilitat: "Facturas", "Trámites efectuados". VERIFIED |
| Read validation history | MANUAL USER ACTION; content UNKNOWN | UNKNOWN (what is shown) | UNKNOWN | Personal area promises "viajes realizados". VERIFIED wording. Physical-card history comes only from the central systems. VERIFIED (C-18/2023) |
| Recharge an existing title | PREPARABLE WITH OFFICIAL HANDOFF | Same: the user pays in the official channel | AUTOMATABLE WITH USER CONFIRMATION, if PIM opens sales to PSMs (UNKNOWN) | Card: NFC tap needed. Phone wallet: immediate. Payment and strong authentication in the official channel. VERIFIED |
| Purchase a new title | PREPARABLE WITH OFFICIAL HANDOFF | Same | As above | Anonymous card bought online = voucher code, collected at a metro machine. VERIFIED (TMB purchase conditions) |
| "Change annual to monthly" | NOT A SUPPORTED OPERATION as stated; PREPARABLE as advice + handoff | Same | Same rules apply | No annual title exists; change only after the title is exhausted; 24 h refund window. VERIFIED. See section 6 |
| Change title on a support | PREPARABLE WITH OFFICIAL HANDOFF | Same | UNKNOWN | TMB App "Cambiar título" needs the previous title exhausted. Removing a wrongly loaded, unvalidated title: Punt TMB with appointment. VERIFIED |
| Add/change a bonus or dependant profile | PREPARABLE WITH OFFICIAL HANDOFF (documents, eligibility checklist) | Same | UNKNOWN | FM/FN, Jove (automatic under 30), Ocupació, T-16, T-metropolitana; documents online or in person. VERIFIED |
| Manage payment methods | MANUAL USER ACTION | Must never be automated | NOT CURRENTLY POSSIBLE (and should stay so) | Card saved in the TMB account; payment by card, Apple Pay, Google Pay, Bizum. VERIFIED |
| Request a refund | PREPARABLE WITH OFFICIAL HANDOFF | Same | UNKNOWN | Within 24 h, never validated, through the channel where it was bought (TMB: "Historial de compra" → return); refund to the card within 30 working days. Card (€4.50) and wallet (€1) are never refunded. VERIFIED |
| Verify completed operations | MANUAL USER ACTION (user-reported, or user-shown evidence) | INFERRED: re-read title and purchase history | INFERRED: transaction status from the API | No callback, webhook or status API documented. VERIFIED (absence on official sites) |

Nothing is FULLY AUTOMATABLE today, and nothing involving payment should ever be.

---

## 3. Integration methods, most to least reliable

1. **Public data + official handoff (available now).**
   - Vialo already has the fare data and rules (`fare_quote`, `recommend_fare_title`).
   - It adds operation planning, published-rule checks and a contextual link.
   - Reliability: high. Risk: none. Weakness: verification depends on the user. VERIFIED feasible.
2. **ATM partnership through the PIM/PSM platform.**
   - The only route to supported reads and transactions.
   - The tender describes PSM APIs, open standards and commissions (VERIFIED). Launch status, eligibility of an open-source project, contract terms and liability are UNKNOWN.
   - It needs a legal entity, a contract and probably a payment provider (PSP) role.
3. **Operator SDK / restricted API.** It exists, "for operators who wish to integrate it into their apps" (VERIFIED). It isn't open to third parties. Reachable only if Vialo became part of an operator's product.
4. **Read-only user-session assistance, run in the user's own browser.**
   - The agent reads the screens of the user's own logged-in T-mobilitat or TMB session, on request, in a browser the user controls (for example Claude in Chrome or a local MCP).
   - Technically plausible: INFERRED. Officially unsupported.
   - The ATM legal notice prohibits "la extracción o la reutilización repetida o sistemática" of database contents (VERIFIED). One user reading their own data on demand is far from that, but it's a grey zone, not a permission.
   - Fragile: portal markup changes; a "Portlet no está disponible temporalmente" error was observed today on the personal area.
5. **Server-side automation with stored user credentials. Not recommended.** Vialo's server would hold passwords or sessions for every user. It would run into the CAS login, bot protection and terms, and would make Vialo a high-value target and a personal-data controller for account data.
6. **Private mobile/backend endpoints (reverse-engineered app APIs, the gRPC "Motor-Cloud" relay). Not acceptable.** The open-source relay works by presenting itself as an official device (UNOFFICIAL). That is impersonation and unauthorised access, whatever its technical success.
7. **Direct NFC card reading.** No useful data without operator keys (section 5).

A legitimate but slow extra: the user can exercise their GDPR access right (Art. 15) or portability right (Art. 20) with ATM to obtain their own account and movement data. That is useful for occasional analysis, not for real-time operations. INFERRED (a legal right; the format ATM would provide is UNKNOWN).

---

## 4. Findings by channel

### 4.1 Official APIs and partner integrations
- **No public account or ticketing API.** TMB's developer portal offers transport information: iTransit, i-Metro, alerts and planner. The repository's `docs/tmb-credentials.md` already documents these. No account, ticket or T-mobilitat API is documented. VERIFIED.
- **Central systems.**
  - "SIC" means *Sistemas Informáticos Centrales* (ATM's central IT systems).
  - User sign-up data is stored there; web accounts live in "el servidor de autenticación del sistema T-mobilitat, el CAS", used by "los internos … como a los públicos".
  - Apps "ejecutar los WebServices correspondientes del SIC".
  - All VERIFIED, exp. C-18/2023 (May 2024). The CAS is also visible as `/cas-gesti/` in t-mobilitat.cat/robots.txt (VERIFIED).
- **SOAP.**
  - The earlier finding (SOAP operations for querying users and supports, recharging supports, creating users and adding profiles) could not be re-located this session. The 4 procurement documents read mention SIC WebServices and APIs, not SOAP. Treat the operation list as UNKNOWN until the document is found again.
  - Either way, these are internal integrations between ATM, its contractors and operators (TMB awarded "Serveis de Suport per SIC i sistemes de Ticketing de T-Mobilitat" to Indra, per a tender aggregator: UNOFFICIAL). They establish no external access.
- **Restricted operator API.** NFC SDKs for Android and iOS "para que los operadores que lo deseen puedan integrar … a través de una API restringida a las aplicaciones específicas de operador para consultar, activar, recargar". VERIFIED (C-18/2023).
- **The PIM / MaaS platform** (exp. C-9/2023, October 2023): VERIFIED as a plan.
  - It is a public platform for "información y planificación de viajes, reserva, ticketing y pago".
  - It has an "API de cliente (Apps) y la API de los operadores y proveedores de servicios de movilidad (PSM)" with open standards "como TOMP-API … REST/JSON, GraphQL, MQTT".
  - It plans "una comisión … por cada transacción ejecutada con un PSM integrado".
  - It cites a draft MaaS regulation (PNRMaaS) covering "integración y cesión de datos".
  - A Generalitat note says PIM "es fusiona amb la T-mobilitat" (UNOFFICIAL via search excerpt). The support contract's term was extended on 2026-01-08 (tender aggregator, UNOFFICIAL).
  - Public availability, and whether it includes T-mobilitat title sales to third parties, is UNKNOWN.

### 4.2 Official websites and authenticated workflows
- **T-mobilitat personal area** (t-mobilitat.cat, ATM). VERIFIED menu:
  - Mis datos / Datos personales / Modificar contraseña
  - Mis bonificaciones
  - Gestionar tarjetas
  - Personas a cargo / Personas que gestiono / Titulares de mi cuenta
  - Trámites efectuados / Facturas

  Promised functions: "Compra la tarjeta personalizada en línea", "Gestiona tu tarjeta, consulta su información y los saldos y bloquéala", "Configura perfiles bonificados", "Da de alta a tu hijo/a", "Consulta trámites, facturas y viajes realizados". Title purchases are not listed among the web personal area's functions: they happen in the apps, machines and operator channels.
- **TMB account (TMB Tickets web + TMB App).** VERIFIED:
  - Purchase history, balance and expiry, saved bank details.
  - Recharges for your own supports "como en soportes de terceros".
  - Simplified invoice by email; full invoice only in person at a Punt TMB.
  - Returns from "Histórico de compras" within 24 h.
  - Blocking a support from TMB Tickets.
  - TMB accounts can sign in with Facebook, Google, Apple or AMB. That is social login, not delegated access for third parties.
- **Login and session.**
  - Interactive login with email and password through ATM's CAS or TMB's account system. VERIFIED (robots.txt paths, FAQ).
  - No OAuth for third parties, no API tokens, no "connected apps" settings. VERIFIED absence on official pages.
- **Payments.** The official channels handle card, Apple Pay, Google Pay and Bizum. Strong customer authentication happens there. VERIFIED (payment methods); SCA behaviour INFERRED.
- **Terms.**
  - The ATM legal notice forbids reproduction and "extracción … repetida o sistemática" of database contents. VERIFIED.
  - Purchase conditions: digital-channel refunds when "no se haya consumido". VERIFIED.
  - No clause explicitly addresses agents acting for the user. UNKNOWN how ATM would treat it.
- **robots.txt** disallows login, `/cas-gesti/`, `/tpw-web/`, `/c/` and `/o/` paths on t-mobilitat.cat, and login/profile paths on tmb.cat. VERIFIED. That is not a legal bar for a user's own session, but it signals the expected boundary.

### 4.3 Official mobile apps
- **The apps:** T-mobilitat (ATM, `cat.atm.tmobilitat`), TMB App, FGC T-mobilitat, plus "Cartera T-mobilitat" (the iPhone wallet, iOS 17.4+, EU-region accounts). VERIFIED.
- **TMB App can** (VERIFIED):
  - load and recharge titles on a card (NFC read → pay → tap again) or on the phone wallet;
  - "Cambiar título" when the previous one is exhausted;
  - return purchases from purchase history;
  - request a personalised card, activate a mailed card (PIN), migrate the wallet between phones.

  It cannot issue invoices: "la facturación vía TMB App aún no está disponible".
- **Deep links.**
  - The iOS T-mobilitat app handles only `/*/web/t-mobilitat/link-mobil-preview` ("Account validation path"). VERIFIED.
  - Android `assetlinks.json` verifies package `cat.atm.tmobilitat` for the domain; the paths it actually handles live in the app manifest, which wasn't inspected. UNKNOWN.
  - TMB's association files returned 403 to a plain request. UNKNOWN.
  - No documented scheme opens the app at a given operation, carries a pre-filled cart, or returns to a caller. VERIFIED absence in public docs.
- **Return to Vialo.** Neither app documents a callback URL or a "return to calling app" parameter. The user returns by switching apps. INFERRED from that absence.

### 4.4 Account data and transaction verification
Four different events must be kept apart:

| Event | Where it becomes visible | Can Vialo see it today? |
|---|---|---|
| 1. Operation requested / prepared | Vialo itself | Yes (Vialo created it) |
| 2. Payment authorised | Official channel's payment step; bank app | No; the user can report it |
| 3. Transaction completed | Purchase history; simplified-invoice email; "Trámites efectuados" | Only from what the user shows; with a user-session read: INFERRED yes |
| 4. Title available on the support | Phone wallet: immediately; card: only after the confirming NFC tap; anonymous voucher: only after collection at a metro machine | Only from what the user reports, or a later title read |

Events 3 and 4 can differ. A card recharge that is paid but not completed by the second tap, or an uncollected voucher, is a completed purchase with no title on the card. VERIFIED (load flows and voucher rules).

---

## 5. NFC: the exact limitations

- **Chips.** Most T-mobilitat cards are Infineon CIPURSE; cards with the T-jove title are DESFire (EV2). UNOFFICIAL (luu176/T-Mobilitat; last commit 2026-02-25, "Unified reader", "DESFire check").
- **Keys.**
  - Reading titles, trips left, expiry or history requires authentication with operator-controlled keys.
  - The open-source reader gets the keys from the operator's backend by posing as an official device. UNOFFICIAL. That route is off-limits.
  - Without keys you get the card's ID, application selection and maybe the file list. UNOFFICIAL, consistent with the official app authenticating before every read.
  - The T-jove DESFire file settings are still untested on a real card. UNKNOWN.
- **The card itself holds very little history.** ATM (2024): the app showed only "el último viaje, que es el que está almacenado en su tarjeta". For physical cards the only full source is "obtener el listado de movimientos del SIC". VERIFIED. Even a keyed card read would not give a full validation history.
- **iPhone.**
  - Core NFC can send ISO 7816 commands only to application IDs declared in advance, and only while the app is in the foreground. It can't read MIFARE Classic.
  - Card emulation (HCE) on iPhone is limited to the EEA and needs an Apple entitlement. That is how the official Cartera T-mobilitat works.
  - Source: Apple developer documentation and the earlier research, not re-checked this session.
  - A third party can't emulate or load a T-mobilitat support.
- **Android / USB readers** can send any command, but the keys, not the platform, are the barrier.
- **Writes (recharges) to a card** happen only through the official apps and machines, which hold the key session. Not possible for Vialo.

**Conclusion.** Keep NFC as an optional "identify this card" helper: card type and ID, so the user can say which of their cards they mean. Don't build any account feature on it.

---

## 6. The annual-to-monthly request, worked through

**User:** "I want to change my current annual pass to a monthly pass."

**Step 1. Clarify what "annual" means.** The ATM integrated range sold on T-mobilitat has no annual title (VERIFIED). The fares page lists T-usual (30 days), T-familiar, T-dia, T-casual, T-grup, T-jove (90 days), the FM/FN versions, T-70/90, T-16, the airport-staff T-casual, the unemployed T-usual and T-verda (3 years, free). Likely meanings:
- (a) **T-jove (90 days)** seen as "long", wanted as the monthly T-usual;
- (b) **T-verda** (3-year free title after scrapping a car);
- (c) a pass outside T-mobilitat (employer scheme, a Renfe or other operator product);
- (d) "I keep renewing a long title; I want something monthly / cheaper".

Vialo asks one short question: "Which title is on your card now? The T-mobilitat app shows its name and expiry date." With a user-session read, Vialo would read it instead (INFERRED).

**Step 2. Apply the published rules** (VERIFIED):
- A title can be changed only once the current one is exhausted (TMB App "Cambiar título").
- An unvalidated title can be returned within 24 h of purchase, through the purchase channel; the refund reaches the payment card within 30 working days.
- A plastic card holds up to 2 titles and the phone up to 5. Loading a different title mid-journey loses the transfer right from the last validation.
- Bonus titles (T-jove) need the matching profile; T-usual has none.

**Step 3. Explain the consequences, with Vialo's own fare engine** (dates below are illustrative; prices are the 2026 ones from the fares page):
- "Your T-jove runs until 14 March. You can't swap it for a T-usual before then, and it's past the 24 h return window, so there's no refund."
- "From 15 March, a T-usual for 1 zone costs €22.80/30 days (2026 price, 50% discount kept). That's €68.40 per 90 days against €45.50 for the T-jove. If you're under 30, the T-jove stays cheaper, unless you travel less than [N] trips a month, in which case a T-casual wins." Use `recommend_fare_title` for the actual comparison.
- "If you want a monthly title on the phone while keeping the card for now: the phone is a separate support with its own titles (€1 one-off wallet fee)."

**Step 4. Prepare.** Vialo writes the exact operation: support (card or phone), title name and zones, earliest date allowed, expected price, payment happening in the official app. It also creates a pending operation (section 7) with status `prepared`.

**Step 5. Hand off.** "When your T-jove has run out (or now, if you're buying for the phone): open TMB App → T-mobilitat → Tarjetas → Iniciar la lectura → tap your card → Cambiar título → T-usual 1 zona → pay → tap the card again to write it. I'll keep this request open."

**Step 6. Return and verify.** The user comes back ("done"). Vialo recovers the pending operation and asks for the minimum evidence: the purchase confirmation's title, date and amount, or "what does the app show for this card now?". It then sets the status: `user_reported_completed`, `title_on_support_confirmed` (after the user confirms the second tap or the title shows in the app), `failed` or `pending`. It never says "done" on the strength of the user returning alone.

---

## 7. Personalised handoff and return

**What the link can and can't be**
- There is no official deep link to a purchase or title-change screen (VERIFIED). So the "personalised link" is:
  1. the official destination: a store link for the right app, or an official web page such as the personal area's card list or invoices page (the URLs exist; login required); plus
  2. a Vialo checklist that carries all the context: support, title, zones, date, price, the exact taps.
- Nothing personal goes into the official URL, because nothing is documented to read it.
- The link always points at an official domain and is labelled as such ("Official T-mobilitat page"). Vialo never wraps it, shortens it or styles it as an official page.

**Keeping context without new infrastructure**
- Vialo's production server is stateless (Vercel functions, no database).
- The smallest design keeps the pending operation **in the conversation**. A tool returns an *operation token*: a short, signed blob holding the operation type, the target title, the earliest date, the creation time and an expiry.
  - No personal data, no card number, no account id.
  - An HMAC key on the server signs it; it expires in days.
  - The client's conversation carries it. When the user returns ("I did it", "check my pass change"), the client passes the token back to `check_operation`.
- **Why signed:** the token can't be forged or edited to claim a different operation. It authorises nothing, because no action depends on it, only a display of status.
- **Replay** is harmless for the same reason. Each check returns a new token with the updated status.
- If MCP clients later offer durable per-user memory, the same token can live there. A database is unnecessary until there is an account integration to reconcile against.

**Return mechanisms, compared**

| Mechanism | Available with T-mobilitat? | Use |
|---|---|---|
| Official deep link to operation | No (only the account-validation universal link) | — |
| OAuth callback | No delegated authorisation exists | — |
| Universal / app links back to Vialo | Vialo has no app; the official apps take no return parameter | — |
| Browser return URL | No documented parameter on official checkout pages | — |
| Webhook from ATM/TMB | Not offered | — |
| Status/verification endpoint | Not offered | — |
| User returns to the chat, Vialo recovers the token | **Yes** | **Primary** |
| User-session re-read after return | Technically plausible, unsupported (INFERRED) | Optional, later |
| Partnership API status | Only via PIM (UNKNOWN) | Future |

---

## 8. Verifying success or failure

**Status model:** `prepared` → `awaiting_user` → one of:
- `user_reported_completed`
- `verified_completed`: only with an account read, or user-shown proof matching the expected title, amount and date
- `failed`
- `rejected`: the official channel refused, e.g. the profile is missing or the title isn't exhausted
- `pending`: e.g. paid, card not yet tapped; or voucher not collected
- `expired`: token older than its window
- `unknown`

**Rules**
- Returning to the chat sets nothing beyond `awaiting_user`.
- "Completed" requires the purchase record or confirmation (event 3).
- "Ready to travel" requires event 4: the title shows on that support (phone wallet: immediately; card: after the second tap; voucher: after collection).
- Today, verification evidence comes from the user. Phrase results honestly: "You've told me the payment went through; the app should now show T-usual on your card. If it doesn't, the second tap didn't complete."
- With a user-session read (future), Vialo re-reads the title list and purchase history and compares them with the expected operation. It still separates a purchase found from a title on the support.

---

## 9. Risks

| Area | Risk | Mitigation |
|---|---|---|
| Legal / terms | ATM legal notice bars systematic database extraction; no clause authorises third-party agents | Official handoff only in the MVP; any account read only on the user's request, in the user's browser, read-only |
| Personal data (GDPR) | Reading account data makes Vialo a controller or processor of travel history and identity data | Don't send account data to Vialo's server; process it in the client; store nothing; a privacy notice before any account feature |
| Credentials | Storing passwords or sessions server-side creates a breach target | Never handle credentials; the model never sees them; the user logs in to the official site themselves |
| Payments | Any automation touching payment, cards or SCA | Out of scope permanently without a partnership; never store payment data |
| Impersonation | Reverse-engineered app APIs or device spoofing (the Motor-Cloud relay) | Excluded |
| Misleading users | Saying "done" when the title isn't on the card | The four-event model; honest status wording |
| Fragility | Portal changes; the personal-area portlet was "temporalmente no disponible" during this research | No dependency in the MVP; reads are optional and labelled |
| Brand | A link or page looking official | Always state "official T-mobilitat page" vs "Vialo"; no lookalike UI |
| Tariff changes | Rules and prices change on 1 January and by government decision (e.g. 50% discount kept for 2026) | Rules from Vialo's dated fare data; show "as of" dates |

---

## 10. Recommended MVP

1. **Operation planner (in Vialo's MCP server; no account access).**
   - A new tool, e.g. `plan_title_operation(goal, current_title?, support?, under_30?, trips_per_month?, zones?)`. It returns:
     - whether the operation exists;
     - the published constraints (exhausted-first, 24 h return, titles per support, profile needed);
     - cost comparisons through the existing fare engine;
     - the earliest possible date;
     - the exact official steps per channel;
     - the official link.
   - Uses existing data and code paths; no new external dependency.
2. **Pending-operation token.**
   - `start_operation` returns the signed token with status `awaiting_user`.
   - `check_operation(token, evidence?)` returns the updated status, with honest wording for each.
   - Stateless; one HMAC secret in the server environment, added when the user approves.
3. **Instructions update:** never claim completion on return; always separate paid from loaded; never ask for passwords, card numbers or payment data.
4. **Spike, separately and locally:** the earlier session's outstanding account inspection.
   - The user, in their own browser, notes only the *structure* (no values) of the personal area and TMB account: is there a validation list? Trips left? JSON responses or rendered HTML?
   - That decides whether a read-only, in-browser "read my pass" helper is worth building later.

Not in the MVP: any automated login, purchase, refund or profile change; any server-side account access; NFC.

---

## 11. What needs an official partnership or credentials

- Any automated read of titles, balance, history or invoices that is officially supported.
- Any purchase, recharge, title change or refund executed by Vialo.
- Transaction status callbacks or webhooks.
- Deep links that open an official app at a specific operation with context, or return to Vialo.
- Access to the operator SDK (operators only) or to PIM's PSM API (eligibility UNKNOWN).

The questions to put to ATM, if the user decides to:
1. Is PIM live, and can a non-operator open-source assistant join as an integrator or PSM?
2. Does PIM expose title sales and account reads (with user consent), or only third-party mobility services?
3. Is there a sanctioned user-consent mechanism (OAuth-like) for reading one's own T-mobilitat data?
4. Are app deep links to purchase or recharge screens planned?

---

## 12. Not possible, or not worth pursuing now

- Executing payments, saving payment methods, or completing SCA on the user's behalf. Never.
- Loading titles onto a physical card without the official app or machine tap.
- Reading title data from cards by NFC without operator keys, or via the official backend by impersonation.
- Using reverse-engineered mobile or backend endpoints.
- Server-side browser automation with stored credentials.
- Waiting for webhooks or callbacks that the platforms don't offer.
- Promising an "annual → monthly" swap: the tariff system doesn't offer it.

---

## 13. Sources

Fetched 2026-12-16 unless noted.

**Official T-mobilitat / ATM**
- Personal area: https://t-mobilitat.cat/es/web/t-mobilitat/area-personal (menu and promised functions). VERIFIED
- FAQs: https://t-mobilitat.cat/es/web/t-mobilitat/atencion-y-ayuda/faqs (titles supported, titles per support, 24 h returns per channel, receipts and invoices, where to check validity and balance, phone wallet €1, card €4.50, blocking). VERIFIED
- Fares: https://t-mobilitat.cat/es/web/t-mobilitat/tarifas (title list and 2026 "desde" prices; no annual title). VERIFIED
- Purchase conditions: https://t-mobilitat.cat/es/web/t-mobilitat/terminos-de-uso (right of withdrawal). VERIFIED
- Legal notice: https://t-mobilitat.cat/es/web/t-mobilitat/aviso-legal (database extraction clause). VERIFIED
- Conditions of use (2021 PDF): https://t-mobilitat.cat/documents/54021/0/04102021_T-mobilitat-Condicions_utilitzacio%CC%81_vDEF_ES.pdf/7342740a-f42c-9cb9-2576-ccd0d612b786 (sign-up channels, returns by channel). VERIFIED
- iOS app association: https://t-mobilitat.cat/.well-known/apple-app-site-association (only `link-mobil-preview`). VERIFIED
- Android association: https://t-mobilitat.cat/.well-known/assetlinks.json (package `cat.atm.tmobilitat`). VERIFIED
- robots.txt: https://t-mobilitat.cat/robots.txt (`/cas-gesti/`, `/tpw-web/`, login paths). VERIFIED

**Official TMB**
- TMB App FAQ: https://www.tmb.cat/es/barcelona/tmb-app-t-mobilitat/centro-ayuda-tmb-app/faq (account linking, third-party recharges, Cambiar título needs an exhausted title, payment methods, no invoices in app, returns from purchase history, wallet migration). VERIFIED
- Buy and load: https://www.tmb.cat/es/tarifas-metro-bus-barcelona/t-mobilitat/como-funciona/compra-y-carga-titulos-transporte (card tap twice; wallet immediate; iOS 17.4+). VERIFIED
- Purchase conditions: https://www.tmb.cat/es/condiciones-generales-compra (24 h returns, never validated, refund in 30 working days, vouchers for anonymous cards). VERIFIED
- Account benefits: https://www.tmb.cat/ca/tarifes-metro-bus-barcelona/t-mobilitat/avantatges-gestio (purchase history, balance, expiry, saved bank details, full invoices in person). VERIFIED
- Procedures: https://www.tmb.cat/ca/tarifes-metro-bus-barcelona/t-mobilitat/com-funciona/gestions (blocking, duplicates in person, profiles). VERIFIED
- Developer portal terms: https://developer.tmb.cat/docs/terms-conditions; APIs as documented in the repo's `docs/tmb-credentials.md` (transport info only). VERIFIED

**Public procurement** (Plataforma de Contractació Pública de Catalunya)
- ATM exp. C-18/2023, "Ampliación de las prestaciones del ecosistema móvil NFC de la T-mobilitat…", May 2024 (SIC WebServices, CAS, restricted operator API, history only from SIC for cards, Motor-Cloud): https://contractaciopublica.cat/portal-api/descarrega-document/300541036/485972EC7DB316B0979BA75942EF112F. VERIFIED
- ATM exp. C-9/2023, PIM support, October 2023 (PSM APIs, TOMP-API, commission model, PNRMaaS): https://contractaciopublica.cat/portal-api/descarrega-document/300289609/2BE1BA3E97ABE3BA64A40E015A539C00. VERIFIED
- ATM exp. C-43/2022, MTC services phases 2–3 (SIC-ATM and operator SICs, dynamic operations, HSM): https://contractaciopublica.cat/portal-api/descarrega-document-antic/116652758/a941489b903c8869a210fda7b7852c23. VERIFIED
- ATM exp. C-34/2022, validation and acceptance support (no SOAP mention): https://contractaciopublica.cat/portal-api/descarrega-document-antic/110774345/a0015d1dc0524fa3fe3768d8ab429ae6. VERIFIED
- TMB "Serveis de Suport per SIC i sistemes de Ticketing de T-Mobilitat", awarded to Indra (aggregator listing): https://www.infoconcurso.com/2025/barcelona/2145184-serveis-de-suport-per-sic-i-sistemes-de-ticketing-de-t-mobilitat. UNOFFICIAL
- PIM support contract term extension 2026-01-08 (aggregator): https://cido.diba.cat/contractacio/16912847/. UNOFFICIAL

**Community and press**
- luu176/T-Mobilitat (MIT; pushed 2026-02-25): https://github.com/luu176/T-Mobilitat. UNOFFICIAL
- iPhone wallet launch and requirements: https://t-mobilitat.atm.cat/en/web/t-mobilitat/iphone; https://www.catalannews.com/society-science/item/t-mobilitat-contactless-ticket-validation-now-available-to-all-iphone-users (from search results, not fetched). UNOFFICIAL / VERIFIED by the TMB FAQ's iOS 17.4 requirement
- 2026 prices and discount: https://en.ara.cat/society/public-transport-prices-rise-from-tomorrow_25_5617570.html (from search results); the t-mobilitat.cat fares page "desde 22,80 €" is the VERIFIED figure.

**Not re-verified this session:** the earlier SOAP operation list (UNKNOWN), Apple Core NFC / HCE constraints (from earlier research), and the TMB app-association files (403).
