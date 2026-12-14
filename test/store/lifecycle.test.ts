/** Ingest lifecycle: offline resolution, version reuse, pointer switch, pruning and StoreManager hot swap. */
import { cpSync, existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { readPointer } from "../../src/store/layout.js";
import { StoreManager } from "../../src/store/store-manager.js";
import { SLICE_DIR } from "../helpers/store-fixture.js";

/** A tiny region: only the Renfe slice (fast to build repeatedly). */
function renfeOnly(): RegionConfig {
  return { ...catalonia, id: "test-renfe", staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "renfe-cercanias") };
}

describe("ingest lifecycle", () => {
  it("refuses the network when offline and no local source exists", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-offline-"));
    delete process.env.TRANSIT_MCP_RENFE_GTFS_PATH;
    await expect(ingestRegion({ region: renfeOnly(), dataDir: dir, offline: true })).rejects.toThrow(/offline/);
  });

  it("uses the local-env source, reuses an identical version, switches and prunes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "tmcp-life-"));
    const feedDir = join(dir, "feed");
    cpSync(join(SLICE_DIR, "renfe-cercanias"), feedDir, { recursive: true });
    process.env.TRANSIT_MCP_RENFE_GTFS_PATH = feedDir;
    try {
      const region = renfeOnly();
      const a = await ingestRegion({ region, dataDir: dir, offline: true });
      expect(a.reused).toBe(false);
      expect(a.meta.feeds[0]!.source).toContain("TRANSIT_MCP_RENFE_GTFS_PATH");
      expect(readPointer(dir, region.id)?.storeVersion).toBe(a.storeVersion);

      const manager = new StoreManager(region.id, dir);
      const first = manager.current;
      expect(first.getStop("ROD_71801")).toBeDefined();
      const lease = manager.acquire();
      expect(manager.refreshIfChanged()).toBe(false);

      const again = await ingestRegion({ region, dataDir: dir, offline: true });
      expect(again.reused).toBe(true);
      expect(again.storeVersion).toBe(a.storeVersion);

      // change content → new version
      writeFileSync(join(feedDir, "transfers.txt"), "from_stop_id,to_stop_id,transfer_type,min_transfer_time\n");
      const b = await ingestRegion({ region, dataDir: dir, offline: true });
      expect(b.storeVersion).not.toBe(a.storeVersion);
      expect(readPointer(dir, region.id)?.storeVersion).toBe(b.storeVersion);

      // hot swap: the leased old store stays open until released
      expect(manager.refreshIfChanged()).toBe(true);
      expect(manager.currentVersion).toBe(b.storeVersion);
      expect(lease.store.getStop("ROD_71801")).toBeDefined();
      expect(manager.pendingRetired).toBe(1);
      lease.release();
      expect(manager.pendingRetired).toBe(0);
      expect(() => lease.store.getStop("ROD_71801")).toThrow();
      expect(await manager.use((s) => s.provenance().storeVersion)).toBe(b.storeVersion);

      writeFileSync(join(feedDir, "transfers.txt"), "from_stop_id,to_stop_id,transfer_type,min_transfer_time\n\n");
      const c = await ingestRegion({ region, dataDir: dir, offline: true, prune: true });
      const versions = readdirSync(join(dir, "store", region.id)).filter((n) => /^[0-9a-f]{12}$/.test(n));
      expect(versions.sort()).toEqual([b.storeVersion, c.storeVersion].sort());
      expect(c.pruned).toEqual([a.storeVersion]);
      expect(existsSync(c.dbPath)).toBe(true);
      manager.close();
    } finally {
      delete process.env.TRANSIT_MCP_RENFE_GTFS_PATH;
    }
  });
});
