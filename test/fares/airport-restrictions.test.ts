/**
 * Station title restrictions (airport metro stations that refuse some titles) and non-integrated
 * routes (an airport express the fare feed lists in the integrated network), on a fully SYNTHETIC
 * fare network: invented stops, routes, products and prices. The last block checks the Catalonia
 * configuration itself (ids and patterns only, no fare rows).
 */
import { describe, expect, it } from "vitest";
import type { FareRegionConfig } from "../../src/config/types.js";
import { explainFareQuote, FareEngine, compilePattern, recommendTitle } from "../../src/fares/index.js";
import type { FareQuote } from "../../src/fares/index.js";
import { compareItineraries } from "../../src/journey/compare.js";
import type { Itinerary, TransitLeg } from "../../src/journey/types.js";
import { catalonia } from "../../src/regions/catalonia.js";
import type { FareTables } from "../../src/store/types.js";

const SRC = "https://example.invalid/synthetic";
// Stops: CITY_A/CITY_B (zone 1, city metro), AIR1_ST/AIR1_PL/AIR2_PL (zone 1, airport metro),
// RAIL_AIR (zone 1, the rail airport station), FAR (zone 2).
const zone1 = ["CITY_A", "CITY_B", "AIR1_ST", "AIR1_PL", "AIR2_PL", "RAIL_AIR"];
const product = (id: string, name: string, cents: number, cat: string | null = null) => ({
  fareProductId: id,
  fareProductName: name,
  riderCategoryId: cat,
  fareMediaId: "CARD",
  amountCents: cents,
  currency: "EUR",
});
const rule = (group: string, net: string | null, from: string, to: string, productId: string) => ({
  legGroupId: group,
  networkId: net,
  fromAreaId: from,
  toAreaId: to,
  fromTimeframeGroupId: null,
  toTimeframeGroupId: null,
  fareProductId: productId,
  rulePriority: 0,
});
const tables: FareTables = {
  areas: [
    { areaId: "Z1", areaName: "1" },
    { areaId: "Z2", areaName: "2" },
  ],
  stopAreas: [...zone1.map((stopId) => ({ areaId: "Z1", stopId })), { areaId: "Z2", stopId: "FAR" }],
  networks: [{ networkId: "NET", networkName: "Synthetic integrated network" }],
  routeNetworks: ["METRO", "METRO_AIR", "RAIL", "BUS", "EXPRESS"].map((routeId) => ({ networkId: "NET", routeId })),
  fareMedia: [{ fareMediaId: "CARD", fareMediaName: "Card", fareMediaType: 2 }],
  riderCategories: [{ riderCategoryId: "youth", riderCategoryName: "Under 30", isDefault: false, eligibilityUrl: SRC }],
  fareProducts: [
    product("SGL1", "Single", 300),
    product("TEN1", "Ten", 1500),
    product("PASS1", "Pass", 2000),
    product("DAY1", "Day", 1000),
    product("YOUTH1", "Youth", 4000, "youth"),
    product("SGL2", "Single", 400),
    product("TEN2", "Ten", 2500),
  ],
  fareLegRules: [
    ...["SGL1", "TEN1", "DAY1"].map((p) => rule("Z1_MV", null, "Z1", "Z1", p)),
    ...["PASS1", "YOUTH1"].map((p) => rule("Z1_AB", "NET", "Z1", "Z1", p)),
    ...["SGL2", "TEN2"].map((p) => rule("Z2_MV", null, "Z1", "Z2", p)),
  ],
  fareLegJoinRules: [{ fromNetworkId: "NET", toNetworkId: "NET", fromStopId: null, toStopId: null }],
  fareTransferRules: [
    { fromLegGroupId: "Z1_MV", toLegGroupId: "Z1_MV", transferCount: 3, durationLimit: 4500, durationLimitType: 1, fareTransferType: 0, fareProductId: null },
  ],
};
const sem = (pattern: string, kind: "single" | "multi-trip" | "period-pass" | "day-pass", trips: number | null, validityDays: number | null) => ({
  productIdPattern: pattern,
  kind,
  trips,
  validityDays,
  persons: 1,
  personal: false,
  notes: "synthetic",
  sourceUrl: SRC,
});
const REQUIREMENT = "Riders without a valid title need the airport ticket; its price is not in the official fare data.";
const base: FareRegionConfig = {
  feedId: "synthetic",
  daysPerMonth: 30,
  notes: [],
  outOfScope: [],
  products: [
    sem("/^SGL/", "single", 1, null),
    sem("/^TEN/", "multi-trip", 10, null),
    sem("/^PASS/", "period-pass", null, 30),
    sem("/^DAY/", "day-pass", null, 1),
    sem("/^YOUTH/", "period-pass", null, 90),
  ],
  matching: {
    emptyFieldSemantics: "wildcard",
    rulePriorityScope: "product-name",
    joinRequiresSameStop: false,
    joinsRespectTransferWindow: true,
    singleTicketsPerVehicleLeg: true,
    legGroupZonesPattern: "^Z(\\d+)_",
  },
};
const config: FareRegionConfig = {
  ...base,
  stationTitleRestrictions: [
    {
      stations: [
        { name: "Airport T1 (metro)", stopIds: ["AIR1_ST", "AIR1_PL"] },
        { name: "Airport T2 (metro)", stopIds: ["AIR2_PL"] },
      ],
      validProductIdPatterns: ["/^PASS/", "/^DAY/", "/^YOUTH/"],
      requirement: REQUIREMENT,
      sourceUrls: [SRC],
    },
  ],
  nonIntegratedRoutes: [
    { routeIdPattern: "EXPRESS", name: "Airport Express", reason: "not part of the integrated fare system; own ticket, price not in the official fare data.", sourceUrl: SRC },
  ],
};
const engine = new FareEngine(tables, config);
const plain = new FareEngine(tables, base);

