# Vialo Abonos

Vialo Abonos is the planned part of Vialo that manages transport passes through a conversation: see a rider's cards and titles, buy and recharge titles, handle the changes the rules allow, and verify each operation.

**Status on 16 Dec 2026: in preparation. Nothing here is live.** Vialo has no access to T-mobilitat accounts, and no such access exists for third parties today ([read-only connection research](../research/t-mobilitat-read-only-connection.md): no today, conditional on ATM). TMB's own website reads a rider's supports, titles and profiles from an internal TMB API, but offers it to no third party ([TMB Tickets route](../research/tmb-tickets-route.md)); connecting an account stays on hold.

What is built, off by default and not offered by the public server:
- [reminders](reminders.md) on dates the user gives, naming which expiry each date is (support, title or fare profile);
- the read-only account port and account-linked reminders that follow a linked account's verified dates. They are tested only with fictional data; no real account can be linked.

## Documents

| Document | Audience | Language |
|---|---|---|
| [product-spec.md](product-spec.md): what Abonos does, operations, transaction lifecycle | Vialo team | English |
| [positioning.md](positioning.md): who it serves, how it differs from the official app, business model | Vialo team | English |
| [architecture.md](architecture.md): how it fits Vialo, the account module, the ATM adapter, linking, transactions | Vialo team | English |
| [security-compliance.md](security-compliance.md): security and legal requirements | Vialo team | English |
| [roadmap.md](roadmap.md): the MVP sequence, and where it may need to change | Vialo team | English |
| [reminders.md](reminders.md): pass reminders (built): tools, delivery channels, where they run, limits | Vialo team, server operators | English |
| [atm/email.md](atm/email.md): first-contact email, ready to send after review | ATM | Spanish |
| [atm/propuesta.md](atm/propuesta.md): technical and product proposal | ATM | Spanish |
| [atm/preguntas-reunion.md](atm/preguntas-reunion.md): questions for a technical meeting | ATM meeting | Spanish |
| [atm/contacts.md](atm/contacts.md): verified ATM channels and departments, with sources | Vialo team | English |

The research these build on: [T-mobilitat account agent](../research/t-mobilitat-account-agent.md) (first pass) and [legitimate integration investigation](../research/t-mobilitat-integration-deep.md) (procurement trail, ccTIU, PIM, terms of use). Where the two disagree, the second wins: reading a rider's logged-in session is **not** an option, because it is not authorised.

## What we know, in five lines

1. No public account, purchase or recharge API, and no delegated (OAuth) access, exists for T-mobilitat.
2. ATM has built a cloud layer, the **virtual ccTIU**, so that "external actors (external sales channels, mobility services…)" can run T-mobilitat operations without handling the cryptography (exp. C-18/2023). This is the technically correct route.
3. A platform for **integrating external sales channels** (exp. C-41/2022) and a **mobility-as-a-service platform, the PIM**, with provider APIs (exp. C-8/2023, C-9/2023) exist on paper. Whether either is open to new partners is unknown.
4. Most integration contracts are held by one contractor, Smarting Engineering, acting for ATM. Access is decided by ATM.
5. The official app is adding automatic purchase of recurring titles, dependants' accounts, card blocking and duplicates, with Apple and Google Wallet planned for later (press, 9–16 Dec 2026).

## Blockers only ATM (or its authorised platform operator) can resolve

| # | Blocker | Blocks |
|---|---|---|
| B1 | Whether an independent company or open-source project can become an authorised external sales channel or mobility service provider | Everything below |
| B2 | Access to the virtual ccTIU, the C-41 channel platform or the PIM, and to their API specifications and SDKs | MVP 2–4 |
| B3 | A sandbox or pre-production environment with test accounts and test supports | Any integration work |
| B4 | A delegated authorisation mechanism (rider consent, such as OAuth) for reading a rider's account. Without it, no account linking is possible | MVP 2 |
| B5 | Which operations are exposed to channels: account and support queries, history, sales, recharges, title changes, refunds, dependants | Scope of MVP 2–4 |
| B6 | Programmatic transaction status (an id, a query endpoint or callbacks) | "Completed" state; MVP 3 |
| B7 | How payment works for a channel: an ATM-hosted payment page, the channel's own payment service provider, or settlement | MVP 3 |
| B8 | Homologation, security (ENS), data-protection, contract, insurance and fee requirements | Go-live |
| B9 | Whether a conversational AI agent is an acceptable channel at all | B1 |
| B10 | The status of the PIM and its onboarding | The PIM route |

Things the Vialo side must settle (not blockers for ATM): a legal entity to sign agreements; a decision on commercial use (Vialo is currently a non-commercial project, which affects data terms, see [positioning.md](positioning.md)); and storage and hosting for account features, which the current free, stateless deployment does not provide (see [architecture.md](architecture.md)).
