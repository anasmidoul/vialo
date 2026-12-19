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
