# Fare engine (GTFS-Fares v2)

Code: `src/fares/` (engine, recommendation, explanation). Public tests: `test/fares/` and
`test/region-seam.test.ts`, on synthetic fare tables. The tests against the real ATM tables are
maintainer-only (`test/maintainer/fares/`): the ATM tables are not redistributed (docs/data-licensing.md).

## Principles

- **No invented fares.** Prices come only from `fare_products`. A leg whose stop has no fare area, or
  that matches no `fare_leg_rules` row, gets a `null` fare and a reason.
- **Eligibility is asked, not assumed.** `riderCategoryIds: null` means the rider has not been asked.
  Category products are then withheld and an eligibility question is returned. `[]` means the rider
  declared no category. ATM's `rider_categories` only carry an eligibility URL, so eligibility cannot
  be decided by machine.
- **Money.** Amounts are integer minor units of their currency ("cents"), parsed exactly from the
  decimal string without floats. The number of decimals comes from `Intl` per currency (EUR 2,
  JPY 0, KWD 3), at ingest and for display. A row with more decimals than its currency allows, a
  negative amount, or an invalid currency is rejected with an ingest warning — never rounded. Derived
  amounts (a tenth of a card, a 90-day pass per month) are exact fractions. They are rounded
  **half-up to cents only for display**. For example, T-Jove per month is 4550 × 30 / 90 = 1516.67
  cents, shown as €15.17.
- **Indexes are built once** in the `FareEngine` constructor: stop → areas, (from_area, to_area) →
  rules, zone count → rules, route → networks, and the transfer rules. A query never scans
  `stop_areas` (68,089 rows) or `fare_leg_rules` (23,478 rows). A test with a proxy spy checks this.
- **Not in GTFS-Fares v2:** how many journeys a title includes, how long it is valid, and whether it
  is personal. These are region configuration (`FareRegionConfig.products`), with each value cited
  from the operator's page.

## Interpretation switches (`FareRegionConfig.matching`)

Defaults follow a strict reading of the spec (`FARE_MATCHING_DEFAULTS`). Catalonia's values are set
in `src/regions/catalonia.ts`.

| Switch | Strict default | Catalonia |
|---|---|---|
| `emptyFieldSemantics` | `auto` | `wildcard` |
| `rulePriorityScope` | `global` | `product-name` |
| `joinRequiresSameStop` | `true` | `false` |
| `joinsRespectTransferWindow` | `false` | `true` |
| `singleTicketsPerVehicleLeg` | `false` | `true` |
| `legGroupZonesPattern` | `null` | `^Z(\d+)_` |
| `routeNetworkFallbacks` | `[]` | `ROD_51T…` → `STI_Barcelona` |
| `joinedLegZoneSpan` | `first-to-last` | `first-origin-max` |

### 1. Blank `network_id` (and blank areas)

The spec has two modes. With no `rule_priority` column, an empty field matches only networks or
areas that no rule names explicitly. With a `rule_priority` column, the spec says: *"If the
`rule_priority` field exists in the file, an empty `fare_leg_rules.network_id` indicates that the
route network of the leg does not affect the matching of this rule."* The same applies to
`from_area_id` and `to_area_id`. Source: gtfs.org Schedule reference, fare_leg_rules, revised
2026-11-26.

ATM's `fare_leg_rules.txt` **has** a `rule_priority` column. So "blank = any network" is the spec's
own reading, and it is not a departure from the spec.

`auto` detects the column: any rule with a non-null priority counts as the column being present.
Catalonia sets `wildcard` explicitly so the result never depends on that detection.

Evidence from tests:

- With `wildcard`, a metro leg keeps T-Casual (TC1).
- With `exclusive`, the same leg loses T-Casual and keeps only the `STI_Barcelona` products. That
  contradicts ATM's published conditions, since T-Casual is valid on metro.

### 2. `rule_priority` competition scope

The spec says the highest-priority matching rules are selected. It does not say whether rules with
unrelated products compete.

In the ATM data, `ROD_Z1`, `FGC_Z1` (priority 1) and `BUS_Z1` (priority 2) carry **only** the
multi-journey products: TC1, TF1, TG1, T79G1 and T79E1. They apply to station or municipal pairs
that straddle a zone border. For example, `ROD_78710` (zone 3C) → `ROD_78704` (zone 2C) matches
both of these:

- `ROD_Z1` TC1 at priority 1
- `Z2_MV` TC2, `Z2_AB` TU2, `Z2_BS` BS2 and the `TJOVE` T-Jove rules, all at priority 0

A global competition would leave only the `ROD_Z1` products. That would make T-Usual, the single
ticket and **T-Jove** invalid on that trip, which is clearly wrong for an all-zone pass.

