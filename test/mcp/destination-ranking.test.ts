/**
 * Readiness assessment 2026-12-13, journey item 1: "How do I get to Plaça Catalunya from here?" listed a
 * same-named stop 13 km away first and could drop the intended station from the candidate list. With a
 * user-shared location on the other side, same-named candidates are now listed nearest first; the
 * answer stays ambiguous (the rider chooses). A NAMED endpoint still orders nothing (H2).
 *
 * SYNTHETIC: stop ids, names and coordinates are invented (loosely modelled on the shape of the
 * problem, not copied from any feed); the store implements only what the resolver reads.
 */
import { describe, expect, it } from "vitest";
import type { AppContext } from "../../src/mcp/context.js";
import { resolvePlaces } from "../../src/mcp/tools/journey.js";
import type { RouteRow, StaticStore, StopRow } from "../../src/store/types.js";
import { TEST_REGION } from "../journey/fake-store.js";

type S = [id: string, name: string, lat: number, lon: number, route: string];
const route = (routeId: string): RouteRow => ({ routeId, agencyId: routeId.slice(0, 3), agencyName: `Synthetic agency ${routeId.slice(0, 3)}`, shortName: routeId.slice(3), longName: null, routeType: 3, color: null, feedId: "synthetic" });

/** Name search = the stops whose name contains every query word, in the order given (the "name order"). */
function storeOf(stops: S[]): StaticStore {
  const rows: StopRow[] = stops.map(([stopId, name, lat, lon]) => ({ stopId, stopCode: null, name, lat, lon, locationType: 0, parentStation: null, feedId: "synthetic" }));
  const routeOf = new Map(stops.map(([id, , , , r]) => [id, r]));
  const words = (q: string) => q.toLowerCase().split(/\s+/);
  return {
    getStop: (id: string) => rows.find((r) => r.stopId === id),
    findStopsByCode: () => [],
    searchStopsByName: (q: string, limit: number) => rows.filter((r) => words(q).every((w) => r.name.toLowerCase().includes(w))).slice(0, limit),
    childStops: () => [],
    routesServingStops: (ids: string[]) => ids.map((id) => route(routeOf.get(id)!)),
    getRoute: (id: string) => route(id),
  } as unknown as StaticStore;
}
const region = { ...TEST_REGION, bbox: [0.1, 40.5, 3.4, 42.9] };
const ctxOf = (store: StaticStore) => ({ get: () => ({ store, region, realtime: undefined }), region }) as unknown as AppContext;
const ids = (r: ReturnType<typeof resolvePlaces>["to"]) => ("candidates" in r && r.candidates ? r.candidates.candidates.map((c) => c.stopId) : []);
const HERE = { from_lat: 41.4036, from_lon: 2.1744, location_consent: true };

// "Plaça Catalunya": a same-named stop in another town ranks first by name; the co-located city-centre group
// (three operators, within ~150 m of each other) is ~2 km from HERE and partly beyond the 10 best by name.
const PLACA: S[] = [
  ["SB_TOWN1", "Plaça Catalunya", 41.3, 2.03, "SB_T1"],
  ["SR_CENTRE", "Plaça Catalunya", 41.3872, 2.1700, "SR_R1"],
  ["SB_TOWN2", "Plaça Catalunya", 41.33, 2.0, "SB_T2"],
  ...Array.from({ length: 9 }, (_, i): S => [`SB_FAR${i}`, "Plaça Catalunya", 41.9 + 0.01 * i, 2.8, `SB_F${i}`]),
  ["SB_CENTRE", "Plaça Catalunya", 41.3868, 2.1703, "SB_C1"],
  ["XX_CENTRE", "Plaça Catalunya", 41.3861, 2.1712, "XX_C2"],
];

