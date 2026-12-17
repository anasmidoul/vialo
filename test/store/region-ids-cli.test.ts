/**
 * The region id overlap check as the Vercel build runs it (scripts/vercel-build.sh):
 *   node dist/src/store/region-ids.js <dataDir> <regionId> <regionId> [...]
 * Its exit code is what fails the build: 0 disjoint, 1 shared ids, 2 usage. A missing store must fail too.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { MADRID_FEED_OVERRIDES } from "../helpers/madrid-fixture.js";
import { SLICE_DIR } from "../helpers/store-fixture.js";

const run = (...args: string[]) => {
  const r = spawnSync(process.execPath, ["--import", "tsx", resolve("src/store/region-ids.ts"), ...args], { encoding: "utf8" });
  return { code: r.status, stderr: r.stderr };
};

describe("region-ids CLI exit codes", () => {
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "transit-mcp-region-ids-cli-"));
    const renfeOnly = { ...catalonia, staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "renfe-cercanias") };
    const renfe = { "renfe-cercanias": join(SLICE_DIR, "renfe-cercanias") };
    await ingestRegion({ region: renfeOnly, dataDir: dir, offline: true, feedOverrides: renfe });
    await ingestRegion({ region: { ...renfeOnly, id: "twin" }, dataDir: dir, offline: true, feedOverrides: renfe });
    await ingestRegion({ region: madrid, dataDir: dir, offline: true, feedOverrides: Object.fromEntries(madrid.staticFeeds.map((f) => [f.id, MADRID_FEED_OVERRIDES[f.id]!])) });
  }, 60_000);

  it("0 when the regions are disjoint", () => {
    const r = run(dir, "catalonia", "madrid");
    expect(r).toMatchObject({ code: 0 });
    expect(r.stderr).toMatch(/region ids disjoint: catalonia, madrid/);
  });

  it("1 with every overlapping pair named, also when the overlap is not between the first two", () => {
    const r = run(dir, "catalonia", "madrid", "twin");
    expect(r.code).toBe(1);
    for (const table of ["stops", "routes", "trips"]) expect(r.stderr).toMatch(new RegExp(`catalonia and twin share \\d+ ${table} id\\(s\\), e\\.g\\. `));
    expect(r.stderr).not.toMatch(/madrid and/);
  });

  it("2 on usage errors (fewer than two regions)", () => {
    expect(run().code).toBe(2);
    expect(run(dir, "catalonia").code).toBe(2);
  });

  it("non-zero when a listed region has no store (never a silent pass)", () => {
    const r = run(dir, "catalonia", "valencia");
    expect(r.code).not.toBe(0);
    expect(r.stderr).toMatch(/No store built for region 'valencia'/);
  });
});
