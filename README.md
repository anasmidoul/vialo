# Vialo

**Your public transport card, managed from your AI assistant or your terminal.** Ask how much is left, see your last trips, or say "top it up with 20 euros". Vialo opens the operator's own site in a Chrome window on your computer. You sign in, Vialo does the clicking, and you press "pay".

- **Your card, all over Spain:** Vialo knows 149 cards. It can open the site of 58 of them, to see the card or to top it up. For the others it tells you how it is done.
- **Also, getting around:** the next train or bus, journeys and problems on the way in Catalonia and the Community of Madrid, and what a trip costs in the Barcelona area.

Vialo is free and open source, with no account of its own. It says plainly what it does not know.

## What you can ask

**Your card** (with [Vialo on your computer](#manage-your-card))

- "How much is left on my Bonobur?"
- "What were my last trips?"
- "Top up my Burgos bus card with 20 euros."
- "When does my pass run out?"

**About any card in Spain**

- "How do I top up my Barik?"
- "I paid my top-up online. What do I do now?"

**Getting around in Catalonia and the Community of Madrid**

- "When is the next train from Atocha to Alcalá de Henares?"
- "How do I get from Sants to Sitges tomorrow morning?"
- "How much is a train trip from Badalona to the airport?"

More examples, with the answers they gave: [Example prompts](#example-prompts).

## Manage your card

You need a Mac or Linux computer with Google Chrome, [Node.js](https://nodejs.org) 22.14 or newer, and git. Not on Windows yet, and not from a phone alone.

```sh
git clone https://github.com/anasmidoul/vialo.git
cd vialo && npm ci && npm run build && npm link
```

If `npm link` ends with `EACCES`, run `sudo npm link` in that folder.

**In Claude Code:** `claude mcp add --scope user vialo -- vialo mcp`

**In Claude Desktop:** Settings → Developer → Edit Config, add this, and start Claude again. Put the two paths that `which node` and `which vialo` print:

```json
{ "mcpServers": { "vialo": { "command": "/path/of/node", "args": ["/path/of/vialo", "mcp"] } } }
```

Then just ask: "How much is left on my T-mobilitat?" The sign-in page of your card opens by itself. You sign in, the window goes away, Vialo looks up the answer, signs out and closes everything. You do not have to say that you are done. This works in a program on that computer, not in the phone app or on claude.ai in a browser: they cannot open a window there. If you also have the online Vialo, turn it off for that chat if Claude gives you links instead.

**In the terminal, without any AI:**

```sh
vialo open burgos      # opens your card in a Chrome window; you sign in or type its number there
vialo top-up burgos    # the same, at the page where it is topped up
vialo press 4          # presses button 4 of the page it printed
vialo close            # signs out, closes the window and deletes its data
```

`vialo help` has the rest.

### Your first top-up

1. Ask for a small amount: "Top up my Bonobur with 5 euros", or "Recárgame 5 euros en la Bonobur". Any language works.
2. A Chrome window opens at the operator's page. Type your card number there, or sign in where the card needs an account.
3. Vialo chooses the amount and goes on as far as the payment. **Check the card and the amount**, then press "pay" yourself.
4. Do what it tells you next. On many cards the money is only there after you wait a while and hold the card to the reader on the bus.

These can be topped up without an account, with the number of the card: Sevilla (TUSSAM), Málaga metro, Córdoba, Marbella, Zaragoza (Lazo), Fraga, Mallorca, Gran Canaria, Las Palmas, Cantabria, Burgos, Ávila, Segovia, Santiago, Pamplona, Bizkaia (Barik) and La Rioja's metropolitan buses. Toledo, Valencia (EMT) and Lorca open without one too, but whether they ask for it before paying is not known.

**What Vialo does, and what stays yours**

| Vialo | Only you |
|---|---|
| Opens the operator's page and reads it: balance, trips, expiry | Sign in, and type your card number |
| Chooses the amount and presses "continue", after your yes | Press "pay", and pay at the bank |
| Says what to do so that the money reaches the card | Save a bank card, turn on automatic top-ups, close the account |

- It never reads a bank page, a page that asks for a bank card, or what is typed in a sign-in form. Where the card needs an account, it reads nothing of a page that asks for a password: while you sign in, it only checks whether you are done. The program enforces this; it is not just an instruction to the AI.
- Nothing goes through a server of Vialo. If you use an AI, what it reads on your card goes to the company that runs that AI, like the rest of the chat. Long card numbers and ID numbers are shortened first.
- The window closes, and its data is deleted, as soon as your question is answered, when you say so, or after half an hour without use.

**Cards that only top up with NFC** (T-mobilitat, Madrid's card): Vialo can open the T-mobilitat account to see it, but you top up in the official app or in person. **Eight cards are left out** (Renfe's three passes, Metro de Sevilla, Buscyl, PassVigo, Sant Cugat and ten+ móvil), because their terms or their rules for robots keep programs like this one out; Vialo gives you the page instead.

### Which cards open

`vialo open <id>` to see it, `vialo top-up <id>` to top it up. Madrid's card, and those of Ceuta and Melilla, have no web page for either: Madrid's is topped up with an NFC phone in its official app or in person, the other two in person.

| | See it and top it up | Only see it | Only top it up |
|---|---|---|---|
| Andalucía | `cordoba-aucorsa`, `cordoba-san-sebastian-bono-virtual`, `fuengirola-tarjeta-ciudadana`, `huelva-emtusa`, `malaga-metro`, `sevilla-tussam` | none | `costa-del-sol-avanza`, `marbella-avanza` |
| Aragón | `therpasa-abono-virtual` | `zaragoza-tarjeta-ciudadana` | `fraga-urbano`, `zaragoza-lazo` |
| Asturias | `asturias-conecta`, `gijon-tarjeta-ciudadana` | none | none |
| Canarias | `las-palmas-bonoguagua`, `tenerife-ten-mas` | none | `gran-canaria-autgc` |
| Cantabria | `cantabria-titc` | none | none |
| Castilla y León | `burgos-bonobur`, `salamanca-de-transportes`, `valladolid-auvasa` | none | `avila-avanza`, `segovia-avanza` |
| Castilla-La Mancha | `talavera-urbanos` | none | `toledo-unauto` |
| Cataluña | `sabadell-t-sabadell` | `barcelona-amb-t-metropolitana`, `barcelona-t-mobilitat`, `girona-atm`, `lleida-atm` | `cambrils-t-bus` |
| Ceuta | none | none | none |
| Comunidad de Madrid | none | none | none |
| Comunitat Valenciana | `alicante-tam-mobilis`, `valencia-emt`, `valencia-metrovalencia-tuin` | `alicante-tram-fgv` | none |
| Extremadura | `caceres-vectalia` | none | none |
| Galicia | `galicia-mobt`, `santiago-stela` | none | none |
| Illes Balears | `mallorca-tib` | none | none |
| La Rioja | `larioja-metropolitano`, `logrono-bonobus` | none | none |
| Melilla | none | none | none |
| Navarra | `pamplona-tuc` | none | none |
| País Vasco | `bizkaia-barik`, `gipuzkoa-mugi` | none | none |
| Región de Murcia | `murcia-interbus-bono-digital` | none | `lorca-limusa` |
| **Coaches between cities** | `samar-bono-virtual`, `jimenez-dorado-bono-virtual`, `cevesa-bono-virtual`, `linecar-bono-virtual`, `basebus-bono-virtual`, `movelia-bonos`, `interbus-bonos-navarra-toledo`, `la-union-burundesa-bono-virtual`, `monbus-bonos`, `terres-ebre-hife-bono-virtual` | none | `jimenez-movilidad-abonos`, `avanza-bono-madrid-segovia` |

**This is new: nobody has paid for a real top-up with it yet.** Check the card and the amount before you pay. What was checked, last on 2 January 2027:

- **Real pages:** 48 of the 52 top-up pages opened in Vialo as far as the card number or the sign-in. The other four (Salamanca, Cáceres, Costa del Sol and Avanza's Madrid–Segovia pass) turn automated readers away, so they are not checked.
- **Whole top-ups:** tried with Claude for cards of every community where Vialo can top up, but on an invented operator and an invented bank.
- **Behind the sign-in:** one rider has signed in with a real card (T-mobilitat) and got the end date of the pass. For every other account, only invented pages with the words of that site were tried.

How it works, and its limits: [docs/cards.md](docs/cards.md).

## Where it works today

Cards work all over Spain; stops and journeys follow, one community at a time. Today:

| What | Where |
|---|---|
| **Manage your card** (on your computer): see it, top it up | **58 cards**: 46 to see what is on them, 52 to top up. [Which ones](#which-cards-open) |
| **Know your card**: how it is topped up, the official page, and what to do after paying | **All of Spain**: 149 cards, from every autonomous community, Ceuta and Melilla, and the train and coach passes between cities. Some smaller towns are still missing (for example Écija, Tomelloso and Villena); Vialo then says that it does not know the card |
| **Stops, departures, journeys, alerts and disruption checks** | **Catalonia** and the **Community of Madrid** (no Metro de Madrid times: its timetable is not published) |
| **Live times** | Rodalies and Cercanías trains, and AMB buses in the Barcelona area. The rest, including Barcelona's metro and city buses (TMB) and FGC, by timetable; every answer says which |
| **Prices and the cheapest pass** | The Barcelona integrated fare area |
| **Coming next** | Renfe's trains across Spain and the buses of Castilla y León, in development, not available yet |

Ask for a journey anywhere else and Vialo says which areas it covers, instead of making up a timetable. Details per operator: [In two minutes](#in-two-minutes-what-is-live-what-is-not).

## Use it in Claude

This one needs no install: ask about any card and about getting around, also from your phone. It cannot open your card; for that, see [Manage your card](#manage-your-card). It runs at `https://mcp.vialoo.es/mcp`, free, with no account.

1. Open [claude.ai/customize/connectors](https://claude.ai/customize/connectors) (in the Claude app: **Customize → Connectors**).
2. Click **+ Add**, then **Add custom connector**.
3. Paste `https://mcp.vialoo.es/mcp` and click **Continue**. Check the name (for example `Vialo`), choose **No sign-in**, and click **Add**.
4. In a chat, click **+** (bottom left) → **Connectors**, and turn Vialo on.

It then works in Claude on the web, on the computer and in the phone apps. The free plan allows one custom connector; on Team and Enterprise plans, an owner adds it in **Organization settings → Connectors → Add → Custom → Web**, and members then click **Connect**. Other MCP assistants can use the same address (Streamable HTTP). The public server is a small free deployment with a request limit and no guarantee of availability; to run your own, see [Quick start](#quick-start).

## Two kinds of card

| | See what is on it | Top it up |
|---|---|---|
| **Topped up online, without NFC** (Salamanca, Sevilla, Bilbao, Córdoba and many more) | On the operator's website, signed in or with the card number, where it offers that | On the operator's page. Then there is often a step that puts the money on the card: hold it to the reader on the bus or, for a few such as Bilbao's Barik, use a machine, a shop or an NFC phone |
| **NFC cards** (T-mobilitat in Barcelona, Madrid's public transport card and a few others) | On the operator's website, where it has accounts | Only in the official app with an NFC phone, or in person |

About half of the 149 cards are topped up only in person, and a few only in the operator's app; the answer says so.

The steps come from public pages read in December 2026 and, for 106 of the 149 cards, again on 2 January 2027, when the fares of the new year had started: the operator's own where it could be opened, otherwise the council, the press or search results. Each answer says what is not confirmed. A wrong or outdated step? [Tell us](docs/cards.md#correcting-or-adding-a-card).

## Privacy

Vialo on your computer has no server: see [Manage your card](#manage-your-card). For the public address `mcp.vialoo.es`:

- No account with Vialo, and no sign-in to use it.
- Your location is used only when you share it, for that one question, and never stored.
- Vialo never asks for, sees or stores passwords, card numbers or payments.
- The server logs which tool ran and how long it took, never what you asked. When a client sends too many requests, the log also keeps its address. Like any website, its host also sees the address a request comes from (for Claude, Anthropic's).

## About

- **What it is:** a free, non-commercial, MIT-licensed project. Being non-commercial does not by itself grant any right to the publishers' data: each source stays under its own terms ([Data sources and attribution](#data-sources-and-attribution)).
- **What it is not:** an official product of ATM, TMB, Renfe, FGC, AMB, CRTM, EMT or any other transport provider. None of them endorses it.

The rest of this page is for developers and contributors. The npm package, the command and the MCP server name are `transit-mcp`, and its environment variables start with `TRANSIT_MCP_`; these technical names are unchanged.

## In two minutes: what is live, what is not

What your own server gets. In every region the rule is the same: a time is called live only when an official open feed says so and passes the freshness and matching checks.

### Catalonia

| Operator | What you get | Without credentials |
|---|---|---|
| **Rodalies de Catalunya (Renfe)** | Verified live trip updates (delays, cancellations, skipped stops) and alerts | Live |
| **FGC** | Verified live trip updates and alerts | Live |
| **AMB metropolitan buses** | Verified live trip updates. Alerts are live only while the feed is fresh; it was found stale when checked on 2026-12-12 and 2026-12-13, and stale alerts are reported as not current | Live |
| **TMB metro and bus** | Live **stop-level** arrivals and metro alerts with **your own free TMB key**. Journey planning on TMB stays scheduled-only (TMB publishes no trip-level real-time). TMB **bus alerts are not trusted as live**: when measured, they matched fewer than the 90% of references required | Scheduled only |
| **TRAM (Trambaix, Trambesòs)** | **Not integrated.** A documented API exists but has not been verified ([docs/tram-access-request.md](docs/tram-access-request.md)) | Scheduled only |
| **Every other operator in the timetable** (Sagalés, Alsina Graells, Teisa, Plana, the urban networks of Lleida, Girona, Tarragona, Reus and others) | Timetables only; no open real-time source was found | Scheduled only |

"Verified" means checked against real responses on 2026-12-11 (Renfe, FGC) and 2026-12-12 (AMB, TMB). Publishers can change their feeds after that; each answer reports what it actually received.

The public endpoint has less: FGC's live feed is switched off there until its reuse terms are settled, and it has no TMB key, so FGC and TMB are scheduled-only.

### Community of Madrid

| Operator | What you get | Without credentials |
|---|---|---|
| **Cercanías Madrid (Renfe)** | Live trip updates (delays, cancellations) and alerts | Live |
| **EMT Madrid buses** | Live service alerts. Times are nominal, because EMT runs by frequency. An adapter for stop arrivals exists but is unverified: it needs your own MobilityLabs credentials and is never shown as live | Alerts live, times scheduled |
| **CRTM interurban and town buses, Metro Ligero, Tranvía de Parla** | Timetables only; no open real-time or alert source was found | Scheduled only |
| **Metro de Madrid** | **No departures or journeys**: CRTM's Metro timetable expired on 2026-05-27 and has not been republished. Stations and entrances, with static step-free data, are listed | None |

### Castilla y León (your own server only)

`TRANSIT_MCP_REGION=castilla-y-leon`. It is in `main` but not on the public endpoint yet.

| Operator | What you get | Without credentials |
|---|---|---|
| **Valladolid city buses (AUVASA)** | Live arrivals and alerts on departure boards; journeys use the timetable | Live |
| **Cercanías León (Renfe)** | Live trip updates and alerts | Live |
| **Salamanca, Ávila and Soria city buses; Viagón, Autos Álvarez and Ancebus coaches** | Timetables only. When last checked, all but Salamanca's had dates only until 2026-12-31: until their publishers renew them, Vialo says that the timetable has ended | Scheduled only |

What is missing and why (Burgos, León, Segovia…): [docs/castilla-y-leon.md](docs/castilla-y-leon.md).

### Rest of Spain (in development)

On the branch `feat/spain`, not in `main`: Renfe's long-distance, regional and Cercanías trains in the whole country, with live delays, cancellations and positions. See [All of Spain](#all-of-spain).

Also important:

- **Fares cover only the Barcelona integrated system (`STI_Barcelona`).** Anywhere else, including Girona, Lleida, Camp de Tarragona and Madrid, the fare is reported as unknown, never guessed.
- **Disruption re-planning uses live trip updates only.** It does not route around alerts: an alternative can use a line an alert names, and the answer then says so.
- **Journeys that combine several operators are experimental**, and every such answer says so.
- **Walking times are straight-line estimates** (distance × 1.3 at 1.2 m/s) unless the operator publishes a transfer time. They are not street-routed.
- **Location comes from the MCP host, not from the server.** The server has no access to your device. Coordinates are used only when the host passes them with `location_consent: true` for that request, and are never stored.

## Honesty contract

These rules are enforced in code and by tests:

- No arrival time, delay or fare is ever invented. A missing value is reported as missing, with the reason.
- Every real-time answer is labelled `live`, `scheduled-only` or `no-data`. Scheduled times are never presented as live. Times the server interpolated between timetable points are labelled as estimates.
- Every real-time value carries provenance: operator, feed, when it was fetched, and the feed's own timestamp and age.
- Journeys report confidence **per leg**, never as one blended number.
- A trip with no live update counts as "no live information", not as "on time".
- An ambiguous stop or place name returns candidates; the server never picks one silently.

## Coverage across Catalonia

Measured against the **947 municipalities** of the official boundaries of the Institut Cartogràfic i Geològic de Catalunya (ICGC), with the timetable store `90687bd97997` (ATM and Renfe downloads of 2026-12-11, ingested 2026-12-12) and a 7-day service window from 2026-12-12. `npm run coverage:geo -- --check` reproduces it from that store file and the ICGC boundary file. The service window starts on the ingest day. Re-ingesting the same downloads on another day keeps the store id but shifts the window, so the per-operator counts change. On 2026-12-14 the totals were unchanged. Full report by province, comarca and municipality: [docs/coverage/catalonia-coverage.md](docs/coverage/catalonia-coverage.md) (machine-readable: [catalonia-municipalities.json](docs/coverage/catalonia-municipalities.json)). Sources checked and not used: [docs/coverage/sources-audit.md](docs/coverage/sources-audit.md).

Each municipality falls into one or more of these categories:

- **Timetable coverage:** at least one stop in it has scheduled service in the window. Says nothing about how often.
- **Live arrival coverage:** at least one of its stops is served by an operator with live trip updates (Rodalies, FGC, AMB), or by TMB stop-level arrivals (only with your TMB key).
- **Live disruption coverage:** at least one of its stops is served by an operator with a live or partly live alert feed.
- **Fare coverage:** at least one of its stops is in a zone of the Barcelona integrated fare system.
- **No usable data:** none of the above.

| | Municipalities | Timetable | Live arrivals | Disruption alerts | Fares | No usable data |
|---|---:|---:|---:|---:|---:|---:|
| **Catalonia** | **947** | **919 (97.0%)** | **194** | **203** | **340** | **28** |
| Barcelona province | 311 | 308 | 103 | 105 | 296 | 3 |
| Girona province | 221 | 212 | 29 | 29 | 26 | 9 |
| Lleida province | 231 | 226 | 27 | 29 | 14 | 5 |
| Tarragona province | 184 | 173 | 35 | 40 | 4 | 11 |

So: timetables reach almost every municipality, but **live data reaches about one in five** (mainly where Rodalies, FGC or AMB run), and **fares about one in three**, almost all in the province of Barcelona. Several whole comarques have timetables but no live data at all (for example Alt Urgell, Pallars Sobirà, Pla de l'Estany, Baix Empordà, Garrotxa, Berguedà, Solsonès, Val d'Aran). On the public server, where FGC's live feed is off, live arrivals reach 168 municipalities, not 194.

**The 28 municipalities with no usable data:** Mont-ral (Alt Camp); la Vajol, Sant Mori (Alt Empordà); Orpí, Rubió (Anoia); Capafonts, l'Albiol, la Febró (Baix Camp); Fontanilles, Gualta (Baix Empordà); Guils de Cerdanya, Meranges, Urús (Cerdanya); Blancafort, Forès, Pontils, Senan, Vallclara (Conca de Barberà); Sales de Llierca (Garrotxa); Cabanabona, la Baronia de Rialb, Tiurana (Noguera); Santa Cecília de Voltregà (Osona); els Guiamets, la Torre de Fontaubella (Priorat); Susqueda (Selva); Arres, Naut Aran (Val d'Aran). Naut Aran has stops on seasonal routes, but none with service in the December window; the other 27 have no stop in the timetable. The one other Catalonia-wide timetable checked (the Generalitat's interurban GTFS) has no stop with service in any of them.

This is not "complete coverage of Catalonia": it is timetable data (at least one stop with service in the window) in 919 of 947 municipalities, with live data and fares in a much smaller part.

## Madrid

The Community of Madrid is Vialo's second region. The public endpoint serves it together with Catalonia: one MCP, which works out from the question which of the two the rider means and asks only when a name exists in both ("Plaza de España"). On your own server, `TRANSIT_MCP_REGION=madrid` serves it alone and `TRANSIT_MCP_REGIONS=catalonia,madrid` serves both ([docs/multi-region.md](docs/multi-region.md)).

It is built from CRTM, EMT Madrid and Renfe open data. What each network gives is in [the table above](#community-of-madrid). Also:

- 174 of the 179 municipalities have at least one stop with a timetable (measured on 2026-12-17).
- Planned journeys list the published alerts that affect them. Alerts dated for other days and lift or escalator notices are listed apart, never dropped.
- **No disruption source** exists for CRTM buses, Metro Ligero and Metro de Madrid: answers say unknown, never "no disruption".
- **Not available:** fares, Metro de Madrid departures and journeys, EMT live arrivals, EMT Fuenlabrada (licence unresolved), BiciMAD.

The ingest needs one extra step for Madrid, the Metro stations file (`TRANSIT_MCP_MADRID_METRO_STATIONS_PATH`, [Configuration](#configuration)). Sources, licences and limitations: [docs/madrid.md](docs/madrid.md). What was checked before it went on the public endpoint, and what is missing: [docs/madrid-readiness.md](docs/madrid-readiness.md).

## All of Spain

The plan is one server for the whole country, not one per city. On the branch [`feat/spain`](https://github.com/anasmidoul/vialo/tree/feat/spain), a region called `spain` joins Catalonia, Madrid and Renfe's national network in one store. It is under test and changes often. State on 2026-12-25:

| What | Timetable | Live |
|---|---|---|
| **Renfe long distance and regional** (AVE, Avlo, Avant, Alvia, Euromed, Intercity, MD, Regional) | Yes | Delays, cancellations and train positions |
| **Renfe Cercanías**, every network (Asturias, Bilbao, Cádiz, Málaga, Murcia/Alicante, San Sebastián, Santander, Sevilla, València, Zaragoza…) | Yes | Delays, cancellations, positions, and alerts where Renfe publishes them |
| **ALSA** coaches | Yes, with a free key of the National Access Point (NAP) | No open source |
| **OUIGO** | Not at the moment: the file in the NAP expired on 2026-12-12 | No open source |
| **iryo** | No official open data | No |
| **Prices and seats** | No official open data; Vialo says so and gives no price | No |

It also adds a tool, `train_status`: where a Renfe train is, how late it is running, and which trains are delayed or cancelled now. Design, stages and measurements: [docs/spain.md](https://github.com/anasmidoul/vialo/blob/feat/spain/docs/spain.md) and the [operator by operator matrix](https://github.com/anasmidoul/vialo/blob/feat/spain/docs/coverage-matrix.md), both on that branch.

City and regional networks outside Catalonia and Madrid (València, Sevilla, Bilbao, Zaragoza and the rest) are **not** started. What decides the order is open data: a region needs an official timetable whose licence allows reuse. A region is configuration, not a fork: [docs/adding-a-region.md](docs/adding-a-region.md) explains how to add one, and [contributions](CONTRIBUTING.md) are welcome.

<a name="the-ten-tools"></a><!-- www.vialoo.es links here by this name -->

## The tools

| Tool | Answers |
|---|---|
| `coverage_report` | What can you tell me, and how reliable is it? |
| `resolve_stop` | Which stop is "324" / "Plaça Catalunya" / `FGC_PC`? |
| `lines_at_stop` | Which lines stop here? |
| `stop_board` | When is the next bus or train here? (live / estimate / scheduled, per row) |
| `nearby` | What public transport is closest to me? (requires `location_consent`) |
| `service_alerts` | Is there a disruption at this stop or near me? |
| `plan_journey` | How do I get to X? Alternatives with time, transfers and fare. |
| `check_journey_disruptions` | Is my journey affected right now, and what should I take instead? |
| `fare_quote` | How much is this journey on each title? |
| `recommend_fare_title` | Which title should I buy for my monthly travel? |
| `transport_card` | Where do I see my card's balance and top it up? (cards of every community of Spain) |

Arguments, result format and disruption statuses: [Tool reference](#tool-reference).

## Example prompts

These use Catalonia; each was run against the ingested data on 2026-12-30. Place names are often ambiguous ("Sants", "Girona" and "Lleida" each match several stops): the assistant then gets the candidates and should ask you which one you mean.

- "Find the next train from Sants to Sitges." — Rodalies R2, direct (31 min), with the fare of each title that covers it.
- "Find public transport options from Girona to Figueres." — a direct Rodalies train (29 min). Fare unknown: Girona is outside the Barcelona fare system. High-speed trains are missing here ([Known limitations](#known-limitations)).
- "How do I travel from Lleida to Tarragona?" — a Renfe train on the high-speed line (LAV) to Camp de Tarragona, then bus (96 min). Mostly scheduled-only; fare unknown.
- "How do I get from Lleida to Balaguer?" — FGC RL1 or bus. Scheduled-only unless the FGC train has a live update.
- "Compare the available routes and fares to Plaça de Catalunya." — alternatives with fares inside the Barcelona fare system (for example from Barcelona Sants: Rodalies R1, 4 min, with the fare of each title that covers it).
- "Show me the next arrivals at this stop." — a departure board labelled live, estimate or scheduled per row.
- "Are there disruptions affecting my journey?" — the planned itinerary checked against live data; one of five statuses.
- "How do I get to Plaça Catalunya from here?", "Find stops near these coordinates." — **these need a location**. The MCP host (your assistant app) must supply coordinates you have agreed to share, with `location_consent: true`; the server cannot read your location itself and refuses coordinates without consent.

To see full sessions through a real MCP client on your own ingested store, run `npx tsx scripts/mcp-transcripts.ts first-use` (a first conversation, live public feeds, no keys) or `… replay` (every tool, over the recorded feeds available in your checkout). Recorded transcripts are not shipped: they quote answers built from data whose redistribution terms are not established ([docs/data-licensing.md](docs/data-licensing.md)).

## Credentials

**None are required.** After `npm run ingest` (public mirrors, no key), static data works for every operator and live data for Rodalies, FGC and AMB (in Madrid: Cercanías and EMT alerts). Optional credentials are set by whoever runs the server, never by its users:

| Operator or source | Credential | What it changes |
|---|---|---|
| TMB | `TMB_APP_ID`, `TMB_APP_KEY` (free; register your own app at https://developer.tmb.cat) | Live TMB bus and metro arrivals at stops and live metro alerts. Bus alerts stay scheduled-only while their match rate is below 90% (re-checked on every fetch). Journey legs on TMB stay scheduled-only. TMB licenses reuse per registered application, so each deployment needs its own key ([docs/tmb-credentials.md](docs/tmb-credentials.md)). |
| TRAM | `TRAM_CLIENT_ID`, `TRAM_CLIENT_SECRET` (free; register yourself) | Only `npm run verify:tram` uses them. The server does not, and TRAM answers stay scheduled-only. |
| EMT Madrid | `EMT_EMAIL` + `EMT_PASSWORD`, or `EMT_CLIENT_ID` + `EMT_PASS_KEY` | Asks EMT for stop arrivals. Unverified, so never shown as live ([docs/emt-credentials.md](docs/emt-credentials.md)). |
| Spanish NAP | a free NAP key, only to download a GTFS zip yourself | Nothing by default. Point `TRANSIT_MCP_ATM_GTFS_PATH` / `TRANSIT_MCP_RENFE_GTFS_PATH` at a NAP download only if you prefer it to the public mirrors. |
| ATM real-time | `ATM_OPEN_DATA_TOKEN` | Nothing (reserved). The endpoint is undocumented, so it is reported as unverified. |

## Known limitations

- **Not all of Spain yet:** stops, journeys and live data only in Catalonia and the Community of Madrid, and no journeys between them. Only `transport_card` goes beyond them. For the rest of the country, use `feat/spain` or wait for it.
- **Metro de Madrid has no timetable**, so Madrid journeys never use it, and say so; the real best journey may be by Metro.
- **High-speed trains at Girona are missing.** The Catalan timetable has the AVE and Avant trains at Sants, Camp de Tarragona, Lleida and Figueres-Vilafant, but not at Girona. For Sants to Girona, Vialo offers a train of about 80 minutes when a high-speed one takes about 40; the journey answer says that these trains are missing.
- **Live coverage is partial** (see the tables above). Most intercity and urban bus operators outside the Barcelona area publish no open real-time data, so their answers are scheduled-only, and a disruption check on them returns `cannot-assess` or `partially-unknown`.
- **TRAM live data is not integrated.** TMB has no trip-level real-time; its bus alerts are not used as live.
- **Fares:** Barcelona integrated system only, 2026 prices. Also out of scope: non-integrated Renfe medium- and long-distance fares, FGC special lines (Montserrat), tourist passes, and the prices of the L9 Sud airport-station ticket (Bitllet Aeroport) and of the Aerobús, which are not in the official fare data. At the L9 Sud stations Aeroport T1/T2 the answer drops the titles not valid there (single ticket, T-Casual, T-Familiar, T-Grup) and warns that a Bitllet Aeroport is needed; Aerobús legs are reported as not integrated, never priced with integrated titles. For stops outside the priced zones the fare tables list only the T-Jove youth pass, which the server does not treat as evidence that any title is valid there.
- **Re-planning** does not avoid alerted lines or stops; it says when the alternative uses one.
- **Renfe publishes every Rodalies and Cercanías notice without a usable effect**, so journeys on a line with works notices are `partially-unknown` rather than `at-risk`.
- **Multi-operator journeys are experimental.** Walking is straight-line unless a transfer time is published.
- **Cancellations** have been observed for Renfe only; none were seen for FGC, and AMB cancellations have not been checked.
- **Timetables age.** Re-run `npm run ingest` regularly; answers carry the feed version so stale data is visible. When a published timetable has ended, has far less service than usual or lacks a holiday, departures and journeys usually say so.

## Not included, by design

- Selling tickets or taking payments. The public server opens nobody's account: it names the operator's own page and the steps; the rider signs in and pays there ([docs/cards.md](docs/cards.md)).
- Collecting credentials, reading cards or NFC.
- Background monitoring, polling or notifications. An MCP server answers when asked.
- Location tracking. A location is used for one request, only when the user explicitly shares it, and is never stored.

## Quick start

Only want to use it? You do not need any of this: [add the public server to Claude](#use-it-in-claude).

To run your own server:

Requirements: Node ≥ 22.14 (`.nvmrc` selects the latest Node 22; the full workflow was run on macOS with 22.14.0, 22.24.0, 24.22.1, 24.24.0 and 26.15.0), network access for the first ingest, about 600 MB of free disk space and about 300 MB of RAM during ingestion. No credentials are needed.

```bash
git clone <this repository's URL> vialo
cd vialo
nvm use               # optional: picks Node 22 from .nvmrc
npm ci                # installs exactly what package-lock.json pins
npm run ingest        # Catalonia: downloads the public ATM GTFS mirror + Renfe Cercanías GTFS and builds data/store
npm run build
npm start             # MCP server on stdio
```

Node 22.12 and 22.13 are **not** supported. The SQLite driver (`better-sqlite3` 13.2.0) needs Node-API 10, which Node 22 ships from 22.14.0; on older versions it crashes with a segmentation fault the first time it opens a database. npm only warns about this (`npm warn EBADENGINE … package: 'transit-mcp@0.2.0'`); it does not stop the install.

On any Node below 24.22.3 (so on every Node 22), `npm ci` also prints `npm warn EBADENGINE … package: 'gtfs-realtime-bindings@3.0.0', required: { node: '>=24.22.3' }`. This is upstream policy, not a code requirement. The package's 3.0.0 README says it requires Node 24.22.3 or later because of the November 2026 Node.js security releases, and recommends version 2.x on Node 22. The code in 3.0.0 is byte-identical to 2.2.0 (`engines: >=22`, same dependencies); only `engines`, the Dockerfile and the README changed (compared on 2026-12-12). The GTFS-Realtime decoding tests pass on every version listed above. Do not set `engine-strict=true`: with it, `npm ci` refuses this package on every Node 22 and on Node 24 below 24.22.3.

22.14 is the oldest Node that works, not a recommendation. For a deployment, run the latest patched release of your line: on 2026-12-09 Node.js published security releases 22.24.0, 24.24.0 and 26.15.0. The server makes outbound HTTPS requests to the operators' feeds, and several of those fixes concern TLS clients.

Use `npm ci`, not `npm install`. `npm install` resolves the same packages, but npm 10 (bundled with Node 22) rewrites some metadata in `package-lock.json`, which leaves a modified file in a fresh clone.

`npm run ingest` takes about 1 minute, peaks at about 300 MB RSS and leaves about 550 MB on disk: one store version (about 400 MB) plus the downloaded zips. Timings depend on your machine and connection, and the ingest prints its own peak RSS in its JSON summary. Each re-ingest that finds newer feeds adds a store version of about 400 MB (see `--prune` below).

`npm start` prints `[transit-mcp] ready (region catalonia)` on stderr, then waits for an MCP client on stdin; stop it with Ctrl-C. Run by hand it does nothing else: connect a client (below). When no `.env` exists, Node also prints `.env not found. Continuing without it.`, which is expected.

### Connect an MCP client

**Claude Code**, from the repository directory:

```bash
claude mcp add vialo -e TRANSIT_MCP_DATA_DIR="$PWD/data" -- node "$PWD/dist/src/index.js"
```

**Claude Desktop**: edit `~/Library/Application Support/Claude/claude_desktop_config.json` on macOS, then restart Claude Desktop:

```json
{
  "mcpServers": {
    "vialo": {
      "command": "node",
      "args": ["/absolute/path/to/vialo/dist/src/index.js"],
      "env": { "TRANSIT_MCP_DATA_DIR": "/absolute/path/to/vialo/data" }
    }
  }
}
```

Use absolute paths. If Node comes from nvm, GUI clients usually do not see nvm's `PATH`, so set `"command"` to the absolute path printed by `which node` (for example `~/.nvm/versions/node/v22.x.y/bin/node`, written out in full). Without it the client may start an older system Node, or none.

The server starts with no credentials and with no ingested data. It then answers honestly about what it cannot do.

Static data changes daily. Re-run `npm run ingest`: a new store version is built next to the old one and switched in atomically, and a running server picks it up on its next call. Add `-- --prune` to keep only the last two versions.

### Remote server (Streamable HTTP)

Vialo can also run as a remote MCP server, so that people can add it to Claude as a **custom connector** by pasting a URL instead of installing anything. The tools and the answers are the same; only the transport differs.

```bash
npm run build
npm run start:http                 # MCP at http://127.0.0.1:3000/mcp, health at /health
docker compose up --build          # same, in a container with a persistent volume (builds the store on first start)
docker compose -f deploy/compose.yml --env-file deploy/.env up -d --build   # public: Vialo + Caddy (automatic HTTPS)
```

The project runs one at `https://mcp.vialoo.es/mcp`, with Catalonia and Madrid and no guarantee of availability: a small free deployment with a request limit per address. To run your own and reach it from Claude you need a public HTTPS host on port 443: Claude connects from Anthropic's cloud, not from your computer. Deployment, configuration (`TRANSIT_MCP_HTTP_*`), security, data refresh, health checks and the Claude connector steps are in [docs/remote-mcp.md](docs/remote-mcp.md). Access is anonymous, with limits per session, per address and server-wide that are sized for Claude's shared infrastructure, or uses an optional static bearer token. OAuth is not implemented.

## Configuration

See [.env.example](.env.example) (`cp -n .env.example .env` to start one; `.env` is git-ignored). No variable is required: with none set, the server reads `./data` for region `catalonia` and fetches the public live feeds. `npm start`, `npm run dev` and `npm run ingest` load a `.env` file from the current directory if one exists. Variables already set in the environment take precedence. When an MCP client starts the server with `node …/dist/src/index.js`, no `.env` is read: either put the variables in the client's `env` block, or add `--env-file-if-exists=/absolute/path/to/.env` before the script path in `args` so that keys stay out of the client config. TMB key setup and live verification (`npm run verify:tmb`) are described in [docs/tmb-credentials.md](docs/tmb-credentials.md). TRAM registration and verification (`npm run verify:tram`, needs `TRAM_CLIENT_ID`/`TRAM_CLIENT_SECRET`) are in [docs/tram-access-request.md](docs/tram-access-request.md).

| Variable | Default | Read by | Purpose |
|---|---|---|---|
| `TRANSIT_MCP_DATA_DIR` | `./data` (relative to the current directory) | server, ingest | Where downloads and store versions live. Give an absolute path when an MCP client starts the server. |
| `TRANSIT_MCP_REGION` | `catalonia` | server, ingest | Region configuration: `catalonia`, `madrid` ([docs/madrid.md](docs/madrid.md)) or `castilla-y-leon` ([docs/castilla-y-leon.md](docs/castilla-y-leon.md)). |
| `TRANSIT_MCP_REGIONS` | unset: `TRANSIT_MCP_REGION` alone | server, Vercel build | Several regions in one server, comma-separated, default first (e.g. `catalonia,madrid`): each tool call is answered by the region it names ([docs/multi-region.md](docs/multi-region.md)). The public endpoint sets `catalonia,madrid`. |
| `TRANSIT_MCP_MADRID_INTERURBANOS_GTFS_PATH`, `…_URBANOS_GTFS_PATH`, `…_METRO_LIGERO_GTFS_PATH`, `…_EMT_GTFS_PATH` | unset: CRTM and EMT downloads | ingest (Madrid) | Use local copies of the Madrid feeds. |
| `TRANSIT_MCP_MADRID_METRO_STATIONS_PATH` | unset | ingest (Madrid, required) | Folder of the Metro stations feed, generated with `npx tsx src/regions/madrid-metro-stations.ts <dir>` (the Vercel build does it itself). |
| `TRANSIT_MCP_{SALAMANCA,VALLADOLID,AVILA,SORIA,VIAGON,AUTOS_ALVAREZ,ANCEBUS}_GTFS_PATH` | unset: official download or its mirror | ingest (Castilla y León) | Use a local copy of that GTFS. |
| `EMT_EMAIL` + `EMT_PASSWORD`, or `EMT_CLIENT_ID` + `EMT_PASS_KEY`; optional `EMT_API_KEY` | unset: no EMT arrival calls | server (Madrid), `verify:emt` | **Secret.** EMT MobilityLabs credentials for stop arrivals; unverified, never shown as live ([docs/emt-credentials.md](docs/emt-credentials.md)). |
| `TMB_APP_ID`, `TMB_APP_KEY` | unset: TMB scheduled-only | server, `verify:tmb` | TMB live bus and metro arrivals and TMB service alerts. Register yourself (free) at https://developer.tmb.cat. |
| `TRANSIT_MCP_OFFLINE=1` | `0` | server, ingest | Never use the network. Real-time answers become `no-data` (reason `offline`) and show scheduled times; the ingest needs local feeds (`--offline --feed …`). |
| `TRANSIT_MCP_REALTIME_DISABLED_OPERATORS` | unset | server | Comma-separated operator ids (e.g. `fgc,amb`) whose live feeds are never fetched; their answers are scheduled-only with reason `disabled-on-server`. An unknown id is an error, so a typo cannot leave live data on. `<region>:<id>` names one region's operator (skipped when that region is not served); a bare id applies to every served region that has it. The Vercel deployment always adds `fgc` when Catalonia is served ([docs/vercel.md](docs/vercel.md)). |
| `TRANSIT_MCP_ATM_GTFS_PATH`, `TRANSIT_MCP_RENFE_GTFS_PATH` | unset: public mirrors | ingest | Use a local GTFS zip or directory, for example a NAP download (free key at nap.transportes.gob.es), instead of the public mirrors. |
| `TRAM_CLIENT_ID`, `TRAM_CLIENT_SECRET` | unset | `verify:tram` only | TRAM Open Data API check. The server does not read them. |
| `ATM_OPEN_DATA_TOKEN` | unset | nothing yet | Reserved. The ATM real-time endpoint is undocumented, so it is reported as unverified. |
| `TRANSIT_MCP_RT_REPLAY_DIR`, `TRANSIT_MCP_NOW_EPOCH_MS` | unset | server (verification only) | Serve recorded GTFS-RT snapshots, labelled REPLAY, at a fixed clock. Used for the transcripts; never set them in a real deployment. |
| `TRANSIT_MCP_REQUIRE_STORE=1` | unset | `test:perf` | Make the perf guards fail instead of skipping when no real store exists. `npm run release:check` sets it itself. |

## Tool reference

### Inputs

Taken from the tools' zod schemas (`src/mcp/tools/*.ts`). Arguments not marked "required" are optional.

| Tool | Arguments |
|---|---|
| `coverage_report` | none |
| `resolve_stop` | `query` (required; string, 1–120 chars: stop code, name or id), `operator_id` (one of the region's operator ids, e.g. `tmb`, `amb`, `fgc`), `detail` (`brief` or `full`) |
| `lines_at_stop` | `stop_id` (required) |
| `stop_board` | `stop_id` (required), `window_minutes` (integer 5–240, default 60), `limit` (integer 1–50, default 20), `line` (that line and its lettered variants: `L9` also takes L9N and L9S; never another number), `towards` (only trips that stop later at that stop id or name), `prefer` (`next`, or `live` when the rider asks for the next one in real time), `language` (summary in `en`, `es` or `ca`), `detail` (`brief` or `full`) |
| `nearby` | `lat`, `lon`, `location_consent` (all required), `radius_m` (integer 50–2000, default 500), `limit` (integer 1–20, default 10) |
| `service_alerts` | either `stop_id`, or `lat` + `lon` + `location_consent`; `radius_m` (integer 50–2000, default 800, area queries only) |
| `plan_journey` | for each of `from` and `to`, one of `*_stop_id`, `*_query` (place or stop name) or `*_lat` + `*_lon`; `location_consent`; `date` (YYYY-MM-DD, a real calendar date, default today); `time` (HH:MM departure, minutes 00–59, default now; 24:00–47:59 means after midnight on the same service day, as in timetables); `apply_realtime` (boolean, default true); `rider_categories` (string array); `max_alternatives` (integer 1–5, default 3) |
| `check_journey_disruptions` | either `itinerary` (an itinerary returned by `plan_journey`, passed unchanged, 1–20 legs) or `from_*` / `to_*` with `date` and `time` as in `plan_journey`; `location_consent`, `rider_categories` |
| `fare_quote` | `from_stop_id`, `to_stop_id` (both required), `route_id`, `rider_categories` |
| `recommend_fare_title` | `trips_per_month` (required; integer 1–400), `zones` (integer ≥ 1) or `from_stop_id` + `to_stop_id`, `travel_days_per_month` (integer 1–31), `rider_categories` |
| `transport_card` | `card` (required; string, 1–120 chars: city, operator or card name, or an id from an earlier answer; never a card number) |

- **Region.** A server with several regions adds an optional `region` to every tool except `transport_card`, which answers for the whole country. Without it, the stop id, the point or the place names say which region answers.
- **Location.** Coordinates are used only with `location_consent: true`, meaning the user explicitly shared that location for this request. This applies to `nearby`, `service_alerts`, `plan_journey` and `check_journey_disruptions` (for an `itinerary`, its coordinates are reused only with consent). A location is used once and never stored or logged. Coordinates are never sent to any operator. When TMB keys are configured, `nearby` asks TMB's API for arrivals at the TMB stops it found, so TMB receives those stop codes (which reveal roughly where the user is).
- **Dates, times and itineraries are validated, never normalized.** An impossible date (2026-02-30, month 13), a time with minutes ≥ 60 or hours ≥ 48, or a date not in YYYY-MM-DD form is rejected with `bad-date` or `bad-time`; it is never moved to another day or time. A supplied `itinerary` is checked too: each leg's service date must be a real date, its scheduled times must be the timetable's for that trip and stops, and its times must agree with each other (`bad-itinerary`). `date` or `time` sent beside an `itinerary` is rejected (`bad-input`), because the itinerary carries its own. Other conflicting arguments are rejected with `bad-input` too, never resolved silently: more than one of `*_stop_id`, `*_query` and `*_lat`/`*_lon` for the same side, `zones` together with stop ids in `recommend_fare_title`, and `stop_id` together with coordinates in `service_alerts`.
- **Rider categories.** Pass `rider_categories` only after the user has confirmed them. Omit it if you have not asked, since categories are never inferred. `[]` means none apply.

### Results

Every tool returns one text block (a short rider-facing summary, then every other field as compact JSON) and the same object as MCP `structuredContent` (`summary` plus tool-specific fields). `stop_board` and `resolve_stop` end their text with a credits line instead of the JSON, unless `detail` is `full`. All tools are annotated read-only; those that may fetch live feeds are marked open-world. Answers that involve real-time data carry a coverage label, overall and per operator (`live`, `scheduled-only` or `no-data`, with a reason). They also carry provenance: the real-time source, fetch time and feed timestamp, plus the static store version. On the stop tools these are `coverage`, `perOperator`, `realtimeProvenance` and `staticProvenance`. There are two conventions. The journey and fare tools (`plan_journey`, `check_journey_disruptions`, `fare_quote`, `recommend_fare_title`) report a problem they detect themselves (an unknown stop, an ambiguous place, an invalid date, time or itinerary, conflicting arguments) by setting `isError` and carrying `error.code` and `error.message` in `structuredContent`. The stop tools (`resolve_stop`, `lines_at_stop`, `stop_board`, `nearby`, `service_alerts`) answer with a `status` field instead and do not set `isError`: `resolved`, `ambiguous` or `not-found` for `resolve_stop`; `ok` or `not-found` for a stop; `location-permission-required`, `invalid-location` or `out-of-region` for a location they cannot use. `transport_card` answers the same way, as text without JSON: `choose` for a rider's words (the cards that may be theirs, also when there is only one), `found` for the id of a card (its pages and steps) or `not-found`. Every tool except `coverage_report` and `transport_card` sets `isError` with code `no-static-data` when nothing has been ingested, and so does any tool given conflicting arguments (`bad-input`). Arguments that do not match a tool's input schema (a missing required field, a wrong type, a number out of range) are rejected by the MCP SDK before the tool runs: the client gets `isError` with a plain-text message starting `MCP error -32602: Input validation error`, and no `structuredContent`.

### Disruption statuses

`check_journey_disruptions` returns one status. It is decided only from live data that applies to this journey.

| Status | When |
|---|---|
| `disrupted` | Live trip data shows a canceled leg, a skipped stop or a missed connection. |
| `at-risk` | A connection is endangered, a leg runs **5 minutes or more** late, or a live operator alert with a known disruptive effect (no service, reduced service, significant delays, detour, modified service, stop moved) names a line, stop or train of the journey. |
| `cannot-assess` | Nothing above, no leg has live data, and no alert on the journey applies. |
| `partially-unknown` | Nothing above, but some legs have no live data, an operator's alerts could not be checked, or an alert on the journey publishes no usable effect (`UNKNOWN_EFFECT`, `OTHER_EFFECT` or none). |
| `no-disruption-found` | Every leg is live-verified and nothing above applies. |

`disrupted` and `at-risk` trigger a re-plan with the live data, ranked on time and fare.

- **Re-planning uses live trip updates only.** Alert-aware re-planning is not implemented. The alternative is chosen without looking at alerts, so it can use a line or stop that an alert names. The answer then says so and lists the alert again under the alternative.
- **Alert text.** Each alert shows the operator's header as published, followed by its description when the description adds something. A description that repeats the header is dropped, and one that starts with the header keeps only the rest. In the text answer a description longer than 600 characters is cut at a word, with a visible "description shortened" marker; the full text is always in `alerts[].description`. `stop_board` and `service_alerts` quote alerts the same way, as "header — description", cut past 400 characters with a "shortened here" marker after the quote; the full text is in each alert's `header` and `description` fields. Whitespace is collapsed and HTML entities decoded.
- **Stop-only alerts apply to every service at that stop.** An alert that names a stop but no line or train is matched to every journey that boards, alights or changes there (or at a platform of that station); a stop the journey only passes through is not matched. `stop_board` and `service_alerts` list it at that stop for every line. Example: a detour notice that names a stop but no line makes every journey from that stop `at-risk`, even when its description lists only some of the lines there as diverted. Read the description.
- **TMB.** TMB publishes no trip-level real-time data, so TMB metro and bus legs are always scheduled-only in a journey check: TMB delays and connections are not assessed. With TMB keys, metro and bus alerts are each used as live only when that fetch matches at least 90% of their references to the timetable, checked again on every fetch. On 2026-12-12 and 2026-12-13 metro alerts passed that check and bus alerts did not (the counts are maintainer-only, see [docs/data-licensing.md](docs/data-licensing.md)). So in practice a TMB bus leg's alerts are reported as not checked. Without keys, TMB alerts cannot be checked, and the answer says so.
- **The 5-minute threshold** (`SIGNIFICANT_DELAY_SECONDS` in `src/disruption/check.ts`) is a product choice. No feed or standard sets it. A smaller delay is still shown on its leg, and it still endangers a connection when the live gap becomes shorter than the time needed to change. It does not trigger a re-plan on its own. The value matches the re-plan's ranking, which treats arrivals within 5 minutes of the earliest as equal and then picks the cheapest. A smaller delay could therefore never make a faster alternative the recommendation. Early running never counts.
- **Alerts with no usable effect** are listed with their full text and marked "may be disruptive, read the text". They never make a journey `at-risk` on their own, and while one applies to the journey's line, stop or train, the answer never says "No disruption found". Renfe publishes every Rodalies notice this way. On 2026-12-11 all 61 notices had `UNKNOWN_EFFECT` and no end date. The line interruptions named lines only, never stops or sections. So real interruptions such as works closing part of a line show as `partially-unknown`, on every journey on that line. Where the timetable already reflects the closure, the planner routes around it. Renfe cancellations come from its trip updates as `CANCELED` trips, which give `disrupted`.

### Walking and transfer times

Walking times come from two sources, and each journey answer says which one each walk uses:

- **Published transfer times.** The operator's minimum transfer times (GTFS `transfers.txt`, `min_transfer_time`) always take precedence. A station's time also applies to each of its platforms. Generated estimates never shorten a published time. In the ATM data, all 192 published directed pairs (the 118 rows between two different stops, plus 74 pairs from FGC stations expanded to their platforms) are kept exactly. These walks have `durationSource: "published"`.
- **Estimates.** Any other walk (stops within 400 m, access and egress walks, station to platform) is the straight-line distance × 1.3 at 1.2 m/s. It is **not** a street-routed walking direction: it ignores streets, stairs, lifts and closed passages. These walks have `durationSource: "estimated"`, and the summary says "estimated from straight-line distance, not street-routed".

A change of train without a walk needs at least 2 minutes (`minTransferSeconds`). A walk shorter than 30 seconds is shown as "under 1 min", never "0 min".

## Architecture

```
src/config, src/regions   region configuration (feeds, operators, fare semantics, planner settings); cards.ts: the transport cards of Spain
src/store                 streaming GTFS → SQLite ingestion; StaticStore queries (R*Tree, FTS, connections)
src/fares                 generic GTFS-Fares v2 engine + title recommendation
src/realtime              operator adapters → one normalized model; entity resolution; coverage
src/journey               JourneyPlanner interface; in-process Connection Scan Algorithm router; assessment; fare-aware comparison
src/disruption            on-demand journey disruption check and replanning
src/stops                 stop resolution, stop boards, nearby, alerts
src/mcp                   MCP tools (thin) over the modules above
src/remote                Streamable HTTP server (src/http.ts): sessions, limits, health, scheduled refresh
```

Decisions and details: [ADR 0001 — stack](docs/adr/0001-stack.md), [ADR 0002 — journey planner](docs/adr/0002-journey-planner.md), [fare interpretation](docs/fares.md), [entity resolution](docs/entity-resolution.md), [real-time sources](docs/realtime-sources.md), [stops](docs/stops.md), [adding a region](docs/adding-a-region.md), [several regions in one server](docs/multi-region.md), [Madrid](docs/madrid.md), [transport cards](docs/cards.md), [performance baselines](docs/perf-baselines.md), [release checklist](docs/release-checklist.md), [remote MCP](docs/remote-mcp.md).

## Data provenance and freshness

- The repository ships **no timetable data**. `npm run ingest` downloads the ATM aggregated GTFS (which carries the timetables of the integrated operators and the fare tables) and the Renfe Cercanías GTFS, and builds a local SQLite store. Each store version is a hash of its inputs.
- Every answer from the timetables carries **static provenance**: the store version and each feed's version and source last-modified date.
- Every live value carries **real-time provenance**: operator, feed, fetch time, the feed's own timestamp and its age. Stale feeds are labelled as not current, never as live. TMB publishes no data timestamp, so TMB answers state TMB's response time instead.
- Timetables change. Re-run `npm run ingest` (daily is reasonable); a running server switches to the new store on its next call.
- The coverage figures above are for store `90687bd97997` (downloads of 2026-12-11). Regenerate them for your own store with `npm run coverage:geo -- --fetch` (downloads the ICGC municipal boundaries once, CC BY 4.0).

## Testing

**Public checks** need only this repository and its declared dependencies: no network (after `npm ci`), no credentials, no ingested data.

```bash
npm run typecheck && npm run lint && npm test && npm run build
npm run test:evidence    # what CI runs: the suite plus strict checks (fails on any skipped test, or a missing
                         # or altered required capture listed in test/fixtures/evidence-manifest.json)
```

The suite is deterministic. Its only real data is a byte-for-byte subset of the Renfe Cercanías timetable and recorded Renfe GTFS-RT snapshots (CC BY 4.0); everything else is **synthetic**: an invented demo region, an invented fare network at real-system scale, and invented payloads in the FGC and TMB formats. Fixtures from ATM, FGC, TMB and AMB are not redistributed because their terms do not clearly allow it ([docs/data-licensing.md](docs/data-licensing.md)). What each fixture is and its licence: [test/fixtures/README.md](test/fixtures/README.md).

**Checks that need an ingested store** (`npm run ingest` first):

```bash
npm run test:perf        # performance guards on your store (skipped without one)
npm run release:check    # evidence + typecheck + lint + tests + build + perf on the real store (fails without one)
npm run smoke:live       # LIVE health check of the public Renfe/FGC/AMB feeds (network; not part of the suite)
npm run check:madrid-sources                # has CRTM republished Metro de Madrid's timetable? (network, no store needed)
npx tsx scripts/mcp-transcripts.ts replay   # every tool through a real MCP client, over recorded feeds
npm run coverage:geo -- --fetch             # regenerate docs/coverage/ for your store
```

**Checks with credentials:** `npm run verify:tmb` (your TMB key) and `npm run verify:tram` (your TRAM registration).

The maintainer also runs real-data checks that this repository cannot carry (ATM, FGC, TMB and AMB fixtures, real keyed captures, and recordings of a specific full store). They are not needed to build, test or run the server.

CI (`.github/workflows/ci.yml`) runs `npm ci`, typecheck, lint, `test:evidence` and build on ubuntu-latest with Node 22.14.0, 22, 24 and 26. The suite covers both transports: stdio, and Streamable HTTP through the official SDK client (every tool, sessions, limits, security, refresh under load). A separate job builds the Docker image and checks that its `/health` answers.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). In short: run the public checks above, add tests for behaviour changes, never weaken existing ones, never commit secrets or real keyed captures, and add a `NOTICE` entry for any new data source. Security reports: [SECURITY.md](SECURITY.md).

## Licence

The code is MIT (see [LICENSE](LICENSE)). The data is not: it stays under each publisher's terms. The only third-party rows or captures in this repository are the Renfe test fixtures, shared under CC BY 4.0 ([test/fixtures/README.md](test/fixtures/README.md)); what may be redistributed and why is recorded in [docs/data-licensing.md](docs/data-licensing.md).

## Data sources and attribution

The full terms, required wording and download dates are in [NOTICE](NOTICE). No publisher below endorses, sponsors or takes part in this project.

- **ATM aggregated GTFS (incl. fares)** — Consorci de l'Autoritat del Transport Metropolità de l'àrea de Barcelona (ATM), via the Spanish National Access Point. Fuente de los datos: MITRAMS, datos explotados. [Powered by MITRAMS](https://www.transportes.gob.es/). Also under the [ATM / T-mobilitat open-data conditions](https://t-mobilitat.cat/web/t-mobilitat/condicions-dades-obertes).
- **Renfe Cercanías** static and real-time data, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Origen de los datos: Renfe Operadora.
- **FGC** real-time data from [dadesobertes.fgc.cat](https://dadesobertes.fgc.cat), CC BY 4.0 according to the portal's dataset metadata. Font: FGC.
- **AMB** real-time bus data (GTFS-RT, [dataset page](https://www.amb.cat/en/web/area-metropolitana/dades-obertes/cataleg/detall/-/dataset/gtfs-real-time-bus-service/6332347/11692)), stated on the dataset page as "Autorització segons Llei 37/2007", with the [AMB open-data conditions](https://www.amb.cat/web/area-metropolitana/dades-obertes/condicions-d-us). Font: Àrea Metropolitana de Barcelona (AMB).
- **TMB** bus and metro arrivals and service alerts (only with your own key), under the [TMB developer terms](https://developer.tmb.cat/docs/terms-conditions). Font: TMB, cited with TMB's response time.
- **CRTM** (Madrid) timetables of interurban and town buses and Metro Ligero, and Metro stations, under CRTM's [open-data licence](https://www.crtm.es/licencia-de-uso/). Powered by CRTM (www.crtm.es) — datos explotados (procesados).
- **EMT Madrid** timetable and service alerts, under the [EMT terms of use](https://mobilitylabs.emtmadrid.es/sip/terms-of-use). Powered by EMT de Madrid (www.emtmadrid.es).
- **AUVASA** (Valladolid) timetable and live data, [CC BY 3.0 ES](https://creativecommons.org/licenses/by/3.0/es/). [Fuente: AUVASA](https://www.auvasa.es/empresa/datos-abiertos/).
- **Salamanca de Transportes, AvilaBus, Avanza Soria, Autocares Viagón, Autos Álvarez and Ancebus** (Castilla y León) timetables, via the Spanish National Access Point, under the [NAP licence](https://nap.transportes.gob.es/licencia-datos). Fuente de los datos: MITRAMS (Punto de Acceso Nacional de transporte multimodal), datos explotados (procesados). [Powered by MITRAMS](https://www.transportes.gob.es/).
- **Municipal boundaries** (coverage report only) — Font: Institut Cartogràfic i Geològic de Catalunya (ICGC), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).

Update dates are kept: the provenance of every answer built from these sources carries the feed version or timestamp.

**If you deploy this server for other people:** every answer but `transport_card`'s, which uses none of these sources, carries an `attribution` list with the credit lines of the sources behind it (every feed of the timetable store it was computed with, and each operator whose real-time feed it fetched), and the provenance of each answer built from data carries the update dates. Show those lines wherever your users see the answers. Also show the full wording from [NOTICE](NOTICE), including "Powered by MITRAMS" with its link to https://www.transportes.gob.es/, on a page your users can reach (for example an about page). TMB keys are issued per application: register your own. The FGC portal's licence metadata and FGC's legal notice disagree ([docs/data-licensing.md](docs/data-licensing.md)). Whether your use meets each publisher's terms is for you to check.
