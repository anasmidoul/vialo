import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { sharedIds } from "../../src/store/region-ids.js";
import { MADRID_FEED_OVERRIDES } from "../helpers/madrid-fixture.js";
import { SLICE_DIR } from "../helpers/store-fixture.js";

describe("region id overlap check (build step for several regions)", () => {
  it("passes for disjoint regions and names the shared ids otherwise", async () => {
    const dir = mkdtempSync(join(tmpdir(), "transit-mcp-region-ids-"));
    const renfe = { "renfe-cercanias": join(SLICE_DIR, "renfe-cercanias") };
    await ingestRegion({ region: { ...catalonia, staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "renfe-cercanias") }, dataDir: dir, offline: true, feedOverrides: renfe });
    await ingestRegion({ region: madrid, dataDir: dir, offline: true, feedOverrides: Object.fromEntries(madrid.staticFeeds.map((f) => [f.id, MADRID_FEED_OVERRIDES[f.id]!])) });
    expect(sharedIds(dir, ["catalonia", "madrid"])).toEqual([]);
    // A second region built from the same feed (same ids) must be refused.
    const twin = { ...catalonia, id: "twin", staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "renfe-cercanias") };
    await ingestRegion({ region: twin, dataDir: dir, offline: true, feedOverrides: renfe });
    const shared = sharedIds(dir, ["catalonia", "madrid", "twin"]);
    expect(shared.map((s) => [s.regions.join("+"), s.table])).toEqual([
      ["catalonia+twin", "stops"],
      ["catalonia+twin", "routes"],
      ["catalonia+twin", "trips"],
    ]);
    expect(shared[0]!.examples[0]).toMatch(/^ROD_/);
    expect(() => sharedIds(dir, ["catalonia", "valencia"])).toThrow(/No store built for region 'valencia'/);
  });
});
