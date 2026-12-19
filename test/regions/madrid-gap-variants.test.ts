/**
 * Weekday lapses and route variants (store/gaps.ts, SqliteStore.weekdayLapses), on a copy of the SYNTHETIC Madrid fixture
 * with invented lines. Renfe publishes every service as a one-date calendar, and its works variants run on a few dates
 * beside the line's regular routes:
 * - 997 (as C5 Atocha–Fuenlabrada, Dec 2026): a variant on Sat 19, Sun 20, Mon 21 Dec and Sat 16 Jan, beside a route
 *   that runs every day: no lapse;
 * - 998 (as C8b, Dec 2026): a variant that skips the Mondays of 4 and 11 Jan, beside a route that runs every day: no lapse;
 * - 990: both routes of a line, one-date calendars, stop on Sundays after 20 Dec: still a lapse, on each route;
 * - 999: a recurring Monday–Thursday service that ends while Friday–Sunday continues, beside a line with the same short
 *   name in another town (no shared stop) that runs every day: still a lapse;
 * - 996 (as C8a's El Escorial–Santa María branch beside its trunk): a branch that shares one stop with a route running
 *   every day and serves one of its own stops, and stops on Mondays after 21 Dec: still a lapse;
 * - 995 (as C5 losing its Sundays while a works variant runs one more Sunday): still a lapse.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { appendFileSync, cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { madrid } from "../../src/regions/madrid.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore } from "../../src/store/sqlite-store.js";
import { MADRID_FEED_OVERRIDES, MADRID_FIXTURE_DIR } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

const THURSDAY_MS = (RENFE_TU_TS + 10) * 1000 + 6 * 86_400_000; // 2026-12-17 21:45 local

/** YYYYMMDD of every date from `from` to `to`, minus `skip`. */
function dates(from: string, to: string, skip: string[] = []): string[] {
  const out: string[] = [];
  const d = new Date(Date.UTC(+from.slice(0, 4), +from.slice(4, 6) - 1, +from.slice(6)));
  for (let s = from; s <= to; d.setUTCDate(d.getUTCDate() + 1), s = d.toISOString().slice(0, 10).replace(/-/g, "")) if (!skip.includes(s)) out.push(s);
  return out;
}
const weekdayBits = (ymd: string): string => {
  const w = (new Date(Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6))).getUTCDay() + 6) % 7; // Monday = 0
  return [0, 1, 2, 3, 4, 5, 6].map((i) => (i === w ? "1" : "0")).join(",");
};

