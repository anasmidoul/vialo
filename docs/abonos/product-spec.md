# Vialo Abonos: product specification

Status: draft, 16 Dec 2026. Nothing here is built. Every capability that touches a rider's account depends on official ATM integration access that does not exist yet ([README](README.md), blockers B1–B10).

## 1. What it is

A conversational manager for a rider's transport passes. The rider talks to their AI assistant (Claude or another MCP client); the assistant uses Vialo's tools to:

- show what the rider has: supports (cards, phone), titles, validity, history;
- buy and recharge titles on the right support, after an explicit confirmation of the exact title and amount;
- carry out the changes the official rules allow: title changes, refunds, dependants;
- track every operation until there is authoritative evidence of its outcome.

It builds on what Vialo already does well: the official fare tables of the Barcelona integrated system, title recommendation (`recommend_fare_title`, `fare_quote`), and an "honesty contract" that never presents unknown data as known.

**Scope:** the T-mobilitat system of the Barcelona integrated fare system (ATM). Other systems come later, if ever.

## 2. Who it is for

- **Regular riders who renew titles often** (T-usual every 30 days, T-jove every 90) and want the assistant to remember, prepare and check.
- **People managing someone else's passes**: parents with T-16 children, carers of dependants. The official system already supports this through "persones a càrrec" (people in my care).
- **Riders unsure which title fits**: changing jobs, moving zones, bonus eligibility (young, large family, single-parent family, unemployed). Vialo already answers this today.
- **Riders who find official apps hard to use**: accessibility, language (es, ca, en), digital literacy. A conversation can walk them through it.

## 3. Principles (non-negotiable)

1. **Official channels only.** Every read and write goes through an interface ATM has authorised for Vialo. No scraping, no stored passwords, no replaying app traffic, no impersonating an official app or device.
2. **The rider confirms every operation that costs money or changes a pass**, with the exact title, support, zones, validity start and amount shown first. Payment happens in a channel ATM controls or approves; Vialo never sees card details.
3. **No claimed success without authoritative evidence.** "Completed" requires a confirmation from the official system: a transaction id plus status. The rider's word, or simply coming back to the chat, never sets "completed".
4. **Honest capability labels.** Every answer says what Vialo could and couldn't see, like the existing live / scheduled / no-data labels.
5. **Minimum personal data.** Vialo keeps only what an operation needs, for as long as it needs it (see [security-compliance.md](security-compliance.md)).
6. **Not an official product.** Vialo never presents itself as T-mobilitat or ATM, and never implies an endorsement it does not have.

## 4. Capabilities

Each capability lists the access it needs. "Handoff" means Vialo prepares and the rider completes the operation in the official app or website.

### 4.1 Account and pass management

| Capability | Without ATM access | With ATM access | Notes from research |
|---|---|---|---|
| Connect an authorised account | Not possible | Delegated consent flow issued by ATM (blocker B4) | No OAuth or delegated access exists today (VERIFIED absence) |
| List supports (cards, phone wallet) | Rider tells Vialo | Read via the authorised API | Personal area shows "Gestionar targetes" (manage cards) (VERIFIED) |
| Active titles and expiry | Rider tells Vialo | Read | Card history comes from the central systems (SIC), not the chip (VERIFIED, C-18/2023) |
| Purchase and recharge history | Rider uploads their invoices (optional) | Read | Invoices are downloadable in the personal area (VERIFIED) |
| Account and support status (blocked, pending load) | Not possible | Read | Blocking exists in the private area (VERIFIED) |

### 4.2 Purchases and recharges

| Capability | Without ATM access | With ATM access |
|---|---|---|
| Choose the right title | **Available today** (fare engine) | Same, plus the rider's real history |
| Select the support | Rider chooses; Vialo explains the rules (a card holds 2 titles, the phone 5) | Chosen from the rider's actual supports |
| Confirm exact title and amount | Vialo shows the official price from the fare tables, marked as indicative | Price returned by the official system for this rider (bonuses applied) |
| Pay and execute | Handoff to the official app or website | Authorised API; payment in an ATM-approved flow (blocker B7) |
| Retrieve the result | Rider-reported only, labelled as such | Transaction status from the official system (blocker B6) |

**Physical cards:** a title bought for a physical card is written at the next contact with a terminal (machine, gate or NFC Android phone). Until then the purchase can be complete while the title is not yet on the card. Vialo shows this as `completed` with a separate "pending load onto card" note, never as "ready to travel". The phone wallet loads immediately (VERIFIED).

### 4.3 Managing existing passes

All subject to the official rules (VERIFIED in the first research):

- **Title change:** only once the current title is exhausted (TMB App "Cambiar título"). There is no annual title in the integrated range; "annual to monthly" must be reinterpreted.
- **Refund:** within 24 h of purchase and before the first validation, through the channel of purchase; the card fee (€4.50) and wallet fee (€1) are never refunded.
- **Bonus and profile changes** (young, large family, single-parent family, unemployed, T-16): need documents and eligibility. Vialo prepares the checklist; the official channel decides.
- **Dependants:** the official account supports "persones a càrrec" (people in my care). Vialo would act only on dependants the authorised account exposes, and only for the operations ATM allows.
- **Verify a change took effect:** re-read the support after the operation (needs ATM access). Without it, Vialo asks the rider what the app now shows and labels the answer as rider-reported.

