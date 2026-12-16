# Vialo Abonos: MVP roadmap

Status: 16 Dec 2026. Every MVP after MVP 1 depends on ATM decisions with no known timeline. Dates are deliberately absent: they would be invented.

## The sequence

```
MVP 0  Prepare and hand off   (no ATM access needed; optional)
MVP 1  Official access        (on hold: only if ATM or TMB publish a third-party access path)
MVP 2  Read-only account      ┐  order depends on what ATM exposes:
MVP 3  Purchases, recharges   ┘  channel-first platforms may give MVP 3 before MVP 2
MVP 4  Full management        (title changes, supports, refunds, dependants)
```

## MVP 0: prepare and hand off (optional, can start now)

**Why add it:** it is genuinely useful today. It needs no access and breaks no rule.

- **Scope:**
  - `abonos_status`;
  - `abonos_prepare`: intent → validated plan, using the existing fare engine and the published rules → handoff checklist with the official link;
  - a signed, stateless operation token so the rider can come back later;
  - the state machine with the `handoff` provider only.
- **Not in scope:** linking, reads, payments.
- **Deploy:** separate from the transport server, or behind a flag. Decide before building.
- **Done when:**
  - the ten most common intents (renew T-usual, T-jove to T-usual, which title for a new commute, refund window, bonus eligibility…) produce correct plans in es, ca and en;
  - no plan shows a state beyond `awaiting_official_handoff`.
- **Decision needed from you:** build MVP 0, or wait for ATM. Building it is new code; not authorised by this preparation.

## MVP 1: official integration access

**On hold. Vialo does not request this access and contacts no one** (decision of 16 Dec 2026). MVP 1 can start only if ATM or TMB publish a path that any third party can use: a developer programme, documentation and a rider-consent mechanism for account data.

What such a path would have to provide before any later MVP:

| Need | From | Output |
|---|---|---|
| Eligibility, and a legal entity on Vialo's side | ATM or TMB (eligibility); Vialo (entity) | Yes or no; a counterparty that can sign |
| Documentation and SDKs | ATM or TMB | API specifications (ccTIU, C-41, the PIM, or TMB's account API) |
| Sandbox | ATM or TMB | Test credentials, test accounts and supports |
| Agreements | Published terms | Data processing, security, homologation, fees |

**Exit criteria:**

- written authorisation;
- a sandbox;
- a specification that says which operations exist, how status is reported and how payment works.

**Until then:** Abonos stays at what Vialo can build alone: advice, handoff, and reminders on dates the user gives. It is still honest, still useful. Revisit only if a published path appears.

## MVP 2: read-only account

- **Scope:**
  - link and unlink through ATM's consent flow;
  - list supports, titles, validity;
  - recent purchases and recharges if exposed.
- **Done when:**
  - all of the above is shown only from official reads, with time read and source;
  - unlinking deletes tokens at once;
  - sandbox tests pass;
  - the security checklist "before the first sandbox call" is complete ([security-compliance.md](security-compliance.md) §4).

## MVP 3: purchases and recharges

- **Scope:**
  - quote with the official price;
  - explicit confirmation bound to the operation hash;
  - submit with an idempotency key;
  - payment in ATM's flow;
  - status until `completed`, `failed`, `rejected` or `unknown`;
  - `supportLoad` for physical cards.
- **Done when:**
  - in the sandbox, every path (success, payment declined, rule rejection, timeout leading to unknown and recovery) ends in the right state with evidence;
  - no duplicate charge is possible on retry.

## MVP 4: full management

Title changes (when the current title is exhausted), refunds (24 h, never validated), support management (blocking, duplicates, if exposed), dependants (only those the account exposes and ATM allows). Each one only if ATM exposes it; none of these can be done by handoff alone with verification.

## Challenging the ordering

The requested order, read-only before purchases, is the safer one, and the preferred one: reads build trust and catch errors before money moves. But the official architecture points the other way:

- **The C-41/2022 platform and the virtual ccTIU are sales-channel infrastructure.** They exist so external channels can run Dynamic Operations (top-ups, sales, queries) on supports (C-18/2023). A sales channel may be granted the ability to sell a title to a support identifier without any right to read the account behind it.
- **Account reads involve personal data held in the central systems (SIC):** history, bonus profiles, dependants. They probably need a rider-consent mechanism (blocker B4) that does not exist today. That is a heavier legal and technical lift for ATM than enabling one more sales channel.

**So:** read-first stays the preferred order, but be ready for **MVP 1 → MVP 3 (sales and recharges to a support the rider identifies, with official status) → MVP 2 (reads, when consent exists)**. The architecture supports either order: capability flags on the provider port ([architecture.md](architecture.md) §3).

**A second challenge:** if ATM exposes no transaction status API, MVP 3 must not ship. Without it, Vialo could take a payment it can never confirm. Treat status (B6) as a hard prerequisite, not a nice-to-have.
