/**
 * Memory guard for streaming ingestion (review cycles 1–2). Generates a large synthetic feed
 * (≈2M stop_times rows ≈ 80 MB, plus a ≈280 MB shapes.txt that must be skipped) and ingests it in a
 * child process with a capped V8 heap, sampling peak V8 heap AND peak off-heap JS memory (Buffers /
 * ArrayBuffers). Budgets: heap, off-heap and RSS.
 *
 * What it catches, proven by negative controls run in the same test: keeping stop_times.txt
 * resident as one string (heap budget or heap-cap OOM) or as one Buffer streamed out in 1 MB slices
 * (off-heap budget — a Buffer lives outside the V8 heap, so the heap budget alone missed it).
 * It does not prove every possible non-streaming design fails (e.g. data parked in native memory).
 */
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HEAP_CAP_MB = 160;
/**
 * Budgets (measured 2026-12-12: peak heap ≈55 MB, peak RSS ≈360 MB — RSS is mostly SQLite's native
 * page cache and the external sorter that builds `connections`, not JS). The heap budget is the
 * sharp discriminator: a whole-file load of stop_times needs several hundred MB of V8 heap and
 * aborts under HEAP_CAP_MB. RSS is a coarse backstop and the input is sized well above it.
 */
const HEAP_BUDGET_MB = 100;
/**
 * Retained off-heap JS memory (external after a forced GC). Streaming measured 18–46 MB under load
 * (1 MB read chunks in flight); one resident copy of stop_times alone is ≈77 MB, so the budget sits
 * between the two.
 */
const OFFHEAP_BUDGET_MB = 64;
const RSS_BUDGET_MB = 450;
const TRIPS = 100_000;
const STOPS_PER_TRIP = 20;
const SHAPE_POINTS = 5_000_000;

let dir: string;
let feed: string;
let inputMB = 0;
let stopTimesMB = 0;

async function writeLines(path: string, header: string, n: number, line: (i: number) => string): Promise<void> {
  const ws = createWriteStream(path);
  ws.write(header + "\n");
  let buf = "";
  for (let i = 0; i < n; i++) {
    buf += line(i) + "\n";
    if (buf.length > 1 << 20) {
      if (!ws.write(buf)) await once(ws, "drain");
      buf = "";
    }
  }
  ws.write(buf);
  ws.end();
  await once(ws, "finish");
}

