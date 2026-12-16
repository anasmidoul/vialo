/**
 * composeRegion: a region is its network modules plus shared settings. Ambiguity is refused (two modules
 * defining one feed, operator, credit, vocabulary fold, fare system or station register), and a region can
 * keep the exact order its answers have always used.
 */
import { describe, expect, it } from "vitest";
import { composeRegion, type NetworkModule, type RegionBase } from "../../src/regions/compose.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { validateRegion } from "../../src/regions/index.js";
import { madrid } from "../../src/regions/madrid.js";
import { cataloniaNetwork } from "../../src/regions/networks/catalonia.js";
import { rodaliesNetwork } from "../../src/regions/networks/rodalies.js";
import { spainRail } from "../../src/regions/spain-rail.js";

const base: RegionBase = {
  id: "test",
  name: "Test",
  timezone: "Europe/Madrid",
  bbox: [0, 0, 1, 1],
  planner: catalonia.planner,
};

describe("composeRegion", () => {
  it("the shipped regions are valid compositions", () => {
    for (const r of [catalonia, madrid, spainRail]) expect(() => validateRegion(r)).not.toThrow();
  });

  it("Catalonia keeps the order its answers always had (Renfe first among operators, ATM first among feeds and credits)", () => {
    expect(catalonia.operators.map((o) => o.id)).toEqual(["renfe-rodalies", "fgc", "tmb", "tram", "amb", "sagales"]);
    expect(catalonia.staticFeeds.map((f) => f.id)).toEqual(["atm", "renfe-cercanias"]);
    expect(catalonia.attribution?.map((a) => a.id)).toEqual(["mitrams", "atm", "renfe", "fgc", "amb", "tmb"]);
  });

  it("refuses two modules defining the same feed, operator or credit", () => {
    const reworded = { ...rodaliesNetwork, id: "copy", attribution: rodaliesNetwork.attribution!.map((a) => ({ ...a, text: "Other wording." })) };
    expect(() => composeRegion(base, [rodaliesNetwork, reworded])).toThrow(
      /static feed 'renfe-cercanias' is defined by both module 'rodalies' and module 'copy'[\s\S]*operator 'renfe-rodalies'[\s\S]*credit 'renfe'/,
    );
  });

  it("merges a credit two modules give with the same wording, naming the feeds and operators of both", () => {
    const a: NetworkModule = { id: "a", attribution: [{ id: "c", text: "T", url: null, staticFeedIds: ["fa"], realtimeOperatorIds: [] }] };
    const b: NetworkModule = { id: "b", attribution: [{ id: "c", text: "T", url: null, staticFeedIds: ["fb"], realtimeOperatorIds: ["ob"] }] };
    expect(composeRegion(base, [a, b]).attribution).toEqual([{ id: "c", text: "T", url: null, staticFeedIds: ["fa", "fb"], realtimeOperatorIds: ["ob"] }]);
  });

  it("a region vocabulary replaces the modules' (no merge, no conflict)", () => {
    const a: NetworkModule = { id: "a", stopNameVocabulary: { folds: { pl: "placa" }, genericTokens: [] } };
    const b: NetworkModule = { id: "b", stopNameVocabulary: { folds: { pl: "plaza" }, genericTokens: [] } };
    const own = { folds: { pl: "placa", plaza: "placa" }, genericTokens: ["de"] };
    expect(composeRegion({ ...base, stopNameVocabulary: own }, [a, b]).stopNameVocabulary).toEqual(own);
  });

  it("refuses a vocabulary fold with two meanings, and merges the rest", () => {
    const a: NetworkModule = { id: "a", stopNameVocabulary: { folds: { pl: "placa", av: "avinguda" }, genericTokens: ["de"] } };
    const b: NetworkModule = { id: "b", stopNameVocabulary: { folds: { pl: "plaza" }, genericTokens: ["del"] } };
    expect(() => composeRegion(base, [a, b])).toThrow(/vocabulary fold 'pl' is 'placa' in module 'a' and 'plaza' in module 'b'/);
    const c: NetworkModule = { id: "c", stopNameVocabulary: { folds: { av: "avinguda", gta: "glorieta" }, genericTokens: ["de", "la"] } };
    expect(composeRegion(base, [a, c]).stopNameVocabulary).toEqual({ folds: { pl: "placa", av: "avinguda", gta: "glorieta" }, genericTokens: ["de", "la"] });
  });

  it("refuses two fare systems", () => {
    expect(() => composeRegion(base, [cataloniaNetwork, { id: "other", fares: cataloniaNetwork.fares }])).toThrow(/fares is defined by several modules \(catalonia, other\)/);
  });

  it("appends module transfer buffers to the region's, and adds no empty optional fields", () => {
    const r = composeRegion({ ...base, planner: { ...base.planner, transferBuffers: [{ routeIdPattern: "^A", seconds: 60, reason: "a" }] } }, [
      { id: "m", transferBuffers: [{ routeIdPattern: "^B", seconds: 90, reason: "b" }] },
    ]);
    expect(r.planner.transferBuffers?.map((b) => b.routeIdPattern)).toEqual(["^A", "^B"]);
    expect(Object.keys(r)).not.toContain("coverageNotes");
    expect(r.fares).toBeNull();
  });
});