describe("destination ranking relative to a user-shared origin", () => {
  it("Plaça Catalunya from a nearby shared location: the co-located centre group first, still ambiguous", () => {
    const store = storeOf(PLACA);
    const named = resolvePlaces(ctxOf(store), { from_stop_id: "SB_TOWN2", to_query: "Plaça Catalunya" }, undefined).to;
    expect(ids(named)).not.toContain("XX_CENTRE"); // name order alone: beyond the 10 best

    const { from, to } = resolvePlaces(ctxOf(store), { ...HERE, to_query: "Plaça Catalunya" }, true);
    expect("place" in from && from.place).toMatchObject({ kind: "coord" });
    expect("candidates" in to).toBe(true); // never auto-picked
    expect(ids(to).slice(0, 3).sort()).toEqual(["SB_CENTRE", "SR_CENTRE", "XX_CENTRE"]);
    const r = (to as { candidates: { message: string; candidates: Array<{ distanceHint: string | null }> } }).candidates;
    expect(r.message).toMatch(/Listed nearest to your location first; closest: .* \(1\.\d km away, co-located\)\. The nearest is not necessarily the one meant/);
    expect(r.message).toContain("Not picking one.");
    expect(r.candidates[0]!.distanceHint).toMatch(/^[12]\.\d km from your location$/);
  });

  it("similarly named stops of several operators are all preserved (operator kept per candidate)", () => {
    const { to } = resolvePlaces(ctxOf(storeOf(PLACA)), { ...HERE, to_query: "Plaça Catalunya" }, true);
    const cands = (to as { candidates: { candidates: Array<{ stopId: string; operatorId: string | null }> } }).candidates.candidates;
    const byId = Object.fromEntries(cands.map((c) => [c.stopId, c.operatorId]));
    expect(byId).toMatchObject({ SR_CENTRE: "synthetic-rail", SB_CENTRE: "synthetic-bus", XX_CENTRE: null });
    expect(cands).toHaveLength(10);
  });

  it("a town's own stops come before nearer stops that merely mention it (a street named after the town)", () => {
    // First-use run 2026-12-13 (Lleida → "Balaguer"): a stop on "av. Balaguer" in another village, 17.5 km away,
    // was listed before Balaguer's own station, 25 km away.
    const TOWN: S[] = [
      ["SB_STREET", "Pinewood (av. Townville)", 41.55, 2.17, "SB_S"],
      ["SB_UPPER", "Upper Townville", 41.6, 2.17, "SB_U"],
      ["SR_TOWN", "Townville", 41.63, 2.17, "SR_T"],
      ["SB_TOWNBUS", "Bigcity - Townville", 41.631, 2.171, "SB_B"],
      ["SB_FARTOWN", "Townville", 42.2, 2.17, "SB_F"],
    ];
    const { to } = resolvePlaces(ctxOf(storeOf(TOWN)), { ...HERE, to_query: "Townville" }, true);
    expect("candidates" in to).toBe(true);
    expect(ids(to)).toEqual(["SR_TOWN", "SB_TOWNBUS", "SB_FARTOWN", "SB_STREET", "SB_UPPER"]);
    const msg = (to as { candidates: { message: string } }).candidates.message;
    expect(msg).toMatch(/closest: Townville \[SR_TOWN\], Bigcity - Townville \[SB_TOWNBUS\] \(25\.\d km away, co-located\)/);
    expect(msg).toMatch(/Stops whose name only mentions it .* are listed after the exact matches\./);
    expect(msg).toContain("Not picking one.");
  });

  it("a genuinely ambiguous destination (two homonyms at similar distances) stays ambiguous", () => {
    const store = storeOf([["SB_EAST", "Estació", 41.41, 2.19, "SB_E"], ["SB_WEST", "Estació", 41.40, 2.16, "SB_W"]]);
    const { to } = resolvePlaces(ctxOf(store), { ...HERE, to_query: "Estació" }, true);
    expect("candidates" in to).toBe(true);
    expect(ids(to)).toHaveLength(2);
  });

  it("candidates without coordinates go last and are said to have none; all missing → no ordering claimed", () => {
    const some = storeOf([["SB_NOPOS", "Mercat", NaN, NaN, "SB_N"], ["SB_NEAR", "Mercat", 41.404, 2.175, "SB_M"]]);
    const r1 = resolvePlaces(ctxOf(some), { ...HERE, to_query: "Mercat" }, true).to as { candidates: { candidates: Array<{ stopId: string; distanceHint: string | null }> } };
    expect(r1.candidates.candidates.map((c) => [c.stopId, c.distanceHint])).toEqual([["SB_NEAR", "0.1 km from your location"], ["SB_NOPOS", "location not published"]]);
    const none = storeOf([["SB_N1", "Mercat", NaN, NaN, "SB_N"], ["SB_N2", "Mercat", NaN, NaN, "SB_M"]]);
    const r2 = resolvePlaces(ctxOf(none), { ...HERE, to_query: "Mercat" }, true).to as { candidates: { message: string } };
    expect(r2.candidates.message).toContain("None of them has published coordinates");
  });

  it("when the nearest is not the one meant, the best name matches stay listed and nothing is picked", () => {
    // The rider is in a small town that has its own "Francesc Macià" stop, but may mean the big interchange
    // (best by name, 20 km away), which must not fall out of the list behind ten nearer homonyms.
    const stops: S[] = [
      ["SR_HUB", "Francesc Macià", 41.39, 2.14, "SR_H"],
      ...Array.from({ length: 11 }, (_, i): S => [`SB_LOCAL${i}`, "Francesc Macià", 41.55 + 0.001 * i, 2.10, `SB_L${i}`]),
    ];
    const { to } = resolvePlaces(ctxOf(storeOf(stops)), { from_lat: 41.55, from_lon: 2.10, location_consent: true, to_query: "Francesc Macià" }, true);
    expect("candidates" in to).toBe(true);
    expect(ids(to)[0]).toBe("SB_LOCAL0");
    expect(ids(to)).toContain("SR_HUB");
    expect(ids(to)).toHaveLength(10);
  });

  it("a shared origin far from every candidate: listed by distance, but the answer says distance tells nothing", () => {
    const store = storeOf([["SB_A", "Rambla", 41.39, 2.17, "SB_A"], ["SB_B", "Rambla", 41.12, 1.25, "SB_B"]]);
    const { to } = resolvePlaces(ctxOf(store), { from_lat: 42.5, from_lon: 0.8, location_consent: true, to_query: "Rambla" }, true);
    expect((to as { candidates: { message: string } }).candidates.message).toMatch(/even the nearest is \d+\.\d km away, so distance does not tell which one is meant/);
  });

  it("a NAMED origin orders nothing (H2): the name order is kept", () => {
    const store = storeOf([...PLACA, ["SR_ORIGIN", "Origin Station", 41.3, 2.03, "SR_O"]]);
    const { from, to } = resolvePlaces(ctxOf(store), { from_stop_id: "SR_ORIGIN", to_query: "Plaça Catalunya" }, undefined);
    expect("place" in from).toBe(true);
    expect(ids(to)[0]).toBe("SB_TOWN1");
    expect((to as { candidates: { message: string } }).candidates.message).toContain("best first");
  });

  it("coordinates without consent are still refused before any ranking", () => {
    expect(() => resolvePlaces(ctxOf(storeOf(PLACA)), { from_lat: 41.4, from_lon: 2.17, to_query: "Plaça Catalunya" }, undefined)).toThrow(/location_consent=true/);
  });
});
