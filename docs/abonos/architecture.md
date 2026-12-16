# Vialo Abonos: technical architecture proposal

Status: proposal, 16 Dec 2026. No code. Nothing here may be built against undocumented or unauthorised endpoints. The upstream adapter is designed only as a port, to be filled in only if ATM or TMB ever publish specifications for third parties. Vialo does not request them.

## 1. Where Vialo is today

- **One MCP server, ten read-only tools** (all annotated `readOnlyHint: true`), over public data: GTFS, GTFS-Fares v2, GTFS-Realtime.
- **Production:** `https://mcp.vialoo.es/mcp` on Vercel since 15 Dec 2026. Stateless Streamable HTTP (`src/vercel.ts`, `config.stateless`): one server and transport per request, no sessions, **no database**, no user data. The SQLite timetable store ships inside each deployment and is refreshed daily by a deploy hook. The plan is free (Hobby), chosen deliberately for €0/month.
- **Layout:** domain modules (`src/fares`, `src/journey`, `src/stops`, `src/realtime`…) under thin MCP tools (`src/mcp/tools/*`). Region specifics are configuration (`src/regions`). External real-time sources are adapters in a registry (`src/realtime/adapters`), and an adapter that has not been checked against real responses stays disabled. This is the pattern to copy: **an upstream integration exists in code only once it is documented and verified.**

**Consequence:** the transport server must stay as it is: public, anonymous, stateless, read-only. Abonos needs identity, secrets, state and write operations. It does not belong inside that server.

## 2. Target shape

```
MCP client (Claude, …)
   │  (1) transport tools, anonymous            (2) account tools, authenticated
   ▼                                             ▼
mcp.vialoo.es/mcp  (unchanged)          abonos.vialoo.es/mcp  (new, separate deployment)
 transit tools, stateless               ├─ MCP auth: OAuth 2.1 resource server (Vialo accounts)
                                        ├─ src/accounts/        domain: supports, titles, operations
                                        │    ├─ operations/     state machine, evidence, idempotency
                                        │    ├─ providers/      AccountProvider port
                                        │    │    ├─ handoff    (no upstream: plan + official handoff)
                                        │    │    ├─ sandbox    (ATM test environment, when granted)
                                        │    │    └─ atm        (ccTIU / C-41 / PIM: only from ATM's spec)
                                        │    └─ linking/        upstream consent, token vault
                                        ├─ fare engine reused read-only from src/fares (same package)
                                        └─ storage: token vault + operation ledger + audit log
```

**Why a separate deployment:**

- The public server's guarantees (no personal data, no state, free plan) stay intact.
- The cost and risk of Abonos are isolated: pausing it never touches transport answers.
- Abonos can have its own security review, rate limits and logging policy.
- The code can still live in the same repository and reuse `src/fares` and the region configuration.

## 3. The provider ports

All account behaviour goes through interfaces. Tools never talk to an upstream directly. Reading an account and changing it are separate ports, so a read-only integration can never reach a write.

### Reading: `AccountProvider` (implemented, no real provider)

[`src/abonos/account.ts`](../../src/abonos/account.ts). One method, no writes:

```ts
interface AccountProvider {
  readonly id: string;
  readonly fixture: boolean;                       // true: fictional data, never shown as a real account
  read(accountRef: string, signal?: AbortSignal): Promise<AccountSnapshot>;
}
// AccountSnapshot: provider, fixture, accountRef, readAt, supports[], profiles[]
//   support: id, label ("card ending 0001", never a full number), kind, status, validUntil, titles[], profiles[]
//   title:   productCode, name, state, validFrom, validUntil, remainingTrips
//   profile: agencyId, code, name, validFrom, validUntil
// Every date is a SourcedDate { date: "YYYY-MM-DD" (last valid local day), field: the provider's field }.
```