const T0 = 1_800_000_000;
const leg = (from: string, to: string, routeId: string, depMin = 0, durMin = 10) => ({
  fromStopId: from,
  toStopId: to,
  routeId,
  departureEpoch: T0 + depMin * 60,
  arrivalEpoch: T0 + (depMin + durMin) * 60,
});
const title = (q: FareQuote, name: string) => q.titles.find((t) => t.title === name);
const optionIds = (q: FareQuote) => q.effectiveLegs.flatMap((e) => e.match?.options.map((o) => o.fareProductId) ?? []);

describe("non-integrated route listed in the integrated network (Aerobús-like)", () => {
  it("a leg on it is not priced with integrated titles: unknown fare with the reason", () => {
    const q = engine.legOptions([leg("CITY_A", "AIR1_ST", "EXPRESS")], { riderCategoryIds: [] });
    expect(q.status).toBe("unknown");
    expect(q.effectiveLegs[0]!.reason).toBe(
      "Airport Express (route EXPRESS): not part of the integrated fare system; own ticket, price not in the official fare data.",
    );
    expect(q.titles.every((t) => t.cost === null)).toBe(true);
    // Without the config the same leg was priced as an integrated zone-1 journey (the bug).
    expect(title(plain.legOptions([leg("CITY_A", "AIR1_ST", "EXPRESS")], { riderCategoryIds: [] }), "Ten")?.cost?.display).toBe("€1.50");
  });

  it("a journey that includes it shows no integrated total (partial), and the express is never joined", () => {
    const q = engine.legOptions([leg("CITY_B", "CITY_A", "BUS"), leg("CITY_A", "AIR1_ST", "EXPRESS", 15)], { riderCategoryIds: [] });
    expect(q.status).toBe("partial");
    expect(q.effectiveLegs.map((e) => e.status)).toEqual(["matched", "unknown"]);
    expect(q.titles.filter((t) => t.cost !== null)).toEqual([]);
    expect(explainFareQuote(q)).toContain("fare unknown — Airport Express (route EXPRESS)");
  });

  it("a normal bus in the same network is still integrated", () => {
    const q = engine.legOptions([leg("CITY_A", "CITY_B", "BUS")], { riderCategoryIds: [] });
    expect(q.status).toBe("complete");
    expect(title(q, "Ten")).toMatchObject({ status: "priced", cost: { display: "€1.50" } });
    expect(q).toEqual(plain.legOptions([leg("CITY_A", "CITY_B", "BUS")], { riderCategoryIds: [] }));
  });
});

