import { describe, expect, it } from "vitest";
import { disabledOperatorsByRegion, regionIdsFromEnv } from "../../src/mcp/runtime.js";
import { getRegion } from "../../src/regions/index.js";

const catalonia = getRegion("catalonia");
const madrid = getRegion("madrid");

describe("runtime configuration shared by deployments serving different regions", () => {
  it("an entry for a known region this process does not serve is skipped, even with one region", () => {
    expect(disabledOperatorsByRegion([catalonia], "fgc,madrid:emt-madrid").get("catalonia")).toEqual(["fgc"]);
    expect(disabledOperatorsByRegion([catalonia], "catalonia:fgc").get("catalonia")).toEqual(["fgc"]);
    expect(disabledOperatorsByRegion([madrid], "catalonia:fgc,emt-madrid").get("madrid")).toEqual(["emt-madrid"]);
  });

  it("still fails closed: a typo in an operator or region id stops startup", () => {
    expect(() => disabledOperatorsByRegion([catalonia], "fcg")).toThrow(/no served region has operator 'fcg'/);
    expect(() => disabledOperatorsByRegion([catalonia], "madird:emt-madrid")).toThrow(/madird:emt-madrid/);
    expect(() => disabledOperatorsByRegion([catalonia, madrid], "madrid:fgc")).toThrow(/madrid:fgc/);
  });

  it("a region listed twice is refused", () => {
    expect(() => regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid,catalonia" })).toThrow(/'catalonia' twice/);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: " catalonia , madrid " })).toEqual(["catalonia", "madrid"]);
  });
});