Coming in the official app (press, Dec 2026): automatic purchase of recurring titles, dependants' accounts, card blocking, duplicates, anonymous accounts. Vialo should point riders to these, not duplicate them.

### 4.4 Out of scope

- Writing to a physical card (needs a certified terminal and security module).
- Storing card numbers, passwords or payment details.
- Reading the rider's logged-in web session, browser automation or private-API replay.
- Paying with a stored card without a fresh confirmation for each operation.
- Validation (tapping in at a gate) and anything else that needs the physical support.

## 5. Transaction lifecycle

Every operation (purchase, recharge, change, refund, dependant action) is one **operation** with a unique id and exactly one state at a time.

| State | Meaning | Set by |
|---|---|---|
| `prepared` | Vialo has assembled the exact operation (type, support, title, zones, start date, expected amount) and validated it against the rules | Vialo |
| `awaiting_user_confirmation` | Shown to the rider; waiting for an explicit yes. Changing anything returns the operation to `prepared` with a new version | Vialo |
| `awaiting_official_handoff` | The rider confirmed; the operation now has to be completed in the official channel (handoff mode), or Vialo is waiting for the official API to accept it | Vialo |
| `payment_pending` | The official system has accepted the operation and is waiting for payment or strong authentication | Official system only |
| `completed` | The official system reports success, with its transaction reference | Official system only |
| `failed` | Technical failure: timeout, error, payment declined | Official system, or Vialo for its own errors |
| `rejected` | The rules refused it: title not exhausted, missing profile, outside the refund window | Official system, or Vialo's rule check before submission |
| `expired` | Not confirmed or completed within its window (prepared and awaiting confirmation: 15 min; handoff: 7 days) | Vialo |
| `unknown` | Vialo cannot tell, for example after a timeout once the request was sent, or a handoff with no official status | Vialo |

**Allowed transitions:**

```
prepared ──► awaiting_user_confirmation ──► awaiting_official_handoff ──► payment_pending ──► completed
   ▲                │                              │      │                     │
   └── edit ────────┘                              │      └──► completed        ├──► failed
                    │                              ├──► rejected                └──► unknown
                    └──► expired                   ├──► failed
                                                   ├──► expired (handoff never completed)
                                                   └──► unknown
unknown ──► completed | failed | rejected   (only through an official status query)
```

**Rules:**

1. `completed`, `payment_pending` and `rejected` (when issued by the official system) require an **evidence record**: the official transaction reference, the status source and the time it was read. With no evidence, these states cannot be set; the code must make that impossible, not merely discouraged.
2. **In handoff mode, the best reachable state is `awaiting_official_handoff`.** A rider saying "done" adds a rider-reported note ("you told me it went through") but does not change the state. The answer says plainly that Vialo cannot verify it.
3. **After a request has been sent, a timeout is `unknown`, never `failed`.** The money may have moved. Vialo queries the status (by idempotency key) before anything is retried.
4. **Retrying reuses the same idempotency key**, so the official system can refuse a duplicate. A new operation gets a new key only after the old one is final.
5. **Every state change is appended to the audit trail** (see [architecture.md](architecture.md) §7).

## 6. Conversation design

- **The confirmation turn is explicit and complete:** "I'm going to buy **T-usual, 1 zone** for your **personalised card ending ··42**, valid from **its first validation**, for **€X**. Shall I go ahead?" Silence, "ok maybe" or an ambiguous reply is not a yes.
- Where the client supports MCP elicitation, the confirmation uses a structured prompt; otherwise a plain-text yes in the conversation, bound to the operation version (see architecture).
- **After the handoff**, Vialo tells the rider exactly what to do in the official channel and what to say when they return.
- **Status answers always name the source:** "The T-mobilitat system confirms…", or "You've told me…; I can't check this myself yet".
- Spanish, Catalan and English, like the rest of Vialo.

## 7. What can be built before ATM access ("Phase 0")

Without breaking any principle:

- `abonos_prepare`: turns an intent ("I'm going to commute daily from January", "renew my T-jove") into a validated operation plan, using the existing fare engine and the published rules, ending in a handoff checklist for the official app or website.
- `abonos_status`: states honestly what is and is not connected, and what the rider can do today.
- **Operation tokens:** a signed, stateless token carrying the prepared plan, so the rider can come back in the same conversation (design in the first research, §7).

These would be new tools. They do not change any of the 10 existing tools. Building them is a separate decision, not part of this preparation.

## 8. Success criteria

**For a first authorised integration (MVP 2):**

- every number shown comes from the official system or the official fare tables, labelled as such;
- no operation is ever shown as `completed` without official evidence;
- a rider can link and unlink their account in under a minute, and unlinking deletes Vialo's tokens at once.