describe("station title restrictions (L9 Sud airport-like stations)", () => {
  it("to Airport T1: the refused titles are not valid, with a journey-specific warning; valid titles stay", () => {
    const q = engine.fareBetweenStops("CITY_A", "AIR1_ST", null, { riderCategoryIds: [] });
    expect(q.status).toBe("complete");
    expect(optionIds(q).sort()).toEqual(["DAY1", "PASS1"]);
    expect(title(q, "Ten")).toMatchObject({
      status: "not-valid",
      cost: null,
      productIds: ["TEN1"],
      description: "Ten: not valid at Airport T1 (metro)",
      reason: "Ten is not valid to enter or exit Airport T1 (metro); the notes say what to use instead",
    });
    expect(title(q, "Single")).toMatchObject({ status: "not-valid", cost: null });
    expect(title(q, "Pass")).toMatchObject({ status: "covered-by-pass" });
    expect(title(q, "Day")).toMatchObject({ status: "covered-by-pass" });
    expect(q.notes[0]).toBe(`Airport T1 (metro): Single, Ten are not valid to enter or exit this station. ${REQUIREMENT}`);
    expect(q.effectiveLegs[0]!.match!.notValidAtStations!.map((b) => b.fareProductId).sort()).toEqual(["SGL1", "TEN1"]);
    const text = explainFareQuote(q);
    expect(text).toContain("Ten: not valid at Airport T1 (metro)");
    expect(text).toContain("Note: Airport T1 (metro): Single, Ten are not valid");
    expect(text).not.toMatch(/Ten TEN1: uses 1 of 10/);
  });

  it("from Airport T1 (platform id) and to Airport T2: same rule, each warning names its station", () => {
    const from = engine.fareBetweenStops("AIR1_PL", "CITY_B", null, { riderCategoryIds: [] });
    expect(title(from, "Ten")?.status).toBe("not-valid");
    expect(from.notes[0]).toMatch(/^Airport T1 \(metro\): /);
    const t2 = engine.fareBetweenStops("CITY_A", "AIR2_PL", null, { riderCategoryIds: [] });
    expect(title(t2, "Ten")).toMatchObject({ status: "not-valid", description: "Ten: not valid at Airport T2 (metro)" });
    expect(t2.notes[0]).toMatch(/^Airport T2 \(metro\): Single, Ten are not valid/);
  });

  it("a declared category title valid there stays applicable", () => {
    const q = engine.fareBetweenStops("CITY_A", "AIR1_ST", null, { riderCategoryIds: ["youth"] });
    expect(title(q, "Youth")).toMatchObject({ status: "covered-by-pass", riderCategoryId: "youth" });
    expect(q.eligibility.withheldCategoryIds).toEqual([]);
  });

  it("a joined metro journey ending at the airport station: the whole fare leg refuses the title", () => {
    const q = engine.legOptions([leg("CITY_A", "CITY_B", "METRO"), leg("CITY_B", "AIR1_PL", "METRO_AIR", 12)], { riderCategoryIds: [] });
    expect(q.effectiveLegs).toHaveLength(1);
    expect(title(q, "Ten")?.status).toBe("not-valid");
    expect(title(q, "Single")?.status).toBe("not-valid");
    expect(title(q, "Pass")?.status).toBe("covered-by-pass");
  });

  it("a metro journey not touching the airport stations is unchanged", () => {
    const legs = [leg("CITY_A", "CITY_B", "METRO_AIR")];
    const q = engine.legOptions(legs, { riderCategoryIds: [] });
    expect(q).toEqual(plain.legOptions(legs, { riderCategoryIds: [] }));
    expect(title(q, "Ten")).toMatchObject({ status: "priced", cost: { display: "€1.50" } });
  });

  it("the rail airport station (not listed) still accepts the multi-trip title", () => {
    const q = engine.legOptions([leg("CITY_A", "RAIL_AIR", "RAIL")], { riderCategoryIds: [] });
    expect(title(q, "Ten")).toMatchObject({ status: "priced", cost: { display: "€1.50" } });
    expect(q).toEqual(plain.legOptions([leg("CITY_A", "RAIL_AIR", "RAIL")], { riderCategoryIds: [] }));
  });

  it("recommend_fare_title with an airport stop excludes the refused titles and carries the warning", () => {
    const r = recommendTitle(engine, { tripsPerMonth: 4, fromStopId: "CITY_A", toStopId: "AIR1_ST", riderCategoryIds: [] });
    expect(r.status).toBe("ok");
    expect(r.recommended?.title).toBe("Pass");
    expect([r.recommended, ...r.alternatives].map((t) => t?.title)).not.toContain("Ten");
    expect(r.excluded).toEqual(
      expect.arrayContaining([
        { fareProductId: "TEN1", title: "Ten", reason: "not valid to enter or exit Airport T1 (metro)" },
        { fareProductId: "SGL1", title: "Single", reason: "not valid to enter or exit Airport T1 (metro)" },
      ]),
    );
    expect(r.explanation).toContain(`Note: Airport T1 (metro): Single, Ten are not valid to enter or exit this station. ${REQUIREMENT}`);
    // Same O/D without restrictions: the 10-trip card wins (the old, wrong answer at the airport).
    expect(recommendTitle(plain, { tripsPerMonth: 4, fromStopId: "CITY_A", toStopId: "AIR1_ST", riderCategoryIds: [] }).recommended?.title).toBe("Ten");
  });
});

