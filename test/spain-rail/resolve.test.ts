/**
 * resolve_stop for the national station list (Renfe fixture, CC BY 4.0): towns with several stations,
 * Renfe's commercial groups (COMUN, explicitly not proof of one place), aliases, accent folding and
 * typo suggestions. Never a silent choice.
 */
import { describe, expect, it } from "vitest";
import { catalonia } from "../../src/regions/catalonia.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { boundedLevenshtein, respell } from "../../src/stops/places.js";
import type { StaticStore } from "../../src/store/types.js";
import { resolveStop } from "../../src/stops/resolve.js";
import { samePole } from "../../src/stops/util.js";
import { spainRailTrains } from "../helpers/spain-rail-fixture.js";

async function resolve(query: string) {
  const { store, realtime } = await spainRailTrains();
  return resolveStop({ store, realtime, region: spainRail }, { query });
}
const names = (r: Awaited<ReturnType<typeof resolve>>) => r.candidates.map((c) => c.name);

describe("national stations", () => {
  it("Atocha: the high-speed and the Cercanías stations are different places → ambiguous, never picked", async () => {
    const r = await resolve("Atocha");
    expect(r.status).toBe("ambiguous");
    expect(names(r)).toEqual(expect.arrayContaining(["Madrid-Puerta de Atocha-Almudena Grandes", "Madrid-Atocha Cercanías"]));
    // The Cercanías station is one stop, whichever Renfe file serves it.
    const cer = r.candidates.filter((c) => c.name === "Madrid-Atocha Cercanías");
    expect(cer).toHaveLength(1);
    expect(new Set(cer[0]!.operatorStops.map((o) => o.stopId))).toEqual(new Set(["ROD_18000"]));
  });

  it("a station id served by several operators lists each operator's own lines, not all under the first", async () => {
    const r = await resolve("Atocha");
    const stop = r.candidates.find((c) => c.name === "Madrid-Atocha Cercanías")!.operatorStops[0]!;
    const groups = new Map(stop.lineGroups!.map((g) => [g.operatorName, g.lines]));
    const cercanias = groups.get("Cercanías Madrid (Renfe)")!;
    expect(cercanias.length).toBeGreaterThan(0);
    expect(cercanias.every((l) => /^C/.test(l))).toBe(true);
    expect(groups.size).toBeGreaterThan(1);
    expect(r.summary).toMatch(/Madrid-Atocha Cercanías \[ROD_18000\] — [^;]+; Cercanías Madrid \(Renfe\): C/);
  });

  it("a town with several stations: the town list and Renfe's commercial group (with its caveat)", async () => {
    const r = await resolve("Zaragoza");
    expect(r.status).toBe("ambiguous");
    const g = r.placeGroups![0]!;
    expect(g.municipality).toBe("Zaragoza");
    expect(g.stations.map((s) => s.name)).toEqual(expect.arrayContaining(["Zaragoza Delicias", "Zaragoza-Portillo"]));
    const comun = g.commercialGroups.find((c) => c.group === "ZARAG")!;
    expect(comun.meaning).toMatch(/not/i);
  });

  it("one name match is still not 'resolved' when the town named has other stations", async () => {
    const r = await resolve("Sevilla");
    expect(names(r)).toEqual(["Sevilla-Santa Justa"]);
    expect(r.status).toBe("ambiguous");
    expect(r.placeGroups![0]!.stations.length).toBeGreaterThan(1);
    // A station named in full is resolved.
    expect((await resolve("Zaragoza Delicias")).status).toBe("resolved");
  });

  it("accents and case are ignored", async () => {
    const a = await resolve("cordoba");
    const b = await resolve("CÓRDOBA");
    expect(names(a)).toEqual(names(b));
    expect(names(a).some((n) => n.startsWith("Córdoba"))).toBe(true);
  });

  it("aliases and region spellings: Donostia, Lérida", async () => {
    const d = await resolve("Donostia");
    expect(names(d).concat(d.suggestions.map((s) => s.name)).some((n) => /San Sebasti/.test(n))).toBe(true);
    const l = await resolve("Lerida");
    expect(names(l)).toContain("Lleida-Pirineus");
    expect(l.placeGroups?.[0]?.municipality).toBe("Lleida");
  });

  it("a misspelling gets 'did you mean', not a guess", async () => {
    const r = await resolve("Zaragosa");
    expect(r.status).toBe("not-found");
    expect(r.searchedAs).toEqual({ query: "zaragoza", reason: "spelling" });
    expect(r.suggestions.length).toBeGreaterThan(0);
    expect(r.message).toMatch(/zaragoza/i);
  });

  it("two words equally close is a guess, never a spelling ('gerona': girona or garona)", () => {
    const vocab = (words: string[]) => ({ nameTokenVocabulary: () => words }) as unknown as StaticStore;
    expect(respell(catalonia, vocab(["girona", "garona"]), "Gerona")).toBeNull();
    expect(respell(catalonia, vocab(["girona", "lleida"]), "Gerona")).toBe("girona");
  });

  it("nonsense finds nothing and suggests nothing", async () => {
    const r = await resolve("Qwxzptlk");
    expect(r.status).toBe("not-found");
    expect(r.candidates).toEqual([]);
    expect(r.searchedAs).toBeUndefined();
  });

  it("one station is one stop: no twin to merge, and two different stations are never one pole", async () => {
    const { store } = await spainRailTrains();
    const pole = (id: string) => samePole(spainRail, store, store.getStop(id)!).map((s) => s.stopId).sort();
    expect(store.getStop("LD_18000")).toBeUndefined();
    expect(store.getStop("CER_18000")).toBeUndefined();
    expect(pole("ROD_18000")).toEqual([]);
    expect(pole("ROD_60000")).not.toContain("ROD_18000");
  });
});

describe("boundedLevenshtein", () => {
  it("counts edits and stops past the bound", () => {
    expect(boundedLevenshtein("zaragosa", "zaragoza", 2)).toBe(1);
    expect(boundedLevenshtein("lleida", "lleida", 1)).toBe(0);
    expect(boundedLevenshtein("girona", "gerona", 1)).toBe(1);
    expect(boundedLevenshtein("madrid", "malaga", 2)).toBeGreaterThan(2);
    expect(boundedLevenshtein("a", "abcdef", 2)).toBeGreaterThan(2);
  });
});
