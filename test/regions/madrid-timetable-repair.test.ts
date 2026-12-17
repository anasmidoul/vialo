/**
 * Timetable repairs for CRTM feeds (store/repair.ts; coverage audit F14–F16), on a copy of the SYNTHETIC Madrid fixture
 * with invented runs added (no CRTM row is copied):
 * - a run repeated under another service that also runs that day is listed once, and still listed on the days only
 *   its own service runs; a repeat under the same service (1 s apart) is not stored;
 * - an impossible hop (13 km in 2 min) is not ridden across in journey planning; the board keeps the published time
 *   and says why (es / en / ca);
 * - a stop whose call does not fit its run (20 km off the line, the stops before and after 0.6 km apart) is left out
 *   of journey planning, the run past it is kept, and that stop's board says why;
 * - Catalonia configures no repair: its stores are unchanged.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { appendFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { ingestRegion, type IngestResult } from "../../src/store/ingest.js";
import { MADRID_FEED_OVERRIDES, MADRID_FIXTURE_DIR } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

const FRIDAY_MS = (RENFE_TU_TS + 10) * 1000; // 2026-12-11 21:45 local, a Friday
const SATURDAY_MS = FRIDAY_MS + 86_400_000;

type Call = (name: string, args: Record<string, unknown>) => Promise<{ s: Record<string, unknown>; text: string; isError: boolean }>;
type Dep = { routeShortName: string; scheduledLocal: string; tripId: string; timetableRepair?: { kind: string; from: { stopId: string }; to: { stopId: string } | null } };

async function serve(dataDir: string, nowMs: number): Promise<Call> {
  const ctx = new AppContext({ region: madrid, dataDir, now: () => nowMs, realtime: { env: {}, fetch: fakeFetch().fetch } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "madrid-repair-test", version: "0" });
  await client.connect(b);
  return async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { s: r.structuredContent as Record<string, unknown>, text: (r.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n"), isError: r.isError === true };
  };
}

const transitLines = (plan: Record<string, unknown>): string[][] =>
  ((plan.plan as { alternatives: Array<{ itinerary: { legs: Array<{ mode: string; routeShortName?: string }> } }> }).alternatives ?? []).map((a) =>
    a.itinerary.legs.filter((l) => l.mode === "transit").map((l) => l.routeShortName ?? "?"),
  );

describe("CRTM timetable repairs (fixture copy with repeated runs, an impossible hop and a misplaced stop call)", () => {
  let friday: Call;
  let saturday: Call;
  let ingest: IngestResult;
  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "transit-mcp-madrid-repair-"));
    const inter = join(root, "interurbanos");
    cpSync(join(MADRID_FIXTURE_DIR, "interurbanos"), inter, { recursive: true });
    const add = (file: string, lines: string[]) => appendFileSync(join(inter, file), lines.join("\n") + "\n");
    // Two invented stops: 0.6 km from par_8_99104 (Getafe), and 20 km off to the north-west.
    add("stops.txt", ["par_8_99106,99106,PRUEBA-JUNTO HOSPITAL,,40.31200,-3.72400,,,0,,,0", "par_8_99107,99107,PRUEBA-LEJOS,,40.42000,-3.93000,,,0,,,0"]);
    add("routes.txt", ["8__992___,CRTM,992,PRUEBA SALTO,,3,,8EBF42,FFFFFF", "8__993___,CRTM,993,PRUEBA DESVIO,,3,,8EBF42,FFFFFF"]);
    add("trips.txt", [
      // The 22:00 weekday run of 991 again under the every-day service, 1 s later at its last stop.
      "8__991___,991_8_N_991___,991_8__991____220000_ALL,GETAFE,0,,",
      // The 21:00 run again under its own service, 1 s later at the middle stop.
      "8__991___,991_8__991___,991_8__991____210000_DUP,GETAFE,0,,",
      "8__992___,991_8_N_991___,992_215000,GETAFE,0,,",
      "8__993___,991_8_N_991___,993_215000,HOSPITAL,0,,",
    ]);
    add("stop_times.txt", [
      "991_8__991____220000_ALL,22:00:00,22:00:00,par_8_99102,0,,,,",
      "991_8__991____220000_ALL,22:10:00,22:10:00,par_8_99101,1,,,,",
      "991_8__991____220000_ALL,22:40:01,22:40:01,par_8_99103,2,,,,",
      "991_8__991____210000_DUP,21:00:00,21:00:00,par_8_99102,0,,,,",
      "991_8__991____210000_DUP,21:10:01,21:10:01,par_8_99101,1,,,,",
      "991_8__991____210000_DUP,21:40:00,21:40:00,par_8_99103,2,,,,",
      // 99102 → 99101: 6.5 km in 10 min (fine); 99101 → 99103: 13 km in 2 min (impossible); 99103 → 99104: fine.
      "992_215000,21:40:00,21:40:00,par_8_99102,0,,,,",
      "992_215000,21:50:00,21:50:00,par_8_99101,1,,,,",
      "992_215000,21:52:00,21:52:00,par_8_99103,2,,,,",
      "992_215000,21:55:00,21:55:00,par_8_99104,3,,,,",
      // 99103 → 99107 (20 km in 1 min) → 99106 (20 km in 1 min); 99103 → 99106 is 0.6 km in 2 min: only 99107's call is wrong.
      "993_215000,21:50:00,21:50:00,par_8_99103,0,,,,",
      "993_215000,21:51:00,21:51:00,par_8_99107,1,,,,",
      "993_215000,21:52:00,21:52:00,par_8_99106,2,,,,",
      "993_215000,21:56:00,21:56:00,par_8_99104,3,,,,",
    ]);
    const dataDir = join(root, "data");
    ingest = await ingestRegion({ region: madrid, dataDir, offline: true, feedOverrides: { ...MADRID_FEED_OVERRIDES, "crtm-interurbanos": inter } });
    friday = await serve(dataDir, FRIDAY_MS);
    saturday = await serve(dataDir, SATURDAY_MS);
  });

  it("the ingest report counts and explains each repair; feeds without the option report none", () => {
    const f = ingest.meta.feeds.find((x) => x.feedId === "crtm-interurbanos")!;
    expect(f.warnings.find((w) => w.startsWith("trips: 2 trip(s) repeat an earlier run"))).toContain("1 are not stored (the earlier run covers all their dates) and 1 are kept only on the dates");
    expect(f.warnings.find((w) => w.startsWith("stop_times: in 2 trip(s), 1 hop(s)"))).toContain("1 stop call(s) whose time or position does not fit the run");
    for (const o of ingest.meta.feeds.filter((x) => !x.feedId.startsWith("crtm-interurbanos"))) {
      expect(o.warnings.filter((w) => /timetableRepair/.test(w)), o.feedId).toEqual([]);
    }
  });

  it("a run repeated under another service is listed once on Friday and still listed on Saturday", async () => {
    const fri = (await friday("stop_board", { stop_id: "par_8_99101", window_minutes: 60, limit: 20 })).s.departures as Dep[];
    expect(fri.filter((d) => d.routeShortName === "991" && d.scheduledLocal === "22:10")).toHaveLength(1);
    const sat = (await saturday("stop_board", { stop_id: "par_8_99101", window_minutes: 60, limit: 20 })).s.departures as Dep[];
    expect(sat.filter((d) => d.routeShortName === "991" && d.scheduledLocal === "22:10").map((d) => d.tripId)).toEqual(["991_8__991____220000_ALL"]);
  });

  it("an impossible hop is not ridden across; the board keeps the departure and says why (es / en / ca)", async () => {
    // Before: 992 at 21:50, arriving 21:52. Now the next possible run, 991 at 22:10.
    const plan = await friday("plan_journey", { from_stop_id: "par_8_99101", to_stop_id: "par_8_99103", date: "2026-12-11", time: "21:45" });
    expect(plan.isError).toBe(false);
    expect(transitLines(plan.s).flat()).not.toContain("992");
    // The parts before and after the hop still carry riders on their own stretches.
    const after = await friday("plan_journey", { from_stop_id: "par_8_99103", to_stop_id: "par_8_99104", date: "2026-12-11", time: "21:45" });
    expect(transitLines(after.s)[0]).toEqual(["992"]);

    const en = await friday("stop_board", { stop_id: "par_8_99101", window_minutes: 60, limit: 20, language: "en", line: "992" });
    // 99101 is the last call before the hop: still listed as a departure (the part keeps the run's last stop number).
    const row = (en.s.departures as Dep[]).find((d) => d.routeShortName === "992")!;
    expect(row.scheduledLocal).toBe("21:50");
    expect(row.timetableRepair).toMatchObject({ kind: "impossible-hop-ahead", from: { stopId: "par_8_99101" }, to: { stopId: "par_8_99103" } });
    expect(en.text).toContain(
      "Line 992: the published times from AV.PRUEBA-EST.MÓSTOLES EL SOTO (21:50) to PZA.PRUEBA-AYUNTAMIENTO (21:52) are not possible (13 km), so journeys are not planned across that stretch; the times shown are as published.",
    );
    expect((await friday("stop_board", { stop_id: "par_8_99101", language: "es", line: "992" })).text).toContain("Línea 992: los horarios publicados de");
    expect((await friday("stop_board", { stop_id: "par_8_99101", language: "ca", line: "992" })).text).toContain("Línia 992: els horaris publicats de");
  });

  it("a misplaced stop call is left out of planning, the run past it is kept, and its board says why", async () => {
    const plan = await friday("plan_journey", { from_stop_id: "par_8_99103", to_stop_id: "par_8_99106", date: "2026-12-11", time: "21:45" });
    expect(transitLines(plan.s)[0]).toEqual(["993"]);
    const from = await friday("plan_journey", { from_stop_id: "par_8_99107", to_stop_id: "par_8_99106", date: "2026-12-11", time: "21:45" });
    expect(transitLines(from.s).flat()).not.toContain("993");
    const board = await friday("stop_board", { stop_id: "par_8_99107", language: "en" });
    const row = (board.s.departures as Dep[]).find((d) => d.routeShortName === "993")!;
    expect(row.scheduledLocal).toBe("21:51");
    expect(row.timetableRepair).toMatchObject({ kind: "call-excluded", from: { stopId: "par_8_99107" }, to: null });
    expect(board.text).toContain("Line 993: the published time or position of this stop does not fit the rest of the run");
  });

  it("an untouched run gets no repair note", async () => {
    const r = await friday("stop_board", { stop_id: "par_8_99101", window_minutes: 60, limit: 20, line: "991" });
    expect((r.s.departures as Dep[]).every((d) => d.timetableRepair === undefined)).toBe(true);
    expect(r.text).not.toContain("not possible");
  });

  it("Catalonia configures no timetable repair: its stores are unchanged", () => {
    expect(catalonia.staticFeeds.some((f) => f.timetableRepair)).toBe(false);
    expect(madrid.staticFeeds.filter((f) => f.timetableRepair).map((f) => f.id)).toEqual(["crtm-interurbanos", "crtm-urbanos"]);
  });
});
