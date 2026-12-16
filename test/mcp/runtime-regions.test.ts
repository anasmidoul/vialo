/**
 * Region settings from the environment (src/mcp/runtime.ts) beyond test/mcp/router.test.ts: list parsing, the
 * TRANSIT_MCP_REGION / TRANSIT_MCP_REGIONS agreement rule, what runtimeFromEnv builds, and the per-region split of
 * TRANSIT_MCP_REALTIME_DISABLED_OPERATORS.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { AppContext } from "../../src/mcp/context.js";
import { RegionRouter } from "../../src/mcp/router.js";
import { disabledOperatorsByRegion, regionIdsFromEnv, runtimeFromEnv } from "../../src/mcp/runtime.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";

const dataDir = () => mkdtempSync(join(tmpdir(), "transit-mcp-runtime-regions-"));

describe("regionIdsFromEnv", () => {
  it("trims, drops empty items and keeps the order (first = default)", () => {
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "  madrid ,catalonia  " })).toEqual(["madrid", "catalonia"]);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: ",catalonia,,madrid," })).toEqual(["catalonia", "madrid"]);
  });

  it("an empty or blank list falls back to TRANSIT_MCP_REGION, then Catalonia", () => {
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "" })).toEqual(["catalonia"]);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: " , ", TRANSIT_MCP_REGION: "madrid" })).toEqual(["madrid"]);
  });

  it("passes duplicates and unknown ids through (runtimeFromEnv refuses them)", () => {
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,catalonia" })).toEqual(["catalonia", "catalonia"]);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,valencia" })).toEqual(["catalonia", "valencia"]);
  });

  it("both variables: they must agree on the default region", () => {
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "madrid,catalonia", TRANSIT_MCP_REGION: "madrid" })).toEqual(["madrid", "catalonia"]);
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "madrid", TRANSIT_MCP_REGION: "madrid" })).toEqual(["madrid"]);
    expect(() => regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "madrid", TRANSIT_MCP_REGION: "catalonia" })).toThrow(/disagrees/);
    // A region listed but not first still disagrees: TRANSIT_MCP_REGION names the default.
    expect(() => regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid", TRANSIT_MCP_REGION: "madrid" })).toThrow(/first entry is the default/);
    // An empty TRANSIT_MCP_REGION (a blank project setting) is "unset".
    expect(regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "madrid,catalonia", TRANSIT_MCP_REGION: "" })).toEqual(["madrid", "catalonia"]);
  });

  it("TRANSIT_MCP_REGION is compared untrimmed (a stray space disagrees)", () => {
    // Pins current behaviour: the list is trimmed, the single variable is not.
    expect(() => regionIdsFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid", TRANSIT_MCP_REGION: "catalonia " })).toThrow(/disagrees/);
  });
});

describe("runtimeFromEnv", () => {
  it("one region (either variable) builds a plain AppContext, several a RegionRouter in the listed order", () => {
    const dir = dataDir();
    for (const env of [{}, { TRANSIT_MCP_REGION: "madrid" }, { TRANSIT_MCP_REGIONS: "madrid" }, { TRANSIT_MCP_REGIONS: " madrid , " }]) {
      const rt = runtimeFromEnv({ ...env, TRANSIT_MCP_DATA_DIR: dir });
      expect(rt.ctx).toBeInstanceOf(AppContext);
      expect(rt.contexts).toHaveLength(1);
    }
    const rt = runtimeFromEnv({ TRANSIT_MCP_REGIONS: "madrid,catalonia", TRANSIT_MCP_DATA_DIR: dir });
    expect(rt.ctx).toBeInstanceOf(RegionRouter);
    expect((rt.ctx as RegionRouter).regionIds).toEqual(["madrid", "catalonia"]);
    expect(rt.ctx.region.id).toBe("madrid");
    expect(rt.contexts.map((c) => c.region.id)).toEqual(["madrid", "catalonia"]);
  });

  it("refuses a duplicate or unknown region at startup", () => {
    const dir = dataDir();
    expect(() => runtimeFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid,catalonia", TRANSIT_MCP_DATA_DIR: dir })).toThrow(/listed twice/);
    expect(() => runtimeFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,valencia", TRANSIT_MCP_DATA_DIR: dir })).toThrow(/Unknown region 'valencia'/);
    expect(() => runtimeFromEnv({ TRANSIT_MCP_REGION: "valencia", TRANSIT_MCP_DATA_DIR: dir })).toThrow(/Unknown region 'valencia'/);
  });

  it("several regions: a disabled-operator typo stops startup; one region keeps the RealtimeService's own check", () => {
    const dir = dataDir();
    expect(() => runtimeFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid", TRANSIT_MCP_DATA_DIR: dir, TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fcg" })).toThrow(
      /no served region has operator 'fcg'/,
    );
    expect(() => runtimeFromEnv({ TRANSIT_MCP_REGIONS: "catalonia,madrid", TRANSIT_MCP_DATA_DIR: dir, TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc,madrid:emt-madrid" })).not.toThrow();
    // With one region, "region:op" is not a syntax: the id is checked later, against that region (as before).
    expect(() => runtimeFromEnv({ TRANSIT_MCP_DATA_DIR: dir, TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" })).not.toThrow();
  });
});

describe("disabledOperatorsByRegion", () => {
  it("every served region gets an entry, empty when nothing is disabled", () => {
    const m = disabledOperatorsByRegion([catalonia, madrid], undefined);
    expect([...m.entries()]).toEqual([
      ["catalonia", []],
      ["madrid", []],
    ]);
    expect([...disabledOperatorsByRegion([catalonia, madrid], " , ").values()]).toEqual([[], []]);
  });

  it("region:op with spaces, several entries per region", () => {
    const m = disabledOperatorsByRegion([catalonia, madrid], " catalonia : fgc , amb, madrid:emt-madrid , madrid: metro-ligero ");
    expect(m.get("catalonia")).toEqual(["fgc", "amb"]);
    expect(m.get("madrid")).toEqual(["emt-madrid", "metro-ligero"]);
  });

  it("a bare id applies to every region that has it; region:op only to that one", () => {
    const twin: RegionConfig = { ...catalonia, id: "twin", name: "Twin" };
    const bare = disabledOperatorsByRegion([catalonia, madrid, twin], "fgc");
    expect(bare.get("catalonia")).toEqual(["fgc"]);
    expect(bare.get("twin")).toEqual(["fgc"]);
    expect(bare.get("madrid")).toEqual([]);
    const scoped = disabledOperatorsByRegion([catalonia, madrid, twin], "twin:fgc");
    expect(scoped.get("catalonia")).toEqual([]);
    expect(scoped.get("twin")).toEqual(["fgc"]);
  });

  it("fails closed: an unknown region, an operator of another region, or an empty half", () => {
    for (const bad of ["valencia:fgc", "madrid:fgc", "catalonia:emt-madrid", "madrid:", ":fgc", "nope"]) {
      expect(() => disabledOperatorsByRegion([catalonia, madrid], bad), bad).toThrow(/TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: no served region has operator/);
    }
    // One bad entry among good ones still stops startup.
    expect(() => disabledOperatorsByRegion([catalonia, madrid], "fgc,emt-madird")).toThrow(/'emt-madird'/);
  });
});
