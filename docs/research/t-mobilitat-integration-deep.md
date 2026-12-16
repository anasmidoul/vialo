# Can Vialo connect to a rider's own T-mobilitat account? A legitimate integration investigation

Research only, 16 Dec 2026. Nothing was built, changed or sent to anyone. No credentials were requested, no account was touched, ATM and its contractors were not contacted, and no internal endpoint was called.

Follow-up to [t-mobilitat-account-agent.md](t-mobilitat-account-agent.md).

**Evidence labels**

- **VERIFIED**: read in a primary source (tender document, official register, ATM or T-mobilitat page, DOGC).
- **OBSERVED**: seen in a secondary source (a contracts aggregator or the press) and consistent with the primary record, but not read in the original.
- **UNOFFICIAL**: community material, not endorsed by ATM.
- **INFERRED**: my reasoning from the evidence.
- **UNKNOWN**: not found in public sources.

---

## 1. Answer to the central question

> Can Vialo connect to a user's own T-mobilitat account through a user-controlled integration, even without an official third-party API, and retrieve useful information or assist with real account operations?

**Retrieving information: yes, but only through the rider's own hands.** Vialo can work with data the rider exports themselves: invoices downloaded from the private area, and a GDPR access or portability request to ATM for travel and transaction history. Vialo can also explain, plan, compare fares and walk the rider through the official app or web.

**Acting on the account, automatically: no, not legitimately today.** No public API, developer programme or onboarding process exists for account access (VERIFIED absence on t-mobilitat.cat and the ATM open-data pages; UNKNOWN whether a private one exists). The legal notice forbids "any use other than the authorised one" and any systematic extraction from its databases (VERIFIED). The conditions of use make the cardholder responsible for custody, and use by a third party can cost them their concession rights (VERIFIED). Logging in as the rider, scripting their session or replaying app traffic would mean using internal endpoints without authorisation. That is out of bounds.

**The legitimate route to real operations exists, but it is institutional.** ATM has paid for an abstraction layer built exactly for this: the **virtual ccTIU** in the Motor-Cloud. It lets "external actors (external sales channels, mobility services, P3S…)" run Dynamic Operations "without needing technological knowledge (cryptographic security services included)" (VERIFIED, C-18/2023). Alongside it sit a platform for integrating external sales channels (C-41/2022) and the PIM, a "platform of platforms" for mobility as a service (C-8/2023). Access to all three runs through ATM and its contractor ecosystem (mostly Smarting Engineering), not through a public signup. An independent open-source project has no published path in, so the gate is a negotiated agreement with ATM (INFERRED).

**Practical conclusion:** build the parts that need no access now: plan, explain, prepare, then hand off to the official app or web. In parallel, pursue a pilot agreement with ATM under the PIM's provider (PSM) and external-channel framework, with a company or institutional partner as the counterparty.

---

## 2. C-41/2022: the platform for external sales channels