Catalonia uses `product-name`: rules compete only within the same `fare_product_name`. The priority
then picks **which zone variant of a title** applies (TC1 instead of TC2) and leaves the other
titles alone.

**Uncertainty.** The data cannot tell whether ATM means T-Usual and single tickets to stay at 2
zones on these pairs. They stay 2-zone here because those are the only rules the data gives for
them. The `network` scope (competition only among rules with the same `network_id`) is also
available. Whenever a higher-priority rule suppresses others, the answer carries a note naming the
special rule, the products it replaced, and the fact that other titles keep their zone-based price
(so titles may be priced for different zone counts on that trip).

### 3. Area selection

A stop can belong to several areas: a tariff zone, a municipal area (`80018`…), a per-station area
(`ROD_n`/`FGC_n`) and the system-wide `TJOVE` area. The engine matches rules over **every** area
pair of the origin and destination. It never chooses one area per stop. This is correct because:

- **Normal journeys.** Rules exist only for the intended area pairs. Zone→zone pairs carry the
  `Zn_*` groups. Municipal→municipal pairs exist only as `BUS_Z1`. `TJOVE`→`TJOVE` carries only the
  T-Jove products. So `ABR_15.1` (areas 80018, 15) → `TMB_1.111` (zone 1) gives 3 zones. Tests:
  `TMB_1.111` → `FGC_AB` and `ABR_15.1` → `TMB_1.111`.
- **Special municipal or station rules.** These match only where ATM defined them, and
  `rule_priority` (point 2) selects them over the zone rule of the same title. Tests: `ABR_15.1` →
  `ABR_18.1` and the ROD pair.
- **Zone count.** The zone count of a fare leg is the largest zone count among the surviving
  `Zn_*` leg groups, read with `legGroupZonesPattern`. Rules between universal areas (`TJOVE` →
  `TJOVE`, which sits in leg group `Z1_AB`) are ignored for this: they say nothing about zones, so a
  `TJOVE`-only O/D has zone count `null`, not 1.
- **Zone count alone, without an O/D pair.** Recommendation uses the rules of `Zn_*` groups plus
  the rules between **universal areas**. A universal area contains every stop that has any fare
  area; it is detected from the data, and here it is `TJOVE`. That is why T-Jove is offered for any
  zone count.

Of the stops in `stop_areas`, 19,335 are **only** in `TJOVE`: for example Girona urban `GIR_*`,
Lleida `ALS_*`, and the French liO Occitanie stops `LIO_*`. ATM lists every stop of its bundle in
that catch-all area, so membership does not show that T-Jove (or any title) is valid there. When a
region's fare data has zone areas, a stop whose only areas are universal ones lies in **no zone**.
A leg from or to such a stop has an unknown fare, with that reason, even for a declared under-30
rider on a route of the `STI_Barcelona` network. Before 2026-12-13 the engine answered "T-Jove:
covered by pass" for Lleida → Mollerussa (`ALS_2242`). Tests: `LIO_1001880` → `LIO_1001885` and
`TMB_1.111` → `LIO_1001880`. A region whose only area is universal (a flat fare) is unaffected.
Stops missing from `stop_areas` are reported as "outside the fare system".

### 4. Joins and transfers

**Joins** (`fare_leg_join_rules`). Consecutive legs whose route networks match a join row are merged
into one *effective fare leg*, over the intersection of the legs' networks. ATM has a single row,
`STI_Barcelona` → `STI_Barcelona`, with no stop constraints.

The spec matches a merged leg from the first leg's origin to the last leg's destination
(`joinedLegZoneSpan: "first-to-last"`, the default). That under-charges out-and-back trips and
detours: metro `TMB_1.111` → `FGC_AB` (zone 3B) and back to `TMB_1.111` would be a 1-zone journey.

Catalonia uses `"first-origin-max"` (needs `legGroupZonesPattern`): zones are measured **from the
first validation** — the first leg's origin — to **each** joined leg's destination, and the pair
with the largest zone count prices the merged leg (the example is 3 zones, TC3). ATM's time window
also runs from the first validation. Details:

- On a tie, a zone-based pair is preferred over an end-to-end pair priced only by a special
  `rule_priority` rule (e.g. `ROD_Z1`): the journey passes through another point, so the special
  station-pair rule does not describe it. Example: `ROD_71703` (2A) → `TMB_1.111` (1) →
  `ROD_71701` (3A) is 2 zones, TC2 €2.55.
