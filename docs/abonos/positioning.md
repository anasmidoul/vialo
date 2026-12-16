# Vialo Abonos: positioning

Status: 16 Dec 2026. No commercial agreement exists, none is implied, and no revenue figures are given.

## What it is

Vialo Abonos is the account side of Vialo: a rider asks their AI assistant to check, buy, recharge or change their transport passes, and the assistant does it through official T-mobilitat channels, with the rider confirming every operation. **Today it is a plan; it needs ATM's authorisation to exist.**

## Who it serves

- **Daily commuters** who renew titles every 30 or 90 days and want it handled, with a check that it actually happened.
- **Families and carers** managing T-16 children and dependants (the official account already models "people in my care").
- **Riders choosing a title:** a new job, a move, eligibility for bonuses. Vialo's fare engine already answers this.
- **Riders who struggle with apps:** language (es, ca, en), accessibility, low digital confidence.

## How it differs from the official T-mobilitat app

| | Official app | Vialo Abonos |
|---|---|---|
| Role | The system of record: sells, loads, validates | A channel on top of the official system; never replaces it |
| Interaction | Screens and menus | A conversation in the assistant the rider already uses |
| Advice | Shows titles and prices | Explains which title fits the rider's actual pattern, before buying (existing fare engine) |
| Context | Tickets only | The same assistant also plans the journey, checks disruptions and live departures (Vialo's ten tools) |
| Validation and NFC | Yes (wallet, card top-up) | No: always the official app or a machine |

The official app is improving fast: automatic recurring purchase, dependants, card blocking, wallets planned (press, Dec 2026). Vialo should not compete on those. It should make them reachable from a conversation, and add advice and context.

## Why conversation helps

- **Intent, not menus.** "I'm starting a new job in Sant Cugat in January" becomes the right title, the right support and the right date, in one exchange.
- **The rules explained at the point of decision:** title change only once exhausted, 24 h refunds, card versus phone, bonus documents. Riders currently find these out after a mistake.
- **One assistant for the whole trip:** plan, check disruptions, pay for the right title.
- **Accessibility and language** come with the assistant.

## What Vialo can offer once authorised

- Read: supports, titles, validity, recent purchases.
- Buy and recharge, with an explicit confirmation and verified status.
- Eligible changes, refunds and dependants, where ATM exposes them.
- Always: honest labels for what was confirmed by the official system and what was not.

## Business model: what is realistic

**Starting point:** Vialo is today a free, non-commercial, MIT-licensed project (README), and it uses public data under terms that may assume non-commercial use. Any commercial model triggers a re-check of those terms ([docs/data-licensing.md](../data-licensing.md)), plus a legal entity.

| Model | Realism | Notes |
|---|---|---|
| **Commission per transaction, paid by ATM** | Plausible, unconfirmed | The PIM support specification (C-9/2023) proposes a per-transaction commission model for mobility providers. Whether it applies to sales channels, and at what rate, is unknown: ask ATM (question 10). |
| **Fee charged to riders** | Unlikely and undesirable | Public transport fares are regulated; a surcharge on a public title would be a hard sell to ATM and to riders. |
| **Public innovation contract or grant** | Plausible | ATM's integration work is procured by public tender (C-41/2022, C-8/2023 and others). Vialo could be a pilot under an innovation agreement, or bid alongside an integrator. |
| **Partnership with an existing integrator or operator** | Plausible | Smarting Engineering builds most of ATM's integration layer; TMB and FGC run their own sales channels. Vialo as the conversational front-end of an existing channel is a smaller ask than a new channel. |
| **Free, as a public-interest service** | Realistic | Consistent with Vialo today. Costs (hosting, security, compliance) then need a sponsor or a grant. |

**Recommendation:** go to ATM as a public-interest, open-source channel. Ask about the commission model without assuming it. Keep a partnership with an existing channel holder as the fallback route.
