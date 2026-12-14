/**
 * Child-process entry for the ingest memory guard (test/perf/ingest-memory.perf.test.ts).
 *   node --max-old-space-size=<MB> --import tsx test/perf/ingest-child.ts <feedDir> <dataDir> [whole-file-buffer|whole-file-string]
 * Run with --expose-gc. Prints one JSON line: peak RSS (process.resourceUsage().maxRSS), sampled peak
 * V8 heap, and peak RETAINED off-heap JS memory (process.memoryUsage().external — Buffers and
 * ArrayBuffers — sampled right after a forced full GC every 250 ms, so 1 MB stream chunks awaiting
 * collection do not count but a resident Buffer does).
 *
 * The optional third argument is a NEGATIVE CONTROL used only by the test: it makes the read of
 * stop_times.txt load the whole file first (as a Buffer or a string), keep it resident for the whole
 * ingest, and feed it to the parser in 1 MB slices — a non-streaming reader in disguise. The guard
 * must fail it.
 */
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { Readable } from "node:stream";
import type { RegionConfig } from "../../src/config/types.js";

const [feedDir, dataDir, control] = process.argv.slice(2);
if (!feedDir || !dataDir) throw new Error("usage: ingest-child <feedDir> <dataDir> [whole-file-buffer|whole-file-string]");

const resident: unknown[] = [];
if (control === "whole-file-buffer" || control === "whole-file-string") {
  const orig = fs.createReadStream;
  (fs as { createReadStream: unknown }).createReadStream = (p: fs.PathLike, o?: unknown) => {
    if (String(p).endsWith("stop_times.txt")) {
      const whole = control === "whole-file-string" ? fs.readFileSync(p, "utf8") : fs.readFileSync(p);
      resident.push(whole);
      const b = typeof whole === "string" ? Buffer.from(whole) : whole;
      return Readable.from(
        (function* () {
          for (let i = 0; i < b.length; i += 1 << 20) yield b.subarray(i, i + (1 << 20));
        })(),
      );
    }
    return orig(p, o as Parameters<typeof orig>[1]);
  };
  syncBuiltinESMExports();
} else if (control !== undefined) {
  throw new Error(`unknown control '${control}'`);
}
const { ingestRegion } = await import("../../src/store/ingest.js");

const region: RegionConfig = {
  id: "mem-guard",
  name: "synthetic memory guard",
  timezone: "Europe/Lisbon",
  bbox: [-10, 38, -8, 40],
  staticFeeds: [
    { id: "big", description: "synthetic", sources: [], idPrefix: null, trimFields: true, includeRouteIdPattern: null, excludeAgencyIds: [], hasFares: false, filterRationale: null },
  ],
  realtimeFeeds: [],
  operators: [],
  fares: null,
  planner: { walkSpeedMps: 1.3, walkDetourFactor: 1.25, footpathRadiusM: 300, footpathMaxNeighbours: 10, minTransferSeconds: 60, accessRadiusM: 600, maxTransfers: 3, searchWindowSeconds: 7200 },
};

const gc = (globalThis as { gc?: () => void }).gc;
if (!gc) throw new Error("run the ingest child with --expose-gc");
let heapPeak = 0;
let offHeapPeak = 0;
const sample = () => {
  heapPeak = Math.max(heapPeak, process.memoryUsage().heapUsed);
};
const sampleRetained = () => {
  gc();
  offHeapPeak = Math.max(offHeapPeak, process.memoryUsage().external);
};
const sampler = setInterval(sample, 20);
const retainedSampler = setInterval(sampleRetained, 250);
const t0 = Date.now();
const r = await ingestRegion({ region, dataDir, offline: true, feedOverrides: { big: feedDir } });
clearInterval(sampler);
clearInterval(retainedSampler);
sample();
process.stdout.write(
  JSON.stringify({
    ok: true,
    durationMs: Date.now() - t0,
    stopTimes: r.meta.totals.stopTimes,
    maxRssMB: Math.round(process.resourceUsage().maxRSS / 1024),
    heapPeakMB: Math.round(heapPeak / 1048576),
    offHeapPeakMB: Math.round(offHeapPeak / 1048576),
    residentControlItems: resident.length,
  }) + "\n",
);
