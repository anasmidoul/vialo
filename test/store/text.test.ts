import { describe, expect, it } from "vitest";
import { interpolateTrip } from "../../src/store/ingest.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { compileVocabulary, EMPTY_VOCABULARY, haversineM, isGenericToken, nameTokens, normalizeName } from "../../src/store/text.js";

const CAT = compileVocabulary(catalonia.stopNameVocabulary);

describe("name normalization", () => {
  it("strips accents, case and punctuation and expands the region's abbreviations (Catalonia)", () => {
    expect(normalizeName("Pl. Catalunya", CAT)).toBe("placa catalunya");
    expect(normalizeName("PLAÇA DE CATALUNYA", CAT)).toBe("placa de catalunya");
    expect(normalizeName("Plaza Cataluña", CAT)).toBe("placa catalunya");
    expect(normalizeName("Av. Paral·lel", CAT)).toBe("avinguda parallel");
    expect(nameTokens("Sant Adrià - Pg. Marítim", CAT)).toEqual(["sant", "adria", "passeig", "maritim"]);
    expect(nameTokens("  ", CAT)).toEqual([]);
    expect(isGenericToken("placa", CAT)).toBe(true);
  });

  it("generic default: no folding and no generic tokens, only accent/case/punctuation normalization", () => {
    expect(compileVocabulary(undefined)).toBe(EMPTY_VOCABULARY);
    expect(normalizeName("Pl. Catalunya")).toBe("pl catalunya");
    expect(normalizeName("Av. Paral·lel")).toBe("av parallel");
    expect(nameTokens("Plaza de España")).toEqual(["plaza", "de", "espana"]);
    for (const t of ["placa", "carrer", "de", "la"]) expect(isGenericToken(t)).toBe(false);
  });
});

describe("haversineM", () => {
  it("measures ~1.11 km per 0.01° of latitude", () => {
    expect(haversineM(41.38, 2.17, 41.39, 2.17)).toBeCloseTo(1112, -1);
  });
});

describe("interpolateTrip", () => {
  it("sorts, fills and interpolates untimed rows, drops untimed ends", () => {
    const r = interpolateTrip([
      { seq: 3, arr: null, dep: null, stopId: "c", dist: null },
      { seq: 1, arr: 100, dep: 100, stopId: "a", dist: null },
      { seq: 2, arr: null, dep: null, stopId: "b", dist: null },
      { seq: 4, arr: 400, dep: null, stopId: "d", dist: null },
      { seq: 5, arr: null, dep: null, stopId: "e", dist: null },
    ]);
    expect(r.rows.map((x) => [x.seq, x.arr, x.dep])).toEqual([
      [1, 100, 100],
      [2, 200, 200],
      [3, 300, 300],
      [4, 400, 400],
    ]);
    expect(r.interpolated).toBe(2);
    expect(r.rows.map((x) => x.interpolated)).toEqual([false, true, true, false]);
    expect(r.dropped).toBe(1);
  });
  it("uses shape_dist_traveled when available", () => {
    const r = interpolateTrip([
      { seq: 1, arr: 0, dep: 0, stopId: "a", dist: 0 },
      { seq: 2, arr: null, dep: null, stopId: "b", dist: 900 },
      { seq: 3, arr: 100, dep: 100, stopId: "c", dist: 1000 },
    ]);
    expect(r.rows[1]!.dep).toBe(90);
  });
});
