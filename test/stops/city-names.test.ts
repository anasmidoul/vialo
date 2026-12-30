/**
 * Places named with their city ("Aravaca, Madrid") or in Spanish ("Plaza de Cataluña"): the way riders write them.
 * Catalonia Renfe slice and Madrid fixture store, offline.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { resolveStop, type StopsDeps } from "../../src/stops/index.js";
import type { ToolContext } from "../../src/mcp/context.js";
import { resolvePlace } from "../../src/mcp/tools/journey.js";
import { cityInQuery, mixOperators, networkInQuery } from "../../src/stops/resolve.js";
import type { StopCandidate } from "../../src/stops/types.js";
import { buildMadridFixtureStore } from "../helpers/madrid-fixture.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { makeDeps } from "./helpers.js";

describe("places named with their city", () => {
  let cat: StopsDeps;
  let mad: StopsDeps;
  beforeAll(async () => {
    const [c, m] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    cat = makeDeps(c.store);
    mad = makeDeps(m.store, { region: madrid });
  });
  const names = (deps: StopsDeps, query: string) => resolveStop(deps, { query }).candidates.map((c) => c.name);

  it("cityInQuery: a city at either end or alone, the longest name first; never a street called like it", () => {
    expect(cityInQuery(madrid, "Sol, Madrid")).toEqual({ city: "madrid", rest: "sol" });
    expect(cityInQuery(madrid, "Madrid - Atocha")).toEqual({ city: "madrid", rest: "atocha" });
    expect(cityInQuery(madrid, "Sol (Comunidad de Madrid)")).toEqual({ city: "comunidad de madrid", rest: "sol" });
    expect(cityInQuery(catalonia, "Plaça Espanya BARCELONA")).toEqual({ city: "barcelona", rest: "placa espanya" });
    expect(cityInQuery(madrid, "MADRID")).toEqual({ city: "madrid", rest: "" });
    for (const q of ["Avenida de Madrid", "Sol", "Madridejos", "Sol, Barcelona"]) expect(cityInQuery(madrid, q)).toBeNull();
  });

  it("finds the stop without the city, whatever the punctuation or the end it is at", () => {
    for (const q of ["Aravaca, Madrid", "Aravaca Madrid", "Madrid, Aravaca", "aravaca (madrid)"]) expect(names(mad, q)).toEqual(names(mad, "Aravaca"));
    expect(names(cat, "Sitges, Barcelona")).toEqual(names(cat, "Sitges"));
    expect(resolveStop(cat, { query: "Sitges, Barcelona" }).status).toBe(resolveStop(cat, { query: "Sitges" }).status);
  });

  it("a stop whose own name has the city keeps its answer", () => {
    expect(names(cat, "Barcelona Sants")[0]).toBe("Barcelona-Sants");
    expect(names(cat, "Passeig de Gràcia, Barcelona")).toEqual(["Barcelona-Passeig de Gràcia"]);
    expect(names(mad, "Madrid Príncipe Pío")[0]).toBe("Madrid-Príncipe Pío");
  });

  it("a street called like the city does not stand in for the stop: Madrid's 'Av. Gelida - Barcelona' is not Gelida", () => {
    expect(names(mad, "Gelida, Barcelona")).toEqual(["Av. Gelida - Barcelona"]); // Madrid alone: a plain name match
    expect(names(cat, "Gelida, Barcelona")).toEqual(["Gelida"]);
  });

  it("nothing found with or without the city: still not found, never the city's other stops", () => {
    expect(resolveStop(mad, { query: "Nowhere Xyz, Madrid" }).status).toBe("not-found");
  });

  it("Spanish names of places signed in Catalan", () => {
    expect(names(cat, "Plaza de Cataluña")).toEqual(names(cat, "Plaça de Catalunya"));
    expect(names(cat, "Plaza de Cataluña")).toContain("Barcelona Plaça de Catalunya");
    expect(names(cat, "Aeropuerto")).toEqual(["El Prat Aeroport"]);
    expect(names(cat, "Arco de Triunfo")).toEqual(["Barcelona Arc de Triomf"]);
  });

  it("placeAliases: what riders call a place finds the stops as they are signed, also with the city or more words", () => {
    const region = { ...madrid, placeAliases: { "Puerta del Manzanares": "Príncipe Pío" } };
    const deps = { ...mad, region };
    const signed = resolveStop(mad, { query: "Príncipe Pío" }).candidates;
    expect(signed.length).toBeGreaterThan(0);
    for (const query of ["Puerta del Manzanares", "puerta del manzanares, Madrid"]) expect(resolveStop(deps, { query }).candidates).toEqual(signed);
    expect(resolveStop(mad, { query: "Puerta del Manzanares" }).status).toBe("not-found");
  });

  it("Barcelona's airport by the names riders use, with its terminal said either way", () => {
    const asked = (query: string) => resolveStop(cat, { query }).candidates;
    expect(asked("Aeroport").length).toBeGreaterThan(0);
    for (const query of ["Barcelona airport", "El Prat airport", "Aeropuerto de Barcelona-El Prat", "Aeropuerto de Barcelona"]) expect(asked(query)).toEqual(asked("Aeroport"));
    const signed = (called: string) => catalonia.placeAliases![called];
    expect([signed("Aeropuerto de Barcelona Terminal 1"), signed("T2 Barcelona airport")]).toEqual(["Aeroport T1", "Aeroport T2"]);
  });
});

describe("places named with their network (networkWords)", () => {
  let mad: StopsDeps;
  let cat: StopsDeps;
  beforeAll(async () => {
    const [c, m] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    cat = makeDeps(c.store);
    mad = makeDeps(m.store, { region: madrid });
  });

  it("networkInQuery: the word at either end, with its 'estación de' and the city; never alone or inside a name", () => {
    const rest = (q: string) => networkInQuery(madrid, q)?.rest;
    for (const q of ["Metro Sol", "estación de metro Sol", "Sol metro", "Metro Sol, Madrid", "Sol Renfe"]) expect(rest(q), q).toBe("sol");
    for (const q of ["Metro", "Estación de Renfe", "Metro, Madrid", "Av. Prueba - Metro Sol", "Metropolitano"]) expect(rest(q), q).toBeUndefined();
  });

  it("finds the place without the word, that network's station first", () => {
    const first = (deps: StopsDeps, query: string) => resolveStop(deps, { query }).candidates[0]?.stopId;
    expect(first(mad, "metro Sol")).toBe("est_90_9958");
    expect(first(mad, "Sol Renfe")).toBe("REN_18101");
    expect(resolveStop(mad, { query: "Metro Plaza de Castilla" })).toMatchObject({ status: "resolved", candidates: [{ stopId: "est_4_9904" }] });
    expect(first(cat, "Sants Renfe")).toBe("ROD_71801");
  });

  it("never resolves to a stop that only has the word in its name, but lists it", () => {
    // Read "Prueba" as a network: EMT stop 75 is called "Prueba - Manresa" and no station of it is Manresa.
    const deps = { ...mad, region: { ...madrid, networkWords: { Prueba: ["est_90_"] } } };
    expect(resolveStop(mad, { query: "Prueba Manresa" }).status).toBe("resolved");
    const r = resolveStop(deps, { query: "Prueba Manresa" });
    expect(r).toMatchObject({ status: "ambiguous", candidates: [{ stopId: "EMT_75" }] });
    expect(r.summary).toContain("No 'Prueba' station matches 'Prueba Manresa', only the stop below; not picking it.");
    const ctx = { get: () => deps } as unknown as ToolContext;
    expect(resolvePlace(ctx, { from_query: "Prueba Manresa" }, "from", undefined)).toHaveProperty("candidates"); // a journey asks too
  });

  it("the text says how far each candidate is from the first", () => {
    const r = resolveStop(mad, { query: "Sol" });
    expect(r.candidates[1]!.distanceHint).toMatch(/ km from /);
    expect(r.summary).toContain(`(${r.candidates[1]!.distanceHint})`);
  });
});

describe("mixOperators", () => {
  const cand = (stopId: string, operatorId: string | null) => ({ stopId, operatorId }) as unknown as StopCandidate;
  const order = (cs: StopCandidate[], fits = (_: StopCandidate) => true) => mixOperators(cs, fits).map((c) => c.stopId);
  const bus = ["B1", "B2", "B3", "B4", "B5"].map((id) => cand(id, "bus"));

  it("puts the best stop of every other operator right after the first three; nothing is lost or repeated", () => {
    expect(order(bus)).toEqual(["B1", "B2", "B3", "B4", "B5"]);
    expect(order([...bus, cand("T1", "train"), cand("T2", "train"), cand("M1", "metro")])).toEqual(["B1", "B2", "B3", "T1", "M1", "B4", "B5", "T2"]);
    expect(order([cand("T1", "train"), ...bus, cand("T2", "train")])).toEqual(["T1", "B1", "B2", "B3", "B4", "B5", "T2"]);
  });

  it("leaves out stops that do not fit the name (a prefix match) and unnamed operators", () => {
    expect(order([...bus, cand("T1", "train")], (c) => c.stopId !== "T1")).toEqual(["B1", "B2", "B3", "B4", "B5", "T1"]);
    expect(order([...bus, cand("X1", null)])).toEqual(["B1", "B2", "B3", "B4", "B5", "X1"]);
  });
});