| Fact | Label | Source |
|---|---|---|
| Title: "Disseny, desenvolupament, implantació i posada en servei d'una Plataforma tecnològica per a garantir la integració i la interoperabilitat dels canals de comercialització externs T-mobilitat" (design, build and commissioning of a platform that integrates T-mobilitat's external sales channels) | OBSERVED | contractes.cat register, via search snippet; page rate-limited (HTTP 429) on direct fetch |
| Awarded to Smarting Engineering SL, €972,770.62, register date 05/05/2023, open procedure | OBSERVED | same |
| Scope covers ccTIU, unique Dynamic Operations (ODs), transaction security and interaction with SIC-ATM | OBSERVED | from the lead you supplied; consistent with C-43/2022 and C-18/2023 below |
| Technical specification (PPT), annexes, modifications | UNKNOWN | not reached; the CIDO and PSCP lookups did not surface the file |

**Related contracts:**

- **C-43/2022 (VERIFIED, PPT Feb 2023).**
  - It runs the operated services "ccTIU, ODs and ATIu".
  - Its section 5.1 is literally "the Project for incorporating external sales channels".
  - It includes a "process of homologation of new TIU integrators" (§3.2.3.2), described as helping new TIU manufacturers (hardware and software) meet the technical requirements, with support for developing the ccTIU and with lab tools.
  - **Certification of outside integrators therefore exists**, but it is written for terminal makers (TIU hardware and software), not for consumer apps.
- **C-4/2024 (VERIFIED, ATM Executive Committee minutes, 27/11/2024).**
  - Full operational management of the ccTIU terminal ecosystem, to keep every contactless transaction interoperable (ISO 24014 roles).
  - Covers "integrating all field equipment with T-mobilitat, homologation of suppliers and interoperability".
  - Tender budget €825,939.97.
  - Award to Smarting, about €793k, 14/10/2025: OBSERVED (aggregator).

**What ccTIU is (VERIFIED, C-43/2022 and C-18/2023):**

- A **TIU** (Terminal d'Interacció amb l'Usuari, user-interaction terminal) is any device that talks to a card or phone (SUS) over contactless radio: gates, validators, vending machines, and an NFC Android phone acting as a personal terminal.
- The TIUs run **ODs**: Dynamic Operations, formally specified and hot-reloadable, one per terminal role (validation, top-up, inspection, query…).
- **SCAL**, running inside a SAM security module, hides card type, APDU commands and card security from the terminal.
- The **virtual ccTIU** is the cloud version. It lets external actors run ODs while the cryptography stays inside ATM's platform.
- Who runs it in production: the ccTIU and interoperability operating contracts (C-4/2024, C-36/2023) point to Smarting (OBSERVED). Who runs the cryptographic centres (HSM centres) is UNKNOWN.

**What that means for Vialo (INFERRED):** the virtual ccTIU is the technically correct place for a third party to "do something to a card or account". It was built so that integrators never hold keys. It is offered to partners named in contracts, not to the public.

---

## 3. The PIM (integrated mobility platform) and the provider model

| Fact | Label | Source |
|---|---|---|
| A mobility-as-a-service "platform of platforms": planning, booking, ticket management and payment across all public mobility services, built so private services can join later; "may evolve towards B2B" | VERIFIED | ATM page on Next Generation (MRR) funds, Component 1 investment 1 |
| Integrated with T-mobilitat tools; covers public operators across Catalonia | VERIFIED | Generalitat (territori.gencat.cat) PIM article |
| C-8/2023 "plataforma pública integrada de serveis de mobilitat, integrada amb la T-mobilitat": Smarting, about €2.18M, award Aug–Sep 2024 | OBSERVED | tendios.com and contractes.cat via search |
| C-9/2023 support specification: provider (PSM) APIs on TOMP-API (REST/JSON), commission per transaction, open and restricted API zones, a draft PNRMaaS rule | VERIFIED | proc_300289609 (previous round) |
| C-3/2024 technical assistance for PIM contract coordination, including legal, economic and market studies: Factual Consulting SL, €195,471; execution term **extended on 08/01/2026** | VERIFIED | CIDO record 20240216L91 |
| Planned to go live July 2025 | OBSERVED | search snippet of the funds document |
| PIM live in production, or a public provider-onboarding portal | UNKNOWN; **no public evidence** as of Dec 2026. The 2026 extension of the support contract suggests the project is still running. | INFERRED |

**Fit for Vialo (INFERRED):** the PIM is the most natural front door. It defines a provider role (PSM) with APIs, a commission model and an "open area". But that role is for **providers of mobility services** (operators, sharing, taxis). Whether the PIM also has a **reseller or front-end (MaaS operator)** role open to an independent assistant is UNKNOWN. That is the first question to put to ATM.

---

## 4. The channel ecosystem today

- **ATM owns the digital channels** (app and web) and resells third-party services through them (VERIFIED, purchase conditions §1–2).
- **Official sales channels named by ATM** (VERIFIED, ATM press releases 2022–2025):
  - vending machines of TMB, FGC, Rodalies and TRAM
  - the T-mobilitat, TMB and FGC websites
  - the T-mobilitat, TMB and FGC apps
  - customer-service points
- The "external channels" of C-41/2022 are therefore, at least, **the operators' apps and machines**. No retail, bank or third-party app has been seen selling T-mobilitat fares (OBSERVED absence: Moovit and Google Maps do not).
- **On 14–15 Dec 2026, payments failed at TMB and FGC machines** after an attack on Indra group payment infrastructure; riders were sent to "the T-mobilitat apps and other external channels" (VERIFIED, totrubi.cat, 15/12/2026). Expect ATM to be especially security-conservative right now.
- **App roadmap (VERIFIED, ACN wire via Línia 10/12/2026, Nació 16/12/2026, La Ciutat 09/12/2026):**
  - New app with the virtual wallet built in. About 1M downloads, 150k daily users, 78% of mobile operations.
  - Planned: **automatic purchase of recurring fares**, managing minors and dependants, blocking lost cards, duplicates, anonymous accounts.
  - Apple Wallet and Google Wallet "in the medium term, no date".
  - **Effect on Vialo:** the "annual to monthly, buy it every month" pain will be partly solved by ATM itself. Vialo should point to that feature rather than copy it.
- **More Smarting operating contracts** (OBSERVED, aggregator):
  - C-36/2023: interoperability platforms in operation
  - C-11/2023 and C-42/2023: NFC phones as personal terminal or ticket
  - C-45/2023: "Mobile T-mobilitat Service Point … interconnected with the whole sales network", awarded 14/10/2025 for €1,360,489.65 (VERIFIED on CIDO)
  - C-16/2025: EMV kernels and terminal management
  - C-27/2026: running the card and phone (SUS) ecosystem
  - In short, one contractor holds most of the integration layer.

---

## 5. SIC-ATM access by third parties

- The central systems (SIC) expose web services to the T-mobilitat ecosystem, behind a central authentication server (CAS). Card history comes **only from the SIC**. An API restricted to operators exists (VERIFIED, C-18/2023).
- There is no public documentation of SIC web services and no third-party credential process (UNKNOWN or absent).
- Third parties reach SIC functions **through ccTIU and ODs, or through operator platforms**, not directly (INFERRED from the architecture).

---

## 6. How a rider's session works, and why scripting it is out

- The rider logs into the app and web with **username and password** on their T-mobilitat account, then manages, queries, buys and tops up titles and downloads **invoices** (VERIFIED, DOGC 9069, 29/12/2023, conditions of use).
- The private area also has **dependants**, "people I manage" and "account holders" (VERIFIED, t-mobilitat.cat menu). This is the **official delegation model, and it is person-to-person**. It has no app or agent tokens.
- The legal notice forbids "any form of extraction and reuse of all or a substantial part of the content of any database, and the repeated or systematic extraction or reuse of non-substantial parts", and adds "any use other than the authorised one is expressly prohibited" (VERIFIED).
- **Consequence:** these patterns all mean automated use of internal interfaces with no authorisation, plus custody of the rider's credentials:
  - storing the rider's password in Vialo
  - a server-side headless login
  - replaying the app's private API

  They are excluded by your boundaries and, I judge, by ATM's terms.
- A community reverse-engineering repository of the card and app exists on GitHub (UNOFFICIAL). **This report deliberately does not use it or rely on it.**

---

## 7. Is NFC required?

| Operation | Needs the card or NFC? | Label |
|---|---|---|
| Buy or top up a **virtual** (phone) ticket | No; the account backend plus the app wallet | VERIFIED (DOGC: the virtual-ticket service works through the account) |
| Top up a **physical** card | Write at a TIU: a machine, an NFC Android phone acting as terminal, or a service point. Some purchases are loaded into the account and written to the card at next contact (pending-load model) | VERIFIED for the TIU routes (C-18/2023); pending-load details UNKNOWN |
| Card history | SIC (backend), not the chip | VERIFIED |
| Validation | NFC at the gate. iOS card emulation is outside C-18/2023 scope ("an ad hoc project") | VERIFIED |

So most **account** operations are backend operations, but only reachable through official channels or the virtual ccTIU (INFERRED).

---

## 8. Architectures, ranked

| # | Architecture | Status | Verdict |
|---|---|---|---|
| A | **Plan, explain, hand off**: Vialo computes the right title and the steps, and deep-links or instructs the rider into the official app or web; the rider confirms there | AVAILABLE NOW | **Build first** |
| B | **Rider-supplied data import**: the rider uploads their invoice PDFs, or the file from a GDPR access or portability request; Vialo parses it locally and summarises spend and trips | AVAILABLE NOW (the rider's own data, from official exports) | **Build second**; parse only, keep nothing beyond the session |
| C | **Partnership through the PIM**, as PSM or MaaS front-end, with TOMP-API and commission | AVAILABLE THROUGH ccTIU/PIM (ACCESS REQUIRED) | **Pursue**: the realistic path to real operations |
| D | **External sales channel through C-41 and the virtual ccTIU**: run ODs (top-up, query) with ATM-held cryptography | AVAILABLE WITH OFFICIAL PARTNERSHIP | Long-term; needs homologation and contracts |
| E | **Ride on an operator channel** (white-label or deep-link into the TMB or FGC app flows) | AVAILABLE THROUGH AUTHORISED THIRD-PARTY CHANNEL, if an operator agrees | Worth asking TMB and FGC alongside ATM |
| F | **A browser extension or local companion reading the rider's own logged-in pages** | TECHNICALLY POSSIBLE BUT NOT AUTHORISED | Do not build: it collides with the extraction clause and ATM's custody rules, it breaks on any UI change, and it cannot safely transact |
| G | **Server login with stored credentials, or private-API replay** | NOT AVAILABLE (prohibited) | Excluded |
| H | **Apple or Google Wallet passes** | UNKNOWN, no date | Watch ATM's roadmap |

---

## 9. Capability matrix

| Capability | Label | Route |
|---|---|---|
| Fares, zones, which title is right, savings over a month or year | VERIFIED AVAILABLE | Vialo today (public fare data) |
| Timetables, real time, alerts | VERIFIED AVAILABLE | CGIM open-data portal, already used |
| Steps to buy, top up, switch annual to monthly, block a card, ask for a duplicate | VERIFIED AVAILABLE | Vialo explains; the rider acts in the official app or web (A) |
| The rider's invoices, spend summary | VERIFIED AVAILABLE | Rider downloads, uploads to Vialo (B) |
| Trip and transaction history | AVAILABLE, the rider's own request | GDPR Art. 15 access or Art. 20 portability request to ATM, whose data-protection officer is listed on FGC's T-mobilitat page; the format is UNKNOWN (B) |
| Live balance and active titles of the rider's account | AVAILABLE THROUGH ccTIU/PIM (ACCESS REQUIRED) | C or D |
| Buying or topping up on the rider's behalf | AVAILABLE WITH OFFICIAL PARTNERSHIP | D (virtual ccTIU ODs), or C if the PIM covers reselling |
| Automatic recurring purchase | Coming in the official app (VERIFIED roadmap) | Point riders to it |
| Delegated management (dependants) | VERIFIED AVAILABLE, person to person only | Official private area |
| Writing to a physical card from Vialo | NOT AVAILABLE | Needs a certified TIU and SAM; never for Vialo |
| Scraping the private area, or a stored-password login | TECHNICALLY POSSIBLE BUT NOT AUTHORISED | Excluded |
| A public developer API or sandbox | NOT AVAILABLE (none found) | — |
| PIM provider onboarding for independent or open-source projects | UNKNOWN | Ask ATM |

---

## 10. Who to talk to

All of these are public roles; I found no named contact and invented none.

- **ATM, Autoritat del Transport Metropolità**, C. Balmes 49, 6è, 08007 Barcelona (VERIFIED):
  - **Àrea de T-mobilitat**, which ran C-4/2024
  - **Àrea de Sistemes**, which wrote the C-10/2024 justification
  - the team behind the **PIM project**, with C-3/2024 support from Factual Consulting
- **Contractor:** Smarting Engineering SL (NIF B65842924), integrator for C-41/2022, C-8/2023, C-18/2023 and C-45/2023. It can only act on ATM's instruction (INFERRED).
- **Operators with their own channels:** TMB (TMB App), FGC (FGC app).
- **Formal route:** a written request through ATM's electronic office (seu electrònica) or its contracting profile on contractaciopublica.gencat.cat (idCap 203711), asking about PIM provider or channel onboarding.

---

## 11. Steps to get real access

You do these, when you choose to; nothing has been sent.

1. **Build A and B first**, so there is a working, harmless product to show.
2. **Write a two-page proposal:**
   - Vialo as a free, open-source, read-and-advise assistant
   - no credentials, no payments
   - hand-off to the official channels
   - asks for (a) PIM API access as a front-end, (b) a test-environment read-only balance and titles endpoint behind rider OAuth consent, (c) later, virtual-ccTIU ODs for top-up
3. **Send it to ATM** (Àrea de T-mobilitat and the PIM project) through the seu electrònica; copy TMB and FGC innovation teams for route E.
4. **Expect these requirements** (INFERRED from the tenders):
   - a legal entity
   - GDPR data-processing agreement and DPIA
   - security review (ENS, Spain's national security framework; plus PCI-DSS if payments are involved)
   - homologation tests in engineering, pre-production and production
   - a commission or fee model
5. **Watch:**
   - ATM's contracting profile for PIM provider calls and C-41 follow-ons
   - the new app's roadmap (recurring purchase, wallets)

---

## 12. Can an independent open-source project qualify?

- **No published path, and nothing written forbids it** (UNKNOWN).
- Every integrator seen so far is a contracted company. The homologation process in C-43/2022 targets terminal makers (VERIFIED).
- The PIM is explicitly designed to grow toward private services and B2B (VERIFIED), which leaves room for it.
- Realistically (INFERRED), an open-source project needs a **legal counterparty**: a company, a university (UPC already runs T-mobilitat app research), or a public body sponsor. It also needs to **keep all secret-bearing parts on ATM's side**: Vialo would be a front-end, never a key holder.
- The open-source code is not the blocker; contract liability and security review are.

---

## 13. Recommended architecture

```
Rider ── Claude ── Vialo MCP (public, no account data at rest)
                     ├─ fares/plan/explain           (today)
                     ├─ prepare_operation  → signed, stateless "what to do" + deep link
                     │                      → rider completes in official app/web (A)
                     ├─ import_my_documents → parse rider-uploaded invoices / GDPR export
                     │                      in-session only, nothing stored (B)
                     └─ [future] tmobilitat_account → ATM-issued OAuth consent,
                                          PIM / virtual-ccTIU APIs, read first,
                                          writes only with per-operation rider confirmation (C/D)
```

**Rules:**

- Vialo never sees a T-mobilitat password, never holds keys, never runs card cryptography.
- Every write is confirmed by the rider inside an ATM-controlled screen.

---

## 14. Minimal proof of concept (plan only; not built)

1. **`prepare_operation` (A).**
   - Input: an intent such as "switch to monthly", "top up T-usual", "block lost card".
   - Output: the right title (from Vialo's fare engine), the price, the steps in es/ca/en, and the official link.
   - Success: correct for the ten most common intents, with no account access.
2. **`summarise_my_invoices` (B).**
   - The rider uploads the PDFs from their private area. Vialo extracts date, title and amount locally and answers "how much did I spend, would a monthly pass have been cheaper?".
   - Nothing is persisted.
   - Success: matches a hand count on a sample set.
3. **Partnership pack:** the proposal in §11 plus a demo of 1 and 2.
   - Success: a reply from ATM naming a contact or a process.

**Out of scope for the proof of concept:** any login, scraping, card I/O or payment.

---

## Sources

**Primary**

- C-43/2022 PPT (proc_116652758)
- C-18/2023 PPT (proc_300541036)
- C-9/2023 PIM support specification (proc_300289609)
- C-34/2022 (proc_110774345)
- C-10/2024 justification: <https://contractaciopublica.cat/portal-api/descarrega-document/300743009/38B526DF311B4AE019B834743887789A>
- ATM Executive Committee minutes, 27/11/2024 (C-4/2024): <https://ca-sermetra.atm.cat/documents/20121/106564/00-P0_Acta+27.11.2024_signada_CA.pdf/166fbe1b-3296-3c0e-ce15-4ed7b9f67aa2?t=1740564729973>
- CIDO C-45/2023: <https://cido.diba.cat/contractacio/19838965/servei-de-disseny-desenvolupament-implantacio-i-posada-en-servei-duna-plataforma-tecnologica-com-a-punt-datencio-mobil-t-mobilitat-per-a-la-gestio-integral-de-serveis-en-temps-real-transversal-i-interconnectada-a-tota-la-xarxa-de-comercialitzacio-a-larea-integrada-de-barcelona-autoritat-del-transport-metropolita>
- CIDO C-3/2024: <https://cido.diba.cat/contractacio/16912847/assistencia-tecnica-per-a-la-realitzacio-de-tasques-de-suport-a-latm-per-la-coordinacio-i-gestio-contractual-del-projecte-duna-plataforma-publica-integrada-de-serveis-de-mobilitat-pim-incloent-aspectes-juridics-economics-i-estudis-de-mercat-consell-de-la-mobilitat-de-lautoritat-del-transport-metropolita-atm>
- ATM Next Generation funds page (PIM): <https://www.atm.cat/fons-mrr/component-1-inversio-1>
- Generalitat PIM article: <https://territori.gencat.cat/ca/detalls/Article/PIM_ATM>
- T-mobilitat purchase conditions: <https://t-mobilitat.cat/en/web/t-mobilitat/condicions-compra>
- T-mobilitat legal notice: <https://t-mobilitat.cat/ca/web/t-mobilitat/avis-legal>
- T-mobilitat open data: <https://t-mobilitat.cat/en/web/t-mobilitat/dades-obertes>
- DOGC 9069 conditions of use: <https://t-mobilitat.cat/documents/54021/0/20231229_Anunci+DOGC_Actualitzacio+condicions+utilitzaci%C3%B3+(2).pdf/96194fa2-3708-a082-02f6-1fc9047ee836?t=1704386392106>
- FGC T-mobilitat page: <https://www.fgc.cat/t-mobilitat/>

**Secondary**

- contractes.cat, Smarting: <https://www.contractes.cat/empreses/B65842924>
- tendios.com, Smarting: <https://tendios.com/en/adjudicatarios/smarting-engineering-sl-63d9af3c4a6eaa136a6a8e7c>
- Línia (ACN): <https://liniaxarxa.cat/noticies/canvis-aplicacio-t-mobilitat-totes-novetats-partir-ara/>
- Nació Digital: <https://naciodigital.cat/societat/la-t-mobilitat-unifica-la-seva-cartera-virtual-quins-avantatges-te-la-nova-actualitzacio.html>
- La Ciutat: <https://laciutat.cat/laciutatdebarcelona/t-mobilitat-estrena-nova-aplicacio-canvi-important-usuaris-transport-public_907290_102.html>
- Tot Rubí (payment incident): <https://www.totrubi.cat/actualitat/societat/una-incidencia-tecnica-impedeix-pagar-amb-targeta-als-fgc_2244981102.html>

**Unofficial, noted and not used**

- github.com/luu176/T-Mobilitat
