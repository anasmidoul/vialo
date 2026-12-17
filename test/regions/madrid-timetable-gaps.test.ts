/**
 * Timetable gaps for Madrid feeds (store/gaps.ts; coverage audit F10–F13), on a copy of the SYNTHETIC Madrid fixture with
 * invented lines (no CRTM row is copied):
 * - a line published without trips is listed in coverage_report and named when asked for; a variant without trips of a
 *   line that runs under another route is not a missing line;
 * - a line whose Monday–Thursday service ends while Friday–Sunday continues: boards and journeys on a Thursday say so
 *   (es / en / ca), and say nothing on a Friday;
 * - a Sunday line with a Tuesday holiday added (calendar_dates) has no "Tuesday gap": weekdays it never ran regularly
 *   are not reported;
 * - Catalonia configures no gap report.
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
import { lapsedWeekdays, lapsesStartingBy } from "../../src/store/gaps.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { MADRID_FEED_OVERRIDES, MADRID_FIXTURE_DIR } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

const FRIDAY_MS = (RENFE_TU_TS + 10) * 1000; // 2026-12-11 21:45 local
const THURSDAY_MS = FRIDAY_MS + 6 * 86_400_000; // 2026-12-17 21:45
const TUESDAY_MS = FRIDAY_MS + 4 * 86_400_000; // 2026-12-15 21:45

type Call = (name: string, args: Record<string, unknown>) => Promise<{ s: Record<string, unknown>; text: string; isError: boolean }>;

async function serve(dataDir: string, nowMs: number): Promise<Call> {
  const ctx = new AppContext({ region: madrid, dataDir, now: () => nowMs, realtime: { env: {}, fetch: fakeFetch().fetch } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "madrid-gaps-test", version: "0" });
  await client.connect(b);
  return async (name, args) => {
    const r = await client.callTool({ name, arguments: args });
    return { s: r.structuredContent as Record<string, unknown>, text: (r.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n"), isError: r.isError === true };
  };
}

describe("lapsedWeekdays", () => {
  it("reports a regular weekday that ends more than 14 days before the line, and never a weekday the line had no calendar for", () => {
    const last = [20261207, 20261208, 20261209, 20261210, 20280101, 20280102, 20280103];
    expect(lapsedWeekdays(0b1111111, last, 20280103)).toEqual([0, 1, 2, 3]);
    // Tuesday only through a calendar_dates addition: not regular, not a lapse.
    expect(lapsedWeekdays(0b1000000, [0, 20261208, 0, 0, 0, 0, 20280103], 20280103)).toEqual([]);
    // Ending within 14 days of the line's end: not a lapse.
    expect(lapsedWeekdays(0b0000011, [20280101, 20280102, 0, 0, 0, 0, 0], 20280102)).toEqual([]);
  });

  it("coverage lists the weekdays lapsed by today or within 14 days, not end-of-year trims months ahead", () => {
    const l = { routeId: "r", shortName: "1", longName: null, feedId: "f", weekdays: [0, 3, 4], lastDates: [20261207, 20261230, 20271217], lineLastDate: 20271231 };
    expect(lapsesStartingBy([l], "20261217")).toEqual([{ ...l, weekdays: [0, 3], lastDates: [20261207, 20261230] }]);
    expect(lapsesStartingBy([{ ...l, weekdays: [4], lastDates: [20271217] }], "20261217")).toEqual([]);
  });
});

describe("Madrid timetable gaps (fixture copy with invented lines)", () => {
  let thursday: Call;
  let friday: Call;
  let tuesday: Call;
  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "transit-mcp-madrid-gaps-"));
    const inter = join(root, "interurbanos");
    cpSync(join(MADRID_FIXTURE_DIR, "interurbanos"), inter, { recursive: true });
    const add = (file: string, lines: string[]) => appendFileSync(join(inter, file), lines.join("\n") + "\n");
    add("routes.txt", [
      "8__994___,CRTM,994,PRUEBA SIN VIAJES,,3,,8EBF42,FFFFFF",
      "8__991___B,CRTM,991,MÓSTOLES (EL SOTO)-GETAFE (variante sin viajes),,3,,8EBF42,FFFFFF",
      "8__995___,CRTM,995,PRUEBA LUNES A JUEVES,,3,,8EBF42,FFFFFF",
      "8__996___,CRTM,996,PRUEBA DOMINGOS,,3,,8EBF42,FFFFFF",
    ]);
    add("calendar.txt", [
      "995_MJ,1,1,1,1,0,0,0,20261201,20261210",
      "995_VD,0,0,0,0,1,1,1,20261201,20271231",
      "996_D,0,0,0,0,0,0,1,20261201,20271231",
    ]);
    add("calendar_dates.txt", ["996_D,20261208,1"]); // a Tuesday holiday run by the Sunday service
    add("trips.txt", ["8__995___,995_MJ,995_MJ_2200,HOSPITAL,0,,", "8__995___,995_VD,995_VD_2200,HOSPITAL,0,,", "8__996___,996_D,996_D_2200,HOSPITAL,0,,"]);
    add("stop_times.txt", [
      "995_MJ_2200,22:00:00,22:00:00,par_8_99103,0,,,,",
      "995_MJ_2200,22:05:00,22:05:00,par_8_99104,1,,,,",
      "995_VD_2200,22:00:00,22:00:00,par_8_99103,0,,,,",
      "995_VD_2200,22:05:00,22:05:00,par_8_99104,1,,,,",
      "996_D_2200,22:00:00,22:00:00,par_8_99103,0,,,,",
      "996_D_2200,22:05:00,22:05:00,par_8_99104,1,,,,",
    ]);
    const dataDir = join(root, "data");
    await ingestRegion({ region: madrid, dataDir, offline: true, feedOverrides: { ...MADRID_FEED_OVERRIDES, "crtm-interurbanos": inter } });
    [thursday, friday, tuesday] = await Promise.all([serve(dataDir, THURSDAY_MS), serve(dataDir, FRIDAY_MS), serve(dataDir, TUESDAY_MS)]);
  });

  it("coverage_report lists the line without trips and the weekday lapse, not the variant of a running line", async () => {
    const r = await thursday("coverage_report", {});
    expect(r.text).toContain("Autobuses interurbanos (CRTM): 1 line(s) are published without any trips (994 PRUEBA SIN VIAJES)");
    expect(r.text).toContain("995 PRUEBA LUNES A JUEVES (Mon after 2026-12-07, Tue after 2026-12-08, Wed after 2026-12-09, Thu after 2026-12-10)");
    expect(r.text).not.toMatch(/variante sin viajes|996 PRUEBA DOMINGOS \(/);
    const gaps = r.s.timetableGaps as { linesWithoutTrips: Array<{ line: string }>; weekdayLapses: Array<{ line: string; weekdays: number[] }> };
    expect(gaps.linesWithoutTrips.map((l) => l.line)).toEqual(["994"]);
    expect(gaps.weekdayLapses.map((l) => [l.line, l.weekdays])).toEqual([["995", [0, 1, 2, 3]]]);
  });

  it("a Thursday board says the line has no Thursday service after its last one (es / en / ca); a Friday board does not", async () => {
    const en = await thursday("stop_board", { stop_id: "par_8_99103", language: "en", window_minutes: 60 });
    expect(en.text).toContain(
      "Line 995: the published timetable has no Thursday service after 2026-12-10, while other days continue. This is a gap in the published data, not evidence that there is no service.",
    );
    expect(en.s.timetableGaps).toEqual([{ lines: ["995"], weekdays: [3], lastDate: "2026-12-10" }]);
    expect((await thursday("stop_board", { stop_id: "par_8_99103", language: "es" })).text).toContain("Línea 995: el horario publicado no tiene servicio el jueves después del 2026-12-10");
    expect((await thursday("stop_board", { stop_id: "par_8_99103", language: "ca" })).text).toContain("Línia 995: l'horari publicat no té servei el dijous després del 2026-12-10");
    const fri = await friday("stop_board", { stop_id: "par_8_99103", language: "en", window_minutes: 60 });
    expect(fri.s.timetableGaps).toBeUndefined();
    expect(fri.text).not.toContain("gap in the published data");
  });

  it("a Sunday line with a Tuesday holiday is never reported as a Tuesday gap", async () => {
    const r = await tuesday("stop_board", { stop_id: "par_8_99103", language: "en", window_minutes: 60 });
    expect(r.text).not.toContain("Line 996");
    expect(JSON.stringify(r.s.timetableGaps ?? [])).not.toContain("996");
  });

  it("a journey from that stop on a Thursday says so (plan and disruption check)", async () => {
    const r = await thursday("plan_journey", { from_stop_id: "par_8_99103", to_stop_id: "par_8_99104", date: "2026-12-17", time: "21:45" });
    const notes = (r.s.plan as { notes: Array<{ code: string; message: string }> }).notes;
    expect(notes.find((n) => n.code === "timetable-gap")?.message).toContain("Line 995 at the origin or destination: the published timetable has no Thursday service after 2026-12-10");
    expect(r.text).toContain("the published timetable has no Thursday service after 2026-12-10");
    const c = await thursday("check_journey_disruptions", { from_stop_id: "par_8_99103", to_stop_id: "par_8_99104", date: "2026-12-17", time: "21:45" });
    expect(c.isError).toBe(false);
    expect(c.text).toContain("Line 995 at the origin or destination: the published timetable has no Thursday service after 2026-12-10");
  });

  it("a line asked for that is published without trips is named as such", async () => {
    const r = await thursday("stop_board", { stop_id: "par_8_99103", line: "994", language: "en" });
    expect(r.text).toContain("Line 994 is published without any trips, so its departures cannot be listed (a gap in the published data, not evidence that there is no service).");
    // A line that runs elsewhere (991's variant without trips) is not said to have none.
    const v = await thursday("stop_board", { stop_id: "par_8_99104", line: "991", language: "en" });
    expect(v.text).not.toContain("published without any trips");
  });

  it("Catalonia configures no gap report: its stores and answers are unchanged", () => {
    expect(catalonia.staticFeeds.some((f) => f.reportTimetableGaps)).toBe(false);
  });
});
