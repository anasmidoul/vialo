import { describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { groupLines } from "../../src/stops/resolve.js";
import type { LineAtStop } from "../../src/stops/types.js";

// SYNTHETIC lines: "ld" publishes one route per origin–destination pair (Renfe AV/LD style), "rod" real lines.
const region = { operators: [{ id: "ld", groupLinesByShortName: true }, { id: "rod" }] } as unknown as RegionConfig;
const line = (routeId: string, operatorId: string, shortName: string | null, directions: LineAtStop["directions"], longName: string | null = null): LineAtStop => ({
  routeId,
  shortName,
  longName,
  mode: "rail",
  routeType: 2,
  operatorId,
  operatorName: operatorId.toUpperCase(),
  agencyName: operatorId,
  color: null,
  directions,
});

describe("lines_at_stop: origin–destination routes of one product are one line", () => {
  it("groups the flagged operator's routes by mode and short name, keeps every destination and route id, in first-route order", () => {
    const out = groupLines(region, [
      line("LD_A_B_AVE", "ld", "AVE", [{ directionId: null, destinations: ["Madrid"] }]),
      line("ROD_R2_1", "rod", "R2", [{ directionId: 0, destinations: ["Aeroport"] }], "Sant Vicenç - Maçanet"),
      line("LD_A_C_AVE", "ld", "AVE", [{ directionId: null, destinations: ["Sevilla", "Madrid"] }]),
      line("LD_A_D_IC", "ld", "Intercity", [{ directionId: null, destinations: ["Vigo"] }]),
      line("LD_A_E_AVE", "ld", "AVE", []),
      line("ROD_R2_2", "rod", "R2", [{ directionId: 1, destinations: ["Maçanet"] }], "Maçanet - Sant Vicenç"),
      line("LD_NO_NAME", "ld", null, []),
    ]);
    expect(out.map((l) => [l.routeId, l.shortName])).toEqual([
      ["LD_A_B_AVE", "AVE"],
      ["ROD_R2_1", "R2"],
      ["LD_A_D_IC", "Intercity"],
      ["ROD_R2_2", "R2"],
      ["LD_NO_NAME", null],
    ]);
    const ave = out[0]!;
    expect(ave.routeIds).toEqual(["LD_A_B_AVE", "LD_A_C_AVE", "LD_A_E_AVE"]);
    expect(ave.directions).toEqual([{ directionId: null, destinations: ["Madrid", "Sevilla"] }]);
    // Not flagged: an operator's real lines (and their long names) stay as they are, with no routeIds.
    expect(out[1]).toMatchObject({ longName: "Sant Vicenç - Maçanet" });
    expect(out[1]!.routeIds).toBeUndefined();
    expect(out[4]!.routeIds).toBeUndefined();
  });

  it("is a no-op for a region without a flagged operator, and never changes its input", () => {
    const input = [line("X1", "rod", "R1", [{ directionId: 0, destinations: ["A"] }]), line("X2", "rod", "R1", [])];
    expect(groupLines({ operators: [{ id: "rod" }] } as unknown as RegionConfig, input)).toBe(input);
    const flagged = [line("L1", "ld", "AVE", [{ directionId: null, destinations: ["A"] }]), line("L2", "ld", "AVE", [{ directionId: null, destinations: ["B"] }])];
    groupLines(region, flagged);
    expect(flagged[0]!.directions[0]!.destinations).toEqual(["A"]);
    expect(flagged[0]!.routeIds).toBeUndefined();
  });
});

describe("lines_at_stop: a route no operator owns joins the grouped line of the same name", () => {
  // SYNTHETIC: REG_ stands for ATM's copies of Renfe regionals, which no operator of the region owns.
  const flagged = { operators: [{ id: "ld", groupLinesByShortName: true }, { id: "rod", groupLinesByShortName: true }, { id: "bus" }] } as unknown as RegionConfig;

  it("merges into the one grouped line of that mode and name, keeping its route id and destinations", () => {
    const out = groupLines(
      flagged,
      [
        { ...line("REG_R13", "rod", "R13", [{ directionId: null, destinations: ["Lleida Pirineus"] }], "Barcelona - Lleida"), color: "e94699" },
        { ...line("ROD_R13_1", "rod", "R13", [{ directionId: 0, destinations: ["Vinaixa"] }], "Lleida - Vinaixa"), color: "146520" },
        { ...line("ROD_R13_2", "rod", "R13", [], "Lleida - Vinaixa"), color: "146520" },
      ],
      new Set(["REG_R13"]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.routeIds).toEqual(["ROD_R13_1", "ROD_R13_2", "REG_R13"]);
    // The copy does not override the operator's own name and colour.
    expect(out[0]).toMatchObject({ routeId: "ROD_R13_1", longName: "Lleida - Vinaixa", color: "146520" });
    expect(out[0]!.directions).toEqual([
      { directionId: 0, destinations: ["Vinaixa"] },
      { directionId: null, destinations: ["Lleida Pirineus"] },
    ]);
  });

  it("stays as it is with no grouped line of that name, another mode, or two candidates", () => {
    const unowned = new Set(["REG_R17", "REG_BUS", "REG_X"]);
    const out = groupLines(
      flagged,
      [
        line("REG_R17", "rod", "R17", [{ directionId: null, destinations: ["Salou"] }]),
        { ...line("REG_BUS", "bus", "R2", []), routeType: 3, mode: "bus" },
        line("ROD_R2", "rod", "R2", []),
        line("LD_X", "ld", "X", []),
        line("ROD_X", "rod", "X", []),
        line("REG_X", "rod", "X", []),
      ],
      unowned,
    );
    expect(out.map((l) => l.routeId)).toEqual(["REG_R17", "REG_BUS", "ROD_R2", "LD_X", "ROD_X", "REG_X"]);
    expect(out[0]!.routeIds).toBeUndefined();
    expect(out[2]!.routeIds).toEqual(["ROD_R2"]);
  });
});

describe("Rodalies grouping is national only", () => {
  it("is on for the spain region's Rodalies and Renfe AV/LD, off in catalonia and madrid", async () => {
    const { spain } = await import("../../src/regions/spain.js");
    const { catalonia } = await import("../../src/regions/catalonia.js");
    const { madrid } = await import("../../src/regions/madrid.js");
    const flaggedIn = (r: RegionConfig) => r.operators.filter((o) => o.groupLinesByShortName).map((o) => o.id).sort();
    expect(flaggedIn(spain)).toEqual(["renfe-ld", "renfe-rodalies"]);
    expect(flaggedIn(catalonia)).toEqual([]);
    expect(flaggedIn(madrid)).toEqual([]);
  });
});
