# region-demo — SYNTHETIC feed (not real data)

A hand-written, fictional GTFS + GTFS-Fares v2 bundle used only by `test/region-seam.test.ts` to
prove that a new region is configuration (+ optional adapters), not a code change.

Every stop, route, time and price here is invented. Places are fictional; coordinates merely sit
near Lisbon so the region can use the `Europe/Lisbon` timezone. Do not use it for anything else.

Deliberately different from Catalonia: un-prefixed ids (`CEN1`, `M1`, `B2`), a different timezone,
two agencies in one feed (`DT` runs metro `M1`, `BB` runs bus `B2`; the test's operators are told
apart only by `agencyIds`), GBP fares, no `rider_categories.txt` (products have an empty
`rider_category_id`, i.e. general public), and a zone-upgrade transfer product. The test adds a
synthetic GTFS-RT trip-updates feed in code (built with gtfs-realtime-bindings, served by a stub fetch).

- 6 stops (one parent station `CEN` with child `CEN1`), 2 routes (`M1` metro, `B2` bus), 9 trips on
  weekday service `WD` (2027; removed on 2027-03-16 via calendar_dates).
- `M1` CEN1 → RIV → PAR (zone Z1); `B2` PAR → MON → BCH (MON/BCH in zone Z2).
- Fares (GBP): `SINGLE_1Z` 1.65 within a zone, `SINGLE_2Z` 2.10 across zones, and a transfer rule
  ONE → TWO within 60 min that charges the first leg + `UPGRADE` 0.45 (= 2.10 total).
