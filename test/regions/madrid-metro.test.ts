/**
 * Metro de Madrid stations and entrances (stops only, no timetable): the strict ArcGIS → GTFS generator on SYNTHETIC
 * records in CRTM's M4_Red format (test/fixtures/region-madrid/arcgis-m4), the generic access data in resolve_stop,
 * the board's honest "no timetable" line, no Metro in planning, and Catalonia unchanged (no feed exposes access).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { buildMetroStationsGtfs, type ArcgisFeature } from "../../src/regions/madrid-metro-stations.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { resolveStop } from "../../src/stops/resolve.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { buildMadridFixtureStore, MADRID_FIXTURE_DIR, type MadridFixture } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

const NOW_MS = (RENFE_TU_TS + 10) * 1000;
const read = (n: string) => JSON.parse(readFileSync(join(MADRID_FIXTURE_DIR, "arcgis-m4", n), "utf8")).features as ArcgisFeature[];
const STATIONS = read("estaciones.json");
const ENTRANCES = read("accesos.json");
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

describe("Metro stations generator (ArcGIS M4_Red → stops-only GTFS)", () => {
  it("is deterministic and matches the committed fixture feed (generated from the synthetic records)", () => {
    const a = buildMetroStationsGtfs(STATIONS, ENTRANCES);
    const b = buildMetroStationsGtfs([...STATIONS].reverse(), [...ENTRANCES].reverse());
    expect(b.files).toEqual(a.files);
    for (const [name, text] of Object.entries(a.files)) expect(readFileSync(join(MADRID_FIXTURE_DIR, "metro-stations", name), "utf8")).toBe(text);
    expect(a.counts).toEqual({ stations: 4, interchanges: 3, entrances: 7, entrancesStepFree: 2, entrancesUnknown: 2, placeholdersSkipped: 1, dataDate: "20261214" });
  });

  it("uses CRTM's GTFS ids: est_4_<n>, est_90_<interchange> for interchange members, acc_<IDACCESO> under its station", () => {
    const stops = buildMetroStationsGtfs(STATIONS, ENTRANCES).files["stops.txt"]!.trim().split("\n");
    expect(stops[0]).toBe("stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,parent_station,wheelchair_boarding");
    const row = (id: string) => stops.find((l) => l.startsWith(`${id},`))!.split(",");
    // Two SOL records of one interchange → one station, step-free state mixed (T + N) → 0 (no single answer).
    expect(row("est_90_9958")).toEqual(["est_90_9958", "", "SOL", "40.4168", "-3.7033", "1", "", "0"]);
    // Not an interchange member (MODOINTERCAMBIADOR 93): its own station; grade P → 0.
    expect(row("est_4_9904").slice(0, 3)).toEqual(["est_4_9904", "9904", "PLAZA DE CASTILLA"]);
    expect(row("est_4_9904")[7]).toBe("0");
    // Entrances: S → 1, N → 2, A (lift entrance, inferred) → 1, R / empty (undocumented) → 0.
    expect(["acc_4_9901_1", "acc_4_9901_2", "acc_4_9902_3", "acc_4_9904_5", "acc_4_9904_6"].map((id) => [row(id)[6], row(id)[7]])).toEqual([
      ["est_90_9958", "1"],
      ["est_90_9958", "2"],
      ["est_90_9958", "1"],
      ["est_4_9904", "0"],
      ["est_4_9904", "0"],
    ]);
    expect(stops.some((l) => l.startsWith("est_4_9999"))).toBe(false);
  });

  it("refuses unexpected data instead of writing a partial feed", () => {
    const bad: Array<[string, () => void]> = [
      ["mode", () => { const s = clone(STATIONS); s[0]!.attributes.MODO = 5; buildMetroStationsGtfs(s, ENTRANCES); }],
      ["named station without geometry", () => { const s = clone(STATIONS); s[0]!.geometry = null; buildMetroStationsGtfs(s, ENTRANCES); }],
      ["outside the Comunidad", () => { const s = clone(STATIONS); s[0]!.geometry = { x: 2.17, y: 41.38 }; buildMetroStationsGtfs(s, ENTRANCES); }],
      ["duplicate station", () => buildMetroStationsGtfs([...STATIONS, STATIONS[0]!], ENTRANCES)],
      ["entrance of an unknown station", () => { const e = clone(ENTRANCES); e[0]!.attributes.IDFESTACION = "4_9800"; e[0]!.attributes.IDACCESO = "4_9800_1"; buildMetroStationsGtfs(STATIONS, e); }],
      ["entrance of the placeholder", () => { const e = clone(ENTRANCES); e[0]!.attributes.IDFESTACION = "4_9999"; e[0]!.attributes.IDACCESO = "4_9999_1"; buildMetroStationsGtfs(STATIONS, e); }],
      ["unknown step-free code", () => { const e = clone(ENTRANCES); e[0]!.attributes.ACCESOMINUSVALIDOS = "X"; buildMetroStationsGtfs(STATIONS, e); }],
      ["unnamed station that has lines", () => { const s = clone(STATIONS); s[0]!.attributes.DENOMINACION = null; buildMetroStationsGtfs(s, ENTRANCES); }],
      ["interchange member without a code", () => { const s = clone(STATIONS); s[0]!.attributes.CODIGOINTERCAMBIADOR = null; buildMetroStationsGtfs(s, ENTRANCES); }],
      ["empty layer", () => buildMetroStationsGtfs(STATIONS, [])],
    ];
    for (const [what, f] of bad) expect(f, what).toThrow(/M4_Red: unexpected data/);
  });
});

describe("Metro stations in answers (Madrid fixture)", () => {
  let fx: MadridFixture;
  let client: Client;
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    return { s: r.structuredContent as Record<string, unknown>, text: (r.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n") };
  };
  beforeAll(async () => {
    fx = await buildMadridFixtureStore();
    const ctx = new AppContext({ region: madrid, dataDir: fx.dir, now: () => NOW_MS, realtime: { env: {}, fetch: fakeFetch().fetch } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    client = new Client({ name: "madrid-metro-test", version: "0" });
    await client.connect(b);
  });

  it("resolve_stop finds Sol, Moncloa and Plaza de Castilla as Metro de Madrid stations without lines", async () => {
    const sol = (await call("resolve_stop", { query: "Sol" })).s as { candidates: Array<{ stopId: string; operatorId: string | null; lines: string[] }> };
    expect(sol.candidates.map((c) => c.stopId)).toContain("est_90_9958");
    expect(sol.candidates.find((c) => c.stopId === "est_90_9958")).toMatchObject({ operatorId: "metro-madrid", lines: [] });
    for (const [q, id] of [["Moncloa", "est_90_9914"], ["Plaza de Castilla", "est_4_9904"]]) {
      const r = (await call("resolve_stop", { query: q })).s as { status: string; candidates: Array<{ stopId: string; operatorId: string }> };
      expect(r.status, q).toBe("resolved");
      expect(r.candidates[0]).toMatchObject({ stopId: id, operatorId: "metro-madrid" });
    }
  });

  it("detail full: entrances with their step-free flags, as static data that says nothing about lifts working now", async () => {
    const { s, text } = await call("resolve_stop", { query: "Sol", detail: "full" });
    const c = (s.candidates as Array<{ stopId: string; access?: Record<string, unknown> }>).find((x) => x.stopId === "est_90_9958")!;
    expect(c.access).toMatchObject({
      stationWheelchairBoarding: 0,
      feedIds: ["crtm-metro-stations"],
      entrances: [
        { stopId: "acc_4_9901_1", wheelchairBoarding: 1 },
        { stopId: "acc_4_9901_2", wheelchairBoarding: 2 },
        { stopId: "acc_4_9902_3", wheelchairBoarding: 1 },
      ],
    });
    expect(text).toContain("3 entrance(s), 2 listed as step-free");
    expect(text).toContain("does not say whether lifts or escalators are working now");
    // Renfe's Sol (not an access-data feed) carries no access field.
    expect((s.candidates as Array<{ stopId: string; access?: unknown }>).find((x) => x.stopId === "REN_18101")?.access).toBeUndefined();
  });

  it("lines_at_stop at a Metro station says why it lists none; the lines of a stop are counted once each", async () => {
    const sol = await call("lines_at_stop", { stop_id: "est_90_9958" });
    expect(sol.s.summary).toBe("No line in the timetable serves SOL. Metro de Madrid: no valid timetable and no open live data, so its departures cannot be listed (station and entrance information only).");
    expect(sol.s.notes).toHaveLength(1);
    const ren = (await call("lines_at_stop", { stop_id: "REN_18101" })).s as { summary: string; lines: Array<{ shortName: string }>; notes: string[] };
    const names = [...new Set(ren.lines.map((l) => l.shortName))];
    expect(ren.lines.length).toBeGreaterThan(names.length);
    expect(ren.summary).toContain(`is served by ${names.length} line(s): `);
    for (const n of names) expect(ren.summary.match(new RegExp(` ${n}(?= \\(|;|\\.)`, "g")), n).toHaveLength(1);
    expect(ren.notes).toEqual([]);
  });

  it("stop_board at a Metro station: no departures, and why, in es / en / ca; the full reason with the date is structured", async () => {
    const es = await call("stop_board", { stop_id: "est_90_9958", language: "es" });
    expect(es.text).toContain("Metro de Madrid: sin horario válido ni datos abiertos en tiempo real");
    expect(es.text).not.toContain("Ninguna salida");
    expect(es.s.departures).toEqual([]);
    expect((es.s.notes as string[]).join(" ")).toContain("expired on 2026-05-27");
    expect((await call("stop_board", { stop_id: "est_4_9904", language: "en" })).text).toContain("Metro de Madrid: no valid timetable and no open live data");
    expect((await call("stop_board", { stop_id: "est_4_9904", language: "ca" })).text).toContain("Metro de Madrid: sense horari vàlid");
  });

  it("stop_board at a Metro station names the stops with lines a short walk away (ingest footpaths); none when there are none", async () => {
    const en = await call("stop_board", { stop_id: "est_90_9958", language: "en" });
    const walkTo = en.s.walkTo as Array<{ stopId: string; lines: string[]; walkMinutes: number }>;
    expect(walkTo.length).toBeGreaterThan(0);
    expect(walkTo.length).toBeLessThanOrEqual(3);
    expect(walkTo.map((w) => w.stopId)).toContain("REN_18101");
    for (const w of walkTo) expect(w.lines.length).toBeGreaterThan(0);
    expect(en.text).toMatch(/Departures from stops a short walk away: .*\[REN_18101\] \(C\d/);
    expect((await call("stop_board", { stop_id: "est_90_9958", language: "es" })).text).toContain("Salidas desde paradas a poca distancia a pie:");
    expect((await call("stop_board", { stop_id: "est_90_9958", language: "ca" })).text).toContain("Sortides des de parades a poca distància a peu:");
    // The synthetic Plaza de Castilla has nothing within walking distance: no hint, no invented stop.
    expect((await call("stop_board", { stop_id: "est_4_9904", language: "en" })).s.walkTo).toBeUndefined();
    // A stop with a timetable never gets the hint.
    expect((await call("stop_board", { stop_id: "REN_18101" })).s.walkTo).toBeUndefined();
  });

  it("service_alerts at a Metro station says Metro has no alert source: unknown, never 'no disruption'", async () => {
    const { text } = await call("service_alerts", { stop_id: "est_90_9958" });
    expect(text).toContain('Metro de Madrid: no alert feed available (no live source) — unknown, not "no disruption".');
  });

  it("a bus interchange that is also a Metro station (merged row, Metro entrances) reports Metro alerts as unknown too", async () => {
    const { s, text } = await call("service_alerts", { stop_id: "est_90_991" });
    const ops = (s.operators as Array<{ operatorId: string }>).map((o) => o.operatorId);
    expect(ops).toContain("crtm-interurbanos");
    expect(ops).toContain("metro-madrid");
    expect(text).toContain('Metro de Madrid: no alert feed available (no live source) — unknown, not "no disruption".');
  });

  it("no Metro in planning: no connection touches a Metro station or entrance", () => {
    const n = fx.store.database
      .prepare(
        `SELECT count(*) AS n FROM connections c JOIN stops s ON s.stop_idx IN (c.dep_stop_idx, c.arr_stop_idx)
         WHERE s.feed_id = 'crtm-metro-stations' OR s.stop_id LIKE 'est\\_4\\_%' ESCAPE '\\' OR s.stop_id LIKE 'acc\\_4\\_%' ESCAPE '\\'`,
      )
      .get() as { n: number };
    expect(n.n).toBe(0);
  });
});

describe("Catalonia is unchanged", () => {
  it("no Catalonia feed exposes access data, so its candidates carry no access field", async () => {
    expect(catalonia.staticFeeds.some((f) => f.stopAccess)).toBe(false);
    const fx = await buildRenfeFixtureStore();
    const r = resolveStop({ store: fx.store, region: catalonia, realtime: null as never }, { query: "Sants" });
    expect(r.candidates.length).toBeGreaterThan(0);
    expect(r.candidates.every((c) => !("access" in c))).toBe(true);
  });
});
