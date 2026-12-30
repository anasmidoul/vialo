import { describe as group, expect, it } from "vitest";
import { assess, configuredItems, describe, exitCodeOf, namesMetro } from "../../scripts/check-madrid-sources.js";
import { madrid } from "../../src/regions/madrid.js";

// Invented ArcGIS items (ids and dates), shaped like the public search answer.
const item = (id: string, title: string) => ({ id, title, type: "CSV Collection", modified: Date.UTC(2026, 11, 11) });
const BUS = item("a".repeat(32), "GTFS Red de Autobuses Interurbanos");
const ML = item("b".repeat(32), "GTFS Red de Metro Ligero");
const NOW = new Date("2026-12-17T12:00:00Z");

group("check:madrid-sources", () => {
  it("Metro, not Metro Ligero, is a candidate", () => {
    expect(namesMetro("GTFS Red de Metro")).toBe(true);
    expect(namesMetro("Metro de Madrid GTFS")).toBe(true);
    expect(namesMetro("GTFS Red de Metro Ligero")).toBe(false);
    expect(namesMetro("GTFS Red de Autobuses Urbanos")).toBe(false);
  });

  it("no Metro item and the expired one private: exit 0, each configured item with its date", () => {
    const r = assess([BUS, ML, item("c".repeat(32), "Datos abiertos: Elementos de la Red de Metro")], "private", [{ feedId: "crtm-interurbanos", itemId: BUS.id }], NOW);
    expect(r.metroCandidates).toEqual([]);
    expect(r.gtfsItems.map((i) => i.title)).toEqual([BUS.title, ML.title]); // the Metro feature service is not a GTFS item
    expect(exitCodeOf(r)).toBe(0);
    expect(describe(r)).toContain('- crtm-interurbanos: "GTFS Red de Autobuses Interurbanos" last modified 2026-12-11T00:00:00.000Z.');
  });

  it("a GTFS item naming Metro, or the expired item public again, exits 2 with an ACTION line", () => {
    const metro = item("d".repeat(32), "GTFS Red de Metro");
    const r = assess([BUS, metro], "private", [], NOW);
    expect(r.metroCandidates).toEqual([metro]);
    expect(exitCodeOf(r)).toBe(2);
    expect(describe(r).join("\n")).toMatch(/ACTION: GTFS item\(s\) naming Metro: "GTFS Red de Metro"/);
    expect(exitCodeOf(assess([BUS], "public", [], NOW))).toBe(2);
  });

  it("a configured item missing from the owner's items is an ACTION line", () => {
    expect(describe(assess([], "private", [{ feedId: "crtm-urbanos", itemId: "e".repeat(32) }], NOW)).join("\n")).toContain("ACTION: crtm-urbanos");
  });

  it("finds the Madrid region's ArcGIS items (CRTM buses, Metro Ligero and its copy of EMT's)", () => {
    expect(configuredItems(madrid.staticFeeds).map((c) => c.feedId)).toEqual(["crtm-interurbanos", "crtm-urbanos", "crtm-metro-ligero", "emt"]);
  });
});