describe("weekday lapses of route variants (fixture copy with invented lines)", () => {
  let dataDir: string;
  let lapses: Array<{ routeId: string; weekdays: number[]; lastDates: number[] }>;
  beforeAll(async () => {
    const root = mkdtempSync(join(tmpdir(), "transit-mcp-madrid-gap-variants-"));
    const inter = join(root, "interurbanos");
    cpSync(join(MADRID_FIXTURE_DIR, "interurbanos"), inter, { recursive: true });
    const add = (file: string, lines: string[]) => appendFileSync(join(inter, file), lines.join("\n") + "\n");
    add("stops.txt", ["par_8_99105,99105,PZA.OTRO PUEBLO,,40.40000,-3.60000,,,0,,,0", "par_8_99106,99106,AV.OTRO PUEBLO,,40.40500,-3.60500,,,0,,,0"]);
    add("routes.txt", [
      "8__997___,CRTM,997,PRUEBA DIARIA,,3,,8EBF42,FFFFFF",
      "8__997___W,CRTM,997,PRUEBA VARIANTE OBRAS,,3,,8EBF42,FFFFFF",
      "8__998___,CRTM,998,PRUEBA DIARIA,,3,,8EBF42,FFFFFF",
      "8__998___W,CRTM,998,PRUEBA VARIANTE SIN LUNES,,3,,8EBF42,FFFFFF",
      "8__990___A,CRTM,990,PRUEBA SIN DOMINGOS IDA,,3,,8EBF42,FFFFFF",
      "8__990___B,CRTM,990,PRUEBA SIN DOMINGOS VUELTA,,3,,8EBF42,FFFFFF",
      "8__999___A,CRTM,999,PRUEBA OTRO PUEBLO LUNES A JUEVES,,3,,8EBF42,FFFFFF",
      "8__999___B,CRTM,999,PRUEBA DIARIA,,3,,8EBF42,FFFFFF",
      "8__996___,CRTM,996,PRUEBA TRONCO DIARIO,,3,,8EBF42,FFFFFF",
      "8__996___R,CRTM,996,PRUEBA RAMAL SIN LUNES,,3,,8EBF42,FFFFFF",
      "8__995___,CRTM,995,PRUEBA SIN DOMINGOS,,3,,8EBF42,FFFFFF",
      "8__995___W,CRTM,995,PRUEBA VARIANTE UN DOMINGO,,3,,8EBF42,FFFFFF",
    ]);
    // One-date services, as Renfe publishes them: service "D<date>" runs on that date only.
    const all = dates("20261218", "20270116");
    const calendar = all.map((d) => `D${d},${weekdayBits(d)},${d},${d}`);
    calendar.push("999_MJ,1,1,1,1,0,0,0,20261201,20261210", "999_VD,0,0,0,0,1,1,1,20261201,20271231", "999_DIA,1,1,1,1,1,1,1,20261201,20271231");
    add("calendar.txt", calendar);
    const trips: string[] = [];
    const times: string[] = [];
    const trip = (route: string, service: string, from: string, to: string) => {
      const id = `${route}_${service}`;
      trips.push(`${route},${service},${id},PRUEBA,0,,`);
      times.push(`${id},10:00:00,10:00:00,${from},0,,,,`, `${id},10:05:00,10:05:00,${to},1,,,,`);
    };
    const near = ["par_8_99103", "par_8_99104"] as const;
    const far = ["par_8_99105", "par_8_99106"] as const;
    for (const d of all) trip("8__997___", `D${d}`, ...near);
    for (const d of ["20261219", "20261220", "20261221", "20270116"]) trip("8__997___W", `D${d}`, ...near);
    for (const d of all) trip("8__998___", `D${d}`, ...near);
    for (const d of dates("20261218", "20270116", ["20270104", "20270111"])) trip("8__998___W", `D${d}`, ...near);
    for (const d of dates("20261218", "20270116", ["20261227", "20270103", "20270110"])) {
      trip("8__990___A", `D${d}`, ...far);
      trip("8__990___B", `D${d}`, far[1], far[0]);
    }
    trip("8__999___A", "999_MJ", ...far);
    trip("8__999___A", "999_VD", ...far);
    trip("8__999___B", "999_DIA", ...near);
    for (const d of all) trip("8__996___", `D${d}`, ...near);
    for (const d of dates("20261218", "20270116", ["20261228", "20270104", "20270111"])) trip("8__996___R", `D${d}`, near[1], far[0]);
    for (const d of dates("20261218", "20270116", ["20261227", "20270103", "20270110"])) trip("8__995___", `D${d}`, ...far);
    trip("8__995___W", "D20261227", ...far);
    add("trips.txt", trips);
    add("stop_times.txt", times);
    dataDir = join(root, "data");
    await ingestRegion({ region: madrid, dataDir, offline: true, feedOverrides: { ...MADRID_FEED_OVERRIDES, "crtm-interurbanos": inter } });
    lapses = openCurrentStore("madrid", dataDir).weekdayLapses().filter((l) => ["990", "995", "996", "997", "998", "999"].includes(l.shortName ?? ""));
  });

  it("a works variant beside a line that runs every day is not a lapse (C5 and C8b cases)", () => {
    expect(lapses.filter((l) => l.routeId.startsWith("8__997") || l.routeId.startsWith("8__998"))).toEqual([]);
  });

  it("a line whose every route stops on Sundays is still a lapse, on each route", () => {
    expect(lapses.filter((l) => l.routeId.startsWith("8__990")).map((l) => [l.routeId, l.weekdays, l.lastDates])).toEqual([
      ["8__990___A", [6], [20261220]],
      ["8__990___B", [6], [20261220]],
    ]);
  });

  it("a recurring weekday lapse is still reported when a same-named line in another town runs every day", () => {
    expect(lapses.filter((l) => l.routeId.startsWith("8__999")).map((l) => [l.routeId, l.weekdays])).toEqual([["8__999___A", [0, 1, 2, 3]]]);
  });

  it("a branch that shares one stop with a route running every day is still a lapse (C8a branch case)", () => {
    expect(lapses.filter((l) => l.routeId.startsWith("8__996")).map((l) => [l.routeId, l.weekdays, l.lastDates])).toEqual([["8__996___R", [0], [20261221]]]);
  });

  it("a route that stops on Sundays is still a lapse when a variant runs one more Sunday", () => {
    expect(lapses.filter((l) => l.routeId.startsWith("8__995")).map((l) => [l.routeId, l.weekdays, l.lastDates])).toEqual([["8__995___", [6], [20261220]]]);
  });

  it("coverage_report lists the genuine lapses and not the variants", async () => {
    const ctx = new AppContext({ region: madrid, dataDir, now: () => THURSDAY_MS, realtime: { env: {}, fetch: fakeFetch().fetch } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    const client = new Client({ name: "madrid-gap-variants-test", version: "0" });
    await client.connect(b);
    const r = await client.callTool({ name: "coverage_report", arguments: {} });
    const text = (r.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n");
    expect(text).toContain("990 PRUEBA SIN DOMINGOS IDA (Sun after 2026-12-20)");
    expect(text).toContain("999 PRUEBA OTRO PUEBLO LUNES A JUEVES (Mon after 2026-12-07");
    expect(text).not.toMatch(/PRUEBA VARIANTE (OBRAS|SIN LUNES)/);
  });
});