- A **later** boarding point may span more zones (in that example, `TMB_1.111` → `ROD_71701` is 3
  zones; the real tables contain ~16k such zone triples). That span is **not** priced: the data does
  not say how ATM prices it. A note states the wider span and that it is unconfirmed.
- A note names the pair used. If no first-origin pair yields a zone count, the fare is unknown.

(Review cycle 1 briefly used the max over **every** origin × destination pair; that was over-broad
and was replaced by this rule.)

So metro (zone 1) → FGC at an interchange in zone 2C → FGC to zone 3B becomes **one 3-zone leg**.
Its fare is TC3, €3.47 per journey, not two separate fares.

Two Catalonia switches extend the spec here:

- **`joinRequiresSameStop: false`.** The spec requires the same station at the interchange unless
  the join row names stops. ATM's integrated system counts the whole trip, including walking
  interchanges such as metro → bus.
- **`joinsRespectTransferWindow: true`.** In the spec, joins have no time limit. ATM limits an
  integrated trip to the per-zone window, counted from the first validation. A merge is kept only
  while it stays within two limits of the self-transfer rules (`Zn_MV` → `Zn_MV`) of the merged
  leg's matched leg groups **and of the leg groups of its zone count**:
  - `duration_limit`, measured per `duration_limit_type`
  - `transfer_count`, counted as legs − 1

  The window is that of the **merged** zone count (largest over all origin × destination pairs, see
  above). Taking the zone count's own groups matters when special rules win: a `ROD_Z1`/`FGC_Z1`/
  `BUS_Z1` pair suppresses `Zn_MV` and has no transfer rule of its own, yet the journey is still
  bounded by the window of its zone count. A merge that breaks a limit, or whose zone count cannot be
  determined, produces a `new-fare-needed` evaluation (legs priced separately). A merge with no
  applicable window is recorded explicitly as joined "without a time limit" — never silently.

**Transfers** (`fare_transfer_rules`) are evaluated between effective fare legs:

- **Matching.** Exact `from_leg_group_id`/`to_leg_group_id` first, then empty-field matches.
- **Rule choice.** The rule with the smallest `transfer_count` that is ≥ the current count; -1 or
  empty means no limit.
- **Cost.** `fare_transfer_type` 0 adds the transfer product, which costs €0 when empty. Type 1
  also adds the next leg. Type 2 is approximated by the transfer product.