- Support expiry, title expiry and profile expiry are separate fields and are never derived from one another.
- A title in state `pending-initialization` has no expiry; `validateSnapshot` rejects a snapshot that gives it one, and any snapshot whose provider, account or fixture flag does not match.
- The only implementation is the fictional `FakeAccountProvider` in the tests (`test/helpers/fake-account.ts`). Nothing in the server constructs a provider, and no environment variable configures one.
- [Reminders](reminders.md#account-linked-reminders) use it through `AccountReminderSync`: verified dates create, move and end reminders by themselves.
- A real provider needs an authorisation mechanism the account's operator offers to third parties. For TMB that is a Vialo client in realm `tmb` with a read-only scope accepted by its API, and ATM's consent ([TMB Tickets route](../research/tmb-tickets-route.md)). None exists today. Vialo will not reuse TMB's own client or keys, copy a rider's token, or call the private API.

### Changing: operations port (design only)

```ts
interface OperationsProvider {
  readonly id: "handoff" | "sandbox" | "atm";
  capabilities(): ProviderCapabilities;            // which operations, status query?, callbacks?
  history(link: LinkRef, q: HistoryQuery): Promise<HistoryItem[]>;
  quote(link: LinkRef | null, op: OperationDraft): Promise<Quote>;   // official price when available
  submit(link: LinkRef, op: ConfirmedOperation, idempotencyKey: string): Promise<SubmitResult>;
  status(link: LinkRef, ref: UpstreamRef | { idempotencyKey: string }): Promise<StatusEvidence>;
}
```

- **`handoff`** (buildable without ATM access): `capabilities()` reports no submit. `quote` uses the official fare tables, labelled "indicative official price". `submit` is not offered; the operation goes to `awaiting_official_handoff` with a checklist and an official link. `status` always returns "no official status available".
- **`sandbox` and `atm`:** written only from ATM's specification. Capability flags come from what ATM actually exposes (see [roadmap.md](roadmap.md)).
- **Tools adapt to capabilities**, exactly like the coverage labels today. Nothing of this port is built.

## 4. Account linking and authorisation

Two separate trust relationships, never mixed:

1. **Rider ↔ Vialo (MCP authorisation).**
   - The Abonos server is an OAuth 2.1 resource server, following the MCP authorisation specification: protected resource metadata, PKCE, audience-bound tokens.
   - The MCP client gets a Vialo access token for the rider. Vialo identifies riders by an internal opaque id, with an email only if the identity provider requires one.
2. **Vialo ↔ ATM (upstream delegation).**
   - Only through a consent mechanism ATM issues (blocker B4), presumably OAuth 2.0 authorisation code with PKCE on an ATM-hosted login page. The rider logs in at ATM, never at Vialo.
   - Vialo receives an upstream token scoped to what the rider approved.
   - **No token passthrough.** The MCP spec forbids forwarding the client's token upstream, and Vialo never hands the ATM token to the MCP client.
   - **If ATM offers channel-level credentials but no rider consent** (for example, a sales channel that sells to any support id), Vialo can sell and recharge but cannot read accounts. Linking then means "the rider gives a support identifier", with an ownership check only if ATM provides one.

**Never:** asking for or storing a T-mobilitat password; logging in on the rider's behalf; reading the rider's browser session.

## 5. Tokens and secrets

- **Token vault:**
  - upstream refresh and access tokens encrypted at rest with envelope encryption (a data key per record, wrapped by a managed key: KMS or HSM);
  - keyed by the opaque rider id;
  - decrypted only inside the request that uses them.
- **Rotation and revocation:**
  - refresh tokens rotate on every use when ATM supports it;
  - "unlink" deletes the record and calls ATM's revocation endpoint if one exists;
  - deleting the Vialo account cascades.
- **Secrets** (ATM client credentials, signing keys) live in the platform's secret store, never in the repository. The existing rule (`docs/tmb-credentials.md`) applies: no keys in code or committed environment files.
- **Payment data:** none, ever. Payment happens in an ATM-approved flow (hosted page or its payment provider). Vialo stores only the upstream payment status.

## 6. Operations: confirmation, idempotency and status

- **Operation id:** UUIDv7, generated at `prepared`. It doubles as the **idempotency key** sent upstream, if ATM accepts one. If not, Vialo keeps a ledger mapping its key to the upstream reference and refuses to resubmit an operation in `unknown`.
- **Versioned drafts:** each edit creates a new version. The confirmation binds to a hash of (operation id, version, support, title, zones, start, amount, currency).
- **Confirmation:**
  - The rider's explicit yes is recorded against that hash.
  - Where the client supports MCP elicitation, it is a structured confirm/decline. Otherwise the tool asks the rider to confirm in plain text, and the assistant must pass back the hash it was shown.
  - A tool argument written by the model alone never counts as consent. This is a prompt-injection defence: text inside tool outputs or web pages cannot trigger a purchase.
- **Submission** runs only from `awaiting_user_confirmation` with a matching, unexpired confirmation (15 min).
- **Status:**
  - The official status (`status()`) is the only source for `payment_pending`, `completed` and official `rejected`; each write of those states stores an evidence record (§7).
  - Callbacks or webhooks, if ATM offers them, are verified by signature, and the same evidence rule applies.
  - Without callbacks, Vialo polls with backoff while the rider is in the conversation, and on demand afterwards.
- **Timeouts after sending** set `unknown`. Recovery queries status by idempotency key or upstream reference before any retry.
- **Physical supports:** a separate `supportLoad` field (`not_applicable` | `pending_terminal` | `loaded` | `unknown`) on a completed operation, set from official data only. "Ready to travel" requires `loaded` or a virtual support.

## 7. Storage, audit and personal data

New infrastructure (the transport server has none):

| Store | Contents | Retention |
|---|---|---|
| Token vault | encrypted upstream tokens, scopes, expiry, link status | until unlink or account deletion |
| Operation ledger | operation id, rider id (opaque), type, upstream support id (opaque, as ATM gives it; never a printed card number), title code, zones, amount, state, upstream reference, versions | as long as legally required for transactions (to confirm with ATM and an adviser); minimal |
| Audit log (append-only) | timestamp, operation id, previous → new state, actor (rider, Vialo, official), evidence source and reference, request id | same as the ledger |
| Not stored | passwords, payment card data, names, ID numbers, addresses, travel history beyond what the rider asked to see in that turn, conversation text | — |

- **Logs** follow the existing remote-server policy: tool name, duration, outcome; never arguments. The rider id is hashed (HMAC) in operational logs.
- **History reads** (trips, purchases) are passed through to the rider and not cached by default.
- **Hosting:** account features need a database and a key service. Vercel Marketplace Postgres plus a managed KMS would fit the current platform. This adds cost and moves Abonos off the free plan; it is a decision for when ATM access is real, not before.

## 8. NFC and physical supports

- Vialo never reads or writes cards. Card contents are protected by keys held in ATM's security modules. Writes require a certified terminal (TIU) with a security module (SAM), or the virtual ccTIU (VERIFIED, C-43/2022 and C-18/2023).
- **Recharging a physical card** therefore means: the operation is paid and recorded centrally, then written at the next terminal contact. Vialo can only report what the official system says about the pending load.
- **Phone-wallet titles** load immediately (VERIFIED). On iPhone, card emulation was outside ATM's NFC contract scope (C-18/2023). Apple and Google Wallet have "no date" (press, Dec 2026).
- An optional "which card is this" helper (reading only the card's public identifier through the phone's NFC) is not worth building. It adds nothing an authorised support list would not give.

## 9. Tools (future)

New tools on the Abonos server only. The ten transport tools are unchanged.

| Tool | Provider capability needed | Read-only? |
|---|---|---|
| `abonos_status` | none | yes |
| `abonos_link` / `abonos_unlink` | upstream consent (B4) | no |
| `abonos_list_supports`, `abonos_list_titles`, `abonos_history` | reads | yes |
| `abonos_prepare` | none (handoff) / quote | yes (creates a draft only) |
| `abonos_confirm` | submit | no (destructive hint, needs confirmation) |
| `abonos_operation_status` | status, or none (handoff) | yes |

## 10. Testing

- The state machine and the evidence rule are unit-tested exhaustively: every illegal transition throws, and `completed` without evidence is impossible.
- Providers are tested with recorded sandbox responses once ATM provides a sandbox. No live network in the main suite, as today (`test/setup/no-network.ts`).
- An end-to-end MCP test drives the handoff flow through a real MCP client, as the existing remote tests do.

## 11. What would change with each kind of published access

Recorded for completeness; Vialo does not ask ATM for any of these.

| If ATM publishes | Architecture impact |
|---|---|
| Rider-consent OAuth exists | §4 as written; MVP 2 possible |
| Sales channel only, no account reads | No `AccountProvider` for it; linking reduced to support identifiers; MVP 3 before MVP 2 |
| PIM API (TOMP-style) rather than ccTIU | A second provider behind the same port; booking/payment semantics follow TOMP; the state machine is unchanged |
| Callbacks offered | Add a verified webhook endpoint; polling becomes the fallback |
| No status API | `completed` can never be set by Vialo; operations end at `awaiting_official_handoff` or `payment_pending`. ATM should be asked to add one |