describe("plan_journey fare and recommendation through the airport stations", () => {
  const ride = (routeId: string, from: string, to: string, dep: number, arr: number): TransitLeg => ({
    mode: "transit",
    tripId: `T_${routeId}_${dep}`,
    routeId,
    operatorId: "synthetic",
    routeShortName: routeId,
    headsign: null,
    fromStopId: from,
    toStopId: to,
    fromStopSequence: 1,
    toStopSequence: 2,
    serviceDate: "20261211",
    scheduledDepartureSeconds: dep,
    scheduledArrivalSeconds: arr,
    realtimeDepartureSeconds: null,
    realtimeArrivalSeconds: null,
    realtime: { status: "scheduled-only", reason: "realtime-not-applied", detail: "", feedId: null, feedTimestamp: null, departureEstimate: null, arrivalEstimate: null },
    departureEpoch: T0 + dep,
    arrivalEpoch: T0 + arr,
    intermediateStopCount: 0,
    departureInterpolated: false,
    arrivalInterpolated: false,
  });
  const itinerary = (legs: TransitLeg[]): Itinerary => ({
    legs,
    departureSeconds: legs[0]!.scheduledDepartureSeconds,
    arrivalSeconds: legs.at(-1)!.scheduledArrivalSeconds,
    departureEpoch: legs[0]!.departureEpoch,
    arrivalEpoch: legs.at(-1)!.arrivalEpoch,
    durationSeconds: legs.at(-1)!.scheduledArrivalSeconds - legs[0]!.scheduledDepartureSeconds,
    transfers: legs.length - 1,
    walkSeconds: 0,
    realtimeApplied: false,
    legConfidence: legs.map((l, legIndex) => ({ legIndex, status: l.realtime.status, reason: l.realtime.reason })),
  });

  it("a metro alternative to Airport T1 is never shown at the multi-trip price and carries the warning", () => {
    const metro = itinerary([ride("METRO_AIR", "CITY_A", "AIR1_PL", 28800, 30000)]);
    const r = compareItineraries([metro], engine, null);
    const fare = r.alternatives[0]!.fare;
    expect(fare.reference).toBeNull();
    expect(fare.titles.find((t) => t.title === "Ten")).toMatchObject({ status: "not-valid", cost: null });
    expect(fare.notes[0]).toBe(`Airport T1 (metro): Single, Ten are not valid to enter or exit this station. ${REQUIREMENT}`);
    expect(r.alternatives[0]!.summary).not.toContain("€1.50");
    expect(r.explanation).not.toContain("€1.50");
    // Before the fix the same alternative was priced like any zone-1 trip.
    expect(compareItineraries([metro], plain, null).alternatives[0]!.fare.reference?.display).toBe("€1.50");
  });

  it("an Aerobús-like alternative is unknown with the reason, never an integrated total", () => {
    const express = itinerary([ride("EXPRESS", "CITY_A", "AIR1_ST", 28800, 30600)]);
    const r = compareItineraries([express], engine, null);
    const fare = r.alternatives[0]!.fare;
    expect(fare.status).toBe("unknown");
    expect(fare.reference).toBeNull();
    expect(fare.reason).toContain("Airport Express (route EXPRESS): not part of the integrated fare system");
    expect(r.alternatives[0]!.summary).toContain("fare unknown: Airport Express (route EXPRESS)");
  });

  it("compared with a rail alternative, the rail one keeps its price and the metro one gives the airport reason", () => {
    const rail = itinerary([ride("RAIL", "CITY_A", "RAIL_AIR", 28800, 30000)]);
    const metro = itinerary([ride("METRO_AIR", "CITY_A", "AIR1_PL", 28800, 29900)]);
    const express = itinerary([ride("EXPRESS", "CITY_A", "AIR1_ST", 28800, 30000)]);
    const r = compareItineraries([metro, rail, express], engine, null);
    expect(r.referenceTitle).toBe("Ten");
    expect(r.alternatives.map((a) => a.itinerary)).toEqual([rail, metro, express]);
    expect(r.alternatives[0]!.fare.reference).toMatchObject({ title: "Ten", display: "€1.50" });
    expect(r.alternatives[1]!.fare.reference).toBeNull();
    expect(r.alternatives[1]!.fare.reason).toBe("Ten is not valid to enter or exit Airport T1 (metro); the notes say what to use instead");
    expect(r.alternatives[1]!.fare.notes.filter((n) => n.includes(REQUIREMENT))).toHaveLength(1);
    expect(r.alternatives[1]!.summary).toContain("fare unknown: Ten is not valid to enter or exit Airport T1 (metro); the notes say what to use instead,");
    expect(r.alternatives[2]!.fare.reason).toContain("Airport Express (route EXPRESS)");
  });

  it("the rail alternative to the airport keeps its integrated price when compared on its own", () => {
    const rail = itinerary([ride("RAIL", "CITY_A", "RAIL_AIR", 28800, 30000)]);
    const r = compareItineraries([rail], engine, null);
    expect(r.alternatives[0]!.fare.reference).toMatchObject({ title: "Ten", display: "€1.50" });
    expect(r.alternatives[0]!.fare.notes.some((n) => n.includes("not valid to enter or exit"))).toBe(false);
  });
});