`duration_limit_type=1` measures from the departure of the **first** leg of the transfer sequence
to the departure of the current leg. Across several transfers the clock does not restart: the spec
says the limit *"should be measured starting from the first matched leg"*, and ATM states the window
runs from the first to the last validation. ATM allows 75 min for 1 zone, +15 min per zone, and
3 h 30 for 7 zones. These match `duration_limit` 4500 … 12600 s (source:
<https://www.atm.cat/titols-tarifes/sistema-de-transport/funcionament-del-sistema-tarifari-integrat>).

The `transfer_count=3` limit means at most 3 transfers. Transfers already used inside a
window-bounded join count toward that limit.

Every evaluation returns a verdict:

- `same-journey`
- `new-fare-needed`
- `window-not-verified`: the times were not given; this is stated and never assumed silently.

**Single tickets** (`singleTicketsPerVehicleLeg: true`). ATM calls the bitllet senzill a *"títol de
transport no integrat que emet cada empresa"*
(<https://www.atm.cat/titols-i-tarifes/bitllet-senzill>). So it is priced once per vehicle leg,
never across joins or transfers.

### Route networks

Rodalies trips come from the Renfe feed, namespaced `ROD_`. ATM's `route_networks.txt` lists its
`ROD_51T…` routes in `STI_Barcelona`. `routeNetworkFallbacks` maps Renfe-ingested `ROD_51T…` route
ids that are not in `route_networks` to that network.

When a route is unknown (`routeId: null`), rules restricted to a network are matched as an
**explicit assumption**: `networkAssumed: true` on the option and on the journey title cost, the
title description says "assumes the route is in network …", and the note is in the quote's `notes`.

When a route is given but is in no network (not in `route_networks` and no fallback, e.g. `AMB_481`),
titles restricted to a network are not applied, and the quote lists them by name with the reason
(`LegMatch.droppedForNetwork`, plus a note). The MCP `fare_quote` tool rejects route ids that are not
in the static store, so a typo is an error instead of a silent loss of titles.

### Airport stations and Aerobús (verified 2026-12-15)

Two rules of the integrated system are not in ATM's fare data, so they are region configuration
(`src/regions/catalonia.ts`), each with its source.

**L9 Sud stations Aeroport T1 and Aeroport T2** (`stationTitleRestrictions`). The feed puts these
stations in plain zone 1 and has no airport product, but not every title is valid to enter or exit
them. The config lists every stop id of the two stations (station, platforms, entrances) and the
products that ARE valid there; any other product (including one added to the feed later) is treated
as not valid until checked. A fare leg (joined legs included) that boards or alights at one of them:

- loses the refused products from `match.options` / `withheldOptions`; they are listed in
  `match.notValidAtStations` with the station names;
- reports each refused title as `status: "not-valid"`, `cost: null`, with a reason naming the station
  and the ticket required;
- puts one warning first in the quote's `notes`, naming the station, the refused titles and the
  ticket required. `plan_journey` alternatives (`fare.notes`) and `recommend_fare_title` (its notes
  and `excluded`) carry it too.

The Bitllet Aeroport is not in the feed and its price is not on TMB's ticket page, so no price is
given ("price not in the official fare data").

**Ranking with unknown fares** (`plan_journey`, `src/journey/compare.ts`). An alternative whose
fare is unknown (Aerobús, an L9 Sud airport trip with the reference title refused, no fare data)
is never priced, treated as zero or compared. Among the alternatives that arrive within 5 minutes
of the fastest, priced ones rank first (cheapest first) and unknown ones last. An unknown-fare
alternative is therefore recommended only when it is more than 5 minutes faster than every priced
one, or when none is priced. Its summary then shows "fare unknown: <reason>", and the
recommendation says its fare is unknown and names the cheapest priced option by rank. No
alternative is ever called cheaper than an unknown fare, and "no alternative is cheaper" becomes
"no alternative with a known fare is cheaper" when some fares are unknown. The Rodalies R2 Nord station Aeroport (`ROD_72400`) is
not listed: the official exclusions name only the metro stations.

| Title | Aeroport T1/T2 (L9 Sud) | Source (quote) |
|---|---|---|
| Bitllet senzill | not valid | t-mobilitat.cat bitllet-senzill: "El bitllet senzill per viatjar fins a o des de les estacions de metro d'Aeroport T1 i Aeroport T2 de la línia L9 Sud és especial per a fer aquest trajecte." |
| T-Casual | not valid | t-mobilitat.cat t-casual: "La T-casual no és vàlida per viatjar fins a o des de les estacions de metro d'Aeroport T1 i Aeroport T2 de la línia L9 Sud." |
| T-Familiar | not valid | t-mobilitat.cat t-familiar: "La T-familiar no és vàlida per viatjar fins a o des de …" |
| T-Grup | not valid | t-mobilitat.cat t-grup: "La T-grup no és vàlida per viatjar fins a o des de …" |
| T-Usual, T-usual FM/FN | valid | t-mobilitat.cat t-usual / t-usual-fm-fn: "… permet viatjar cap a i des de les estacions de metro d'Aeroport T1 i Aeroport T2 de la línia L9 Sud." |
| T-Jove, T-jove FM/FN | valid | t-mobilitat.cat t-jove / t-jove-fm-fn (same wording) |
| T-70/90 FM/FN | valid | t-mobilitat.cat t-70-90-fm-fn (same wording) |
| T-16 | valid (zone-1 cards) | tmb.cat t-16: "T-16 tickets issued for zone 1 can also be used at the L9 Sud metro stations Aeroport T1 and Aeroport T2." |
| T-Dia | valid, one journey to and one from | t-mobilitat.cat t-dia: "La T-dia permet fer un viatge d'anada i un de tornada des de les estacions de metro d'Aeroport T1 i Aeroport T2 de la línia L9 Sud." Not enforced per journey; stated in the warning. |
| Bitllet Aeroport, Hola Barcelona | valid (not in the feed) | tmb.cat aeroport-ticket; tmb.cat metro-airport |

**Aerobús A1/A2** (`nonIntegratedRoutes`, routes `AMB_130`, `AMB_269`). ATM's `route_networks.txt`
lists both in `STI_Barcelona`, but the Aerobús rules of use (V03.2026) say: "L'Aerobús no és un
servei integrat en el Sistema Tarifari per tant cal comprar el bitllet propi de l'Aerobús, o els
títols combinats." A leg on these routes is `unknown` with that reason, is never joined with other
legs, and makes the journey `partial` (or `unknown`), so no integrated total is shown. Its price is
not in the feed, so none is given. `fare_quote` without a `route_id` cannot know the leg is an
Aerobús; it then prices the stops like any integrated route.

### Journey pricing by title name

A journey's cost is computed per **title** = `fare_product_name` (+ rider category): on each fare
leg the cheapest product of that name is used (TC1 on one leg, TC3 on another are both "T-Casual").
This is the convention for ATM, whose zone variants share a name. A feed whose zone products have
**different names** per zone leaves multi-leg journeys of those titles unpriced ("not valid for fare
leg k"), which is honest (unknown), not wrong. The generic alternative would price transfer chains
by leg group (follow `fare_transfer_rules` from group to group, whatever the product names). If no
title can be priced for the whole journey, the quote's status is `unknown`, never `complete`.

## Recommendation (`recommendTitle`)

Monthly cost uses `daysPerMonth` (30). Let T be journeys per month and D be `daysPerMonth`.

| Kind | Monthly cost |
|---|---|
| single | price × T |
| multi-trip, no expiry (T-Casual) | price × T / trips |
| multi-trip with validity V (T-Grup, T-Familiar, T-70/90) | ⌈T·V / (D·trips)⌉ cards × price × D / V |
| period pass (T-Usual, T-Jove) | price × D / V |
| free pass with no validity (T-16) | 0 |
| day pass (T-Dia) | price × `travelDaysPerMonth`; excluded with a reason if that is not given |

The result has these parts:

- **Titles.** The cheapest suitable title, then ranked alternatives, each with the saving the
  recommendation gives over it.
- **Break-even.** Given for each flat-priced versus per-journey pair, for example T-Usual 1 zone
  versus T-Casual 1 zone: 2280 / 130 = **17.54** journeys/month.
- **Exclusions**, each with a reason.
- **When `riderCategoryIds` is null:**
  - `eligibilityQuestion`, listing the categories with their names and URLs.
  - `conditionalOptions`, labelled **"only if eligible — not applied"**.
- **When some categories are declared**, products that need further, undeclared categories are
  listed as conditional options naming what is missing.
- **Multipersonal titles** (T-Grup, T-Familiar, T-70/90) carry `multipersonal: true` and their
  conditions, and the explanation says they are priced for one rider.
- **Explanation**, in natural language (`explain.ts`).

`tripsPerMonth` must be an integer 1–400 (the MCP schema uses the same exported bounds);
`travelDaysPerMonth` 1–31.

### Rider categories

- A product applies only if **every** category in its required set is declared: the feed's
  `rider_category_id` plus `ProductSemantics.requiresAllRiderCategories`. The feed can give a product
  only one category, so combined conditions live in config.
- **Default categories** (`is_default_fare_category=1`) are the fare every rider can use: their
  products apply whatever is declared.
- `FareRegionConfig.extraEligibilityCategories` defines eligibilities the feed cannot express. They
  are declared like feed categories and appear in the eligibility question.
- Unknown category ids are flagged in `notes` (engine) and rejected by the MCP tools with the list
  of valid ids.

**Special-category families (Catalonia, conservative choice).** The feed gives the general (`TUG*`,
`TJG`, `T79G*`) and special (`TUE*`, `TJE`, `T79E*`) family titles the same category,
`monoparental_nombrosa`. Declaring "family" must not assume the special category (it would
recommend TUE1 €11.40 over TUG1 €18.20). The special titles therefore also require the config
category `monoparental_nombrosa_especial`. Without it they are only conditional options. T-Jove FM/FN
additionally requires `menors_30` (ATM: under 30 **and** family).

## Product semantics (verified 2026-12-11)

Each product's `sourceUrl` in `catalonia.ts` points to the ATM title page it was checked against.

| Title | Verified terms |
|---|---|
| T-Casual | 10 journeys, one person at a time |
| T-Usual | 30 days, personal |
| T-Jove | 90 days, under 30, all zones |
| T-Dia | 24 h |
| T-Grup | 70 journeys / 30 days, multipersonal |
| T-Familiar | 8 journeys / 30 days, multipersonal |
| T-70/90 FM/FN | 70 journeys / 90 days |
| T-16 | free, within the zone of residence |

These points could not be verified:

- **T-Casual expiry.** No expiry is stated on the page, so the absence of one is unverified.
- **Bitllet senzill.** Its validity is not stated.
- **Multipersonal titles.** T-Grup has no stated maximum group size. T-Grup and T-Familiar are
  modelled for one rider.
- **Social-tariff prices.** ATM's social-tariff page shows prices that differ from both the feed and
  the main titles page; that page looks like it is from 2025. The engine uses the feed.
- **T-Jove FM/FN.** ATM requires the rider to be under 30 **and** in a large or single-parent
  family. The feed encodes only the family category; config adds `menors_30`.

## Out of scope

Listed in `FareRegionConfig.outOfScope` and returned with every answer:

- timeframe (time-of-day) rules, which ATM does not have
- the price of the Bitllet Aeroport (L9 Sud Aeroport T1/T2) and of Aerobús tickets: not in the fare data
- non-integrated medium- and long-distance fares