const hhmmss = (s: number) =>
  `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "tmcp-memguard-"));
  feed = join(dir, "feed");
  rmSync(feed, { recursive: true, force: true });
  (await import("node:fs")).mkdirSync(feed);
  writeFileSync(join(feed, "agency.txt"), "agency_id,agency_name,agency_url,agency_timezone\nA,Synthetic,https://example.invalid,Europe/Lisbon\n");
  writeFileSync(join(feed, "calendar.txt"), "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nS,1,1,1,1,1,1,1,20270101,20271231\n");
  await writeLines(join(feed, "routes.txt"), "route_id,agency_id,route_short_name,route_type", 50, (i) => `R${i},A,${i},3`);
  await writeLines(join(feed, "stops.txt"), "stop_id,stop_name,stop_lat,stop_lon", 1000, (i) => `ST${i},Stop ${i},${(38.7 + (i % 40) * 0.003).toFixed(5)},${(-9.2 + Math.floor(i / 40) * 0.003).toFixed(5)}`);
  await writeLines(join(feed, "trips.txt"), "route_id,service_id,trip_id,shape_id", TRIPS, (i) => `R${i % 50},S,T${i},SH${i % 50}`);
  await writeLines(join(feed, "stop_times.txt"), "trip_id,arrival_time,departure_time,stop_id,stop_sequence,shape_dist_traveled", TRIPS * STOPS_PER_TRIP, (k) => {
    const trip = Math.floor(k / STOPS_PER_TRIP);
    const seq = k % STOPS_PER_TRIP;
    const t = 5 * 3600 + (trip % 1000) * 60 + seq * 90;
    return `T${trip},${hhmmss(t)},${hhmmss(t)},ST${(trip * 7 + seq * 13) % 1000},${seq + 1},${seq * 500}.0`;
  });
  await writeLines(join(feed, "shapes.txt"), "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence,shape_dist_traveled", SHAPE_POINTS, (i) => `SH${i % 50},38.71234${i % 10000},-9.11234${i % 10000},${i},${i}.123456`);
  for (const f of ["stop_times.txt", "shapes.txt", "trips.txt"]) inputMB += statSync(join(feed, f)).size / 1048576;
  stopTimesMB = statSync(join(feed, "stop_times.txt")).size / 1048576;
}, 300_000);

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

interface ChildOut {
  ok: boolean;
  stopTimes: number;
  maxRssMB: number;
  heapPeakMB: number;
  offHeapPeakMB: number;
  residentControlItems: number;
  durationMs: number;
}
const CHILD = resolve(import.meta.dirname, "ingest-child.ts");
const childArgs = (dataDir: string, control?: string) => [`--max-old-space-size=${HEAP_CAP_MB}`, "--expose-gc", "--import", "tsx", CHILD, feed, dataDir, ...(control ? [control] : [])];
/** Budget violations of one run; empty = within budget. */
const violations = (o: ChildOut) =>
  [
    o.heapPeakMB >= HEAP_BUDGET_MB ? `heap ${o.heapPeakMB} MB` : null,
    o.offHeapPeakMB >= OFFHEAP_BUDGET_MB ? `off-heap ${o.offHeapPeakMB} MB` : null,
    o.maxRssMB >= RSS_BUDGET_MB ? `RSS ${o.maxRssMB} MB` : null,
  ].filter((v): v is string => v !== null);

function runAsync(control: string): Promise<{ status: number | null; stdout: string; stderr: string }> {
  return new Promise((done) => {
    const p = spawn(process.execPath, childArgs(join(dir, `data-${control}`), control));
    let stdout = "";
    let stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    // Keep the head (V8's fatal OOM message) and the tail; the stack in between can be huge.
    p.stderr.on("data", (d) => (stderr = stderr.length < 4000 ? stderr + d : stderr.slice(0, 4000) + "\n…\n" + String(d).slice(-2000)));
    p.on("close", (status) => done({ status, stdout, stderr }));
  });
}

describe("streaming ingest memory guard", () => {
  it("negative controls: a whole stop_times.txt kept resident (Buffer or string) fails the guard", async () => {
    const results = await Promise.all(["whole-file-buffer", "whole-file-string"].map(async (c) => ({ c, r: await runAsync(c) })));
    for (const { c, r } of results) {
      if (r.status !== 0) {
        // Crashing under the heap cap is a failure the guard reports too (the status check of the
        // real run) — but only count it when it is the heap OOM, not some unrelated error.
        console.warn(`[perf] control ${c}: child exited ${r.status} (V8 heap OOM)`);
        expect(r.stderr, `${c} failed for another reason`).toMatch(/heap out of memory|Reached heap limit/i);
        continue;
      }
      const o = JSON.parse(r.stdout.trim().split("\n").pop()!) as ChildOut;
      console.warn(`[perf] control ${c}: heap ${o.heapPeakMB} MB, off-heap ${o.offHeapPeakMB} MB, RSS ${o.maxRssMB} MB`);
      expect(o.residentControlItems, `${c}: the control hook did not engage`).toBeGreaterThanOrEqual(1);
      expect(violations(o), `${c} passed every budget: the guard would miss it`).not.toEqual([]);
    }
  }, 300_000);

  it(`ingests ≈${(TRIPS * STOPS_PER_TRIP) / 1e6}M stop_times under a ${HEAP_CAP_MB} MB heap cap within the RSS/heap budgets`, () => {
    const res = spawnSync(process.execPath, childArgs(join(dir, "data")), {
      encoding: "utf8",
      maxBuffer: 16 << 20,
    });
    expect(res.status, `child failed (OOM would show here):\n${res.stderr.slice(-2000)}`).toBe(0);
    const out = JSON.parse(res.stdout.trim().split("\n").pop()!) as ChildOut;
    console.warn(
      `[perf] synthetic ingest: input ${inputMB.toFixed(0)} MB (stop_times ${stopTimesMB.toFixed(0)} MB), ${out.stopTimes} stop_times in ${(out.durationMs / 1000).toFixed(1)} s, peak RSS ${out.maxRssMB} MB, peak heap ${out.heapPeakMB} MB, peak off-heap ${out.offHeapPeakMB} MB`,
    );
    expect(out.stopTimes).toBe(TRIPS * STOPS_PER_TRIP);
    expect(out.residentControlItems).toBe(0);
    expect(violations(out)).toEqual([]);
    // sanity: the input is well above what the capped heap could hold, and a resident stop_times
    // alone would exceed the off-heap budget
    expect(inputMB).toBeGreaterThan(2 * HEAP_CAP_MB);
    expect(stopTimesMB).toBeGreaterThan(OFFHEAP_BUDGET_MB * 1.1);
  });
});