describe("Catalonia configuration (ids and patterns only)", () => {
  const fares = catalonia.fares!;
  const res = fares.stationTitleRestrictions!;
  const valid = (id: string) => res[0]!.validProductIdPatterns.some((p) => compilePattern(p)(id));

  it("L9 Sud Aeroport T1/T2: valid and refused titles per the official title pages", () => {
    for (const id of ["TU1", "TU7", "TUG1", "TUE3", "TJ", "TJG", "TJE", "T79G1", "T79E7", "T16", "TD1", "TD7"]) expect(valid(id), id).toBe(true);
    for (const id of ["BS1", "BS7", "TC1", "TC7", "TF1", "TF7", "TG1", "TG7"]) expect(valid(id), id).toBe(false);
    expect(res[0]!.requirement).toContain("Bitllet Aeroport");
    expect(res[0]!.requirement).toContain("price is not in the official fare data");
  });

  it("lists every stop id of both airport metro stations, and not the Rodalies airport station", () => {
    const ids = res.flatMap((r) => r.stations.flatMap((s) => s.stopIds));
    expect(ids).toEqual(expect.arrayContaining(["TMB_P.6660901", "TMB_1.901", "TMB_E.90101", "TMB_P.6660903", "TMB_1.903", "TMB_E.90301", "TMB_E.1090301"]));
    expect(ids).not.toContain("ROD_72400");
  });

  it("marks exactly the Aerobús A1/A2 routes as non-integrated", () => {
    const test = (id: string) => fares.nonIntegratedRoutes!.some((n) => compilePattern(n.routeIdPattern)(id));
    expect(["AMB_130", "AMB_269"].every(test)).toBe(true);
    expect(["AMB_13", "AMB_1300", "AMB_26", "TMB_130"].some(test)).toBe(false);
  });
});

describe("announced prices the feed does not have yet", () => {
  const supersededPrices = { productId: "SGL1", amountCents: 300, note: "old prices" };
  it("warns only while the feed still has the old amount", () => {
    expect(new FareEngine(tables, { ...config, supersededPrices }).oldPricesNote()).toBe("old prices");
    const renewed = { ...tables, fareProducts: tables.fareProducts.map((p) => ({ ...p, amountCents: p.amountCents + 10 })) };
    expect(new FareEngine(renewed, { ...config, supersededPrices }).oldPricesNote()).toBeNull();
    expect(new FareEngine(tables, config).oldPricesNote()).toBeNull();
  });
});
