# Vialo Abonos: security and compliance requirements

Status: 16 Dec 2026. These are requirements to meet before any authorised integration goes live. Legal points are a checklist for a qualified adviser, not legal advice. Items marked **(ATM)** depend on ATM's own requirements, which are not published.

## 1. Hard rules

1. No T-mobilitat passwords, ever: not asked for, typed into, stored by or relayed through Vialo.
2. No payment card data. Payment stays in an ATM-approved flow, so Vialo stays out of PCI-DSS card-data scope.
3. No unauthorised access: no scraping, no private-API replay, no browser automation of the rider's session, no app or device impersonation, no key extraction. ATM's legal notice forbids unauthorised use and systematic extraction (VERIFIED, t-mobilitat.cat legal notice).
4. No write operation without the rider's explicit confirmation of the exact operation, bound to its version.
5. No "completed" without official evidence (see [product-spec.md](product-spec.md) §5).

## 2. Security engineering

| Area | Requirement |
|---|---|
| Identity | MCP authorisation (OAuth 2.1, PKCE, audience-bound tokens, protected resource metadata). Short-lived access tokens. |
| Upstream delegation | Only an ATM-issued consent flow. No token passthrough, in either direction. Scopes as narrow as ATM allows. |
| Secrets | Envelope encryption for upstream tokens (managed KMS or HSM). Platform secret store for client credentials. Key rotation documented. Nothing in the repository. |
| Confused-deputy and prompt-injection defence | Consent is bound to an operation hash and given by the rider, never inferred from model output or tool content. Destructive tools carry MCP `destructiveHint` and require confirmation. Text from upstream data is never treated as instructions. |
| Idempotency and replay | Operation id as idempotency key. Confirmations expire (15 min) and are single-use. Callbacks signature-verified, with replay windows. |
| Abuse limits | Per-rider and per-IP rate limits. Caps on operations per day. Purchases above a threshold need a second confirmation. |
| Logging | Tool, duration and outcome only. Rider id HMAC-hashed. No arguments, no tokens, no support ids in operational logs. The audit log is separate and access-controlled. |
| Isolation | Abonos runs as a separate deployment from the public transport server ([architecture.md](architecture.md) §2). |
| Incident response | A documented plan: revoke all upstream tokens, pause the deployment, notify ATM (contract) and the data-protection authority within 72 h (GDPR art. 33). Context: on 14–15 Dec 2026 an attack on Indra group payment infrastructure stopped card payments at TMB and FGC machines (press). Expect strict scrutiny. |
| Testing | Security review before go-live; penetration test if ATM requires one **(ATM)**; dependency audit in CI (already present). |

## 3. Spanish and EU requirements to check

| Topic | Why it applies | What to prepare |
|---|---|---|
| **GDPR / LOPDGDD** | Account data, transaction history, possibly minors (T-16, dependants) | Roles: Vialo is probably a processor for ATM, or a separate controller for its own service; to be agreed **(ATM)**. Data-processing agreement. Records of processing. A data-protection impact assessment, probably required (new technology plus financial and travel data). Privacy notice. Retention limits. Data-subject rights flow. Special care for minors (consent through the guardian account only). |
| **ENS** (Esquema Nacional de Seguridad, RD 311/2022) | Suppliers to Spanish public bodies that handle their systems or data usually must comply | ENS category and certification as ATM requires **(ATM)**. |
| **Homologation** | ATM certifies TIU makers and suppliers (C-43/2022 §3.2.3.2; C-4/2024) | Test plans for the engineering, pre-production and production environments, as ATM defines them **(ATM)**. |
| **Payments (PSD2 / strong authentication)** | Any card payment | Handled by ATM's flow or its payment provider. Vialo never initiates payments itself. If ATM requires the channel to use its own payment provider, that provider's PCI scope applies and Vialo uses its hosted fields or page only. |
| **Consumer law** (TRLGDCU, LSSI) | Distance sales to consumers through Vialo | Pre-contract information (price, conditions, who the seller is). Passenger transport services are generally excluded from the 14-day withdrawal right; ATM's 24 h refund rule applies. Clear seller identity: ATM sells, and Vialo is the channel, as in ATM's purchase conditions (VERIFIED). |
| **EU AI Act, art. 50** | A conversational AI interacting with people | Riders must know they are dealing with an AI system. Already true in an MCP client; state it in Abonos terms too. |
| **European Accessibility Act** (applies from 28 Jun 2025) | Covers e-commerce and electronic ticketing for passenger transport | Accessible flows wherever Vialo shows its own interfaces (confirmation, linking pages). |
| **Data reuse terms** | Vialo uses ATM and other open data under their terms; the project is currently non-commercial | If Abonos becomes commercial (fees, commission), re-check every source's terms ([docs/data-licensing.md](../data-licensing.md)). |
| **Insurance** | Typical in public-sector channel contracts | Professional and cyber liability insurance **(ATM)**. |

## 4. Before the first sandbox call

- [ ] Legal entity able to sign with ATM.
- [ ] Written authorisation from ATM, scope and environment named.
- [ ] Data-processing agreement, or an agreed controller/processor split.
- [ ] Data-protection impact assessment, draft.
- [ ] Secrets storage and KMS in place; sandbox credentials stored there only.
- [ ] Logging policy implemented and tested (no arguments, no tokens).
- [ ] State machine and evidence rule implemented with tests.

## 5. Before production

- [ ] ATM homologation passed.
- [ ] ENS level as required.
- [ ] Security review and, if required, a penetration test.
- [ ] Incident response plan agreed with ATM.
- [ ] Privacy notice and Abonos terms published, naming ATM as seller and Vialo as channel.
- [ ] Insurance in force if required.
- [ ] Rate limits, operation caps and kill switch tested.
