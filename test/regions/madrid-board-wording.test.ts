/**
 * Madrid board wording (audit T7, T10): Renfe's C9 replacement bus reads as a bus; Metro Ligero is never called
 * "Metro"; a station id without lines of its own points to the stops nearby instead of saying "no departure".
 * Real Renfe slice (C9 is route_type 3 there), synthetic CRTM stops (est_10_993 is invented).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { madrid } from "../../src/regions/madrid.js";
import { shortOp } from "../../src/stops/util.js";
import { buildMadridFixtureStore } from "../helpers/madrid-fixture.js";
import { fakeFetch } from "../realtime/helpers.js";

let call: (name: string, args: Record<string, unknown>) => Promise<{ text: string; s: Record<string, unknown> }>;
beforeAll(async () => {
  const fx = await buildMadridFixtureStore();
  // 2026-12-11 09:20 Madrid: the slice's first C9 bus leaves Cercedilla at 09:35.
  const ctx = new AppContext({ region: madrid, dataDir: fx.dir, now: () => Date.parse("2026-12-11T08:20:00Z"), realtime: { env: {}, fetch: fakeFetch().fetch } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const c = new Client({ name: "madrid-board-wording", version: "0" });
  await c.connect(b);
  call = async (name, args) => {
    const r = await c.callTool({ name, arguments: args });
    return { s: r.structuredContent as Record<string, unknown>, text: (r.content as Array<{ text?: string }>).map((x) => x.text ?? "").join("\n") };
  };
});

describe("Madrid board wording", () => {
  it("C9 (route_type 3 in Renfe's timetable) is shown as a bus, in es / en / ca; trains are not", async () => {
    const es = await call("stop_board", { stop_id: "REN_12006", language: "es", limit: 10 });
    expect(es.text).toMatch(/- C9 \(autobús\) → /);
    expect(es.text).not.toMatch(/C8[ab]? \(autobús\)/);
    expect((await call("stop_board", { stop_id: "REN_12006", language: "en", limit: 10 })).text).toMatch(/- C9 \(bus\) → /);
    expect((await call("stop_board", { stop_id: "REN_12006", language: "ca", limit: 10 })).text).toMatch(/- C9 \(autobús\) → /);
  });

  it("Metro Ligero's short label is 'Metro Ligero', never 'Metro'; Catalonia's labels are unchanged", async () => {
    const ml = madrid.operators.find((o) => o.id === "metro-ligero")!;
    expect(shortOp(ml.name)).toBe("Metro Ligero");
    expect(catalonia.operators.map((o) => shortOp(o.name))).toEqual(["Renfe", "FGC", "TMB", "TRAM", "AMB", "SAG_"]);
    const en = await call("stop_board", { stop_id: "par_10_991", language: "en" });
    expect(en.text).toContain("Alerts not checked live for Metro Ligero.");
    expect(en.text).not.toMatch(/Metro(?! Ligero)/);
  });

  it("a station id without lines of its own says so and points to the stops nearby, not 'no departure'", async () => {
    const es = await call("stop_board", { stop_id: "est_10_993", language: "es" });
    expect(es.text).toContain("Salidas desde paradas a poca distancia a pie:");
    expect(es.text).toContain("Ninguna línea con horario figura bajo este identificador");
    expect(es.text).not.toContain("Ninguna salida");
    expect((await call("stop_board", { stop_id: "est_10_993", language: "en" })).text).toContain("No timetabled line is listed under this id itself");
  });

  it("only the Renfe operators label bus routes", () => {
    expect([madrid, catalonia].flatMap((r) => r.operators.filter((o) => o.labelBusRoutes).map((o) => o.id))).toEqual(["renfe-cercanias-madrid", "renfe-rodalies"]);
  });

  it("a journey on such a bus says so in its summary and on the leg; a train leg has no mark", async () => {
    const legs = (r: { s: Record<string, unknown> }) => (r.s.plan as { alternatives: Array<{ itinerary: { legs: Array<{ routeShortName?: string; busRoute?: true }> } }> }).alternatives[0]!.itinerary.legs;
    const bus = await call("plan_journey", { from_stop_id: "REN_12006", to_stop_id: "REN_12023", date: "2026-12-11", time: "09:20" });
    expect(bus.text).toMatch(/^Recommended: 09:35 → 10:16 \(41 min\), C9 \(bus\), 0 transfers/);
    expect(legs(bus)[0]).toMatchObject({ routeShortName: "C9", busRoute: true });
    const train = await call("plan_journey", { from_query: "Aravaca", to_query: "Majadahonda", date: "2026-12-11", time: "09:20" });
    expect(legs(train).some((l) => l.busRoute)).toBe(false);
    expect(train.text).not.toContain("(bus)");
  });

  it("a line asked for where Metro has no timetable is not said to be missing: it cannot be shown", async () => {
    const at = async (language: string) => (await call("stop_board", { stop_id: "est_90_991", line: "L99", language })).text;
    expect(await at("es")).toMatch(/La línea L99 no está en el horario disponible aquí \(líneas en él: .+\); si es de Metro de Madrid, no se puede mostrar\./);
    expect(await at("en")).toContain("if it is a line of Metro de Madrid, it cannot be shown");
    expect(await at("ca")).toContain("si és de Metro de Madrid, no es pot mostrar");
    expect(await at("es")).not.toContain("no para aquí");
    expect((await call("stop_board", { stop_id: "REN_12006", line: "L99", language: "es" })).text).toContain("La línea L99 no para aquí");
  });

  it("alerts are quoted without the line hashtags they start with", async () => {
    const { s, text } = await call("stop_board", { stop_id: "REN_12006", language: "es" });
    const tagged = (s.alerts as Array<{ header: string | null; description: string | null }>).filter((a) => /^\s*#/.test(a.header ?? a.description ?? ""));
    expect(tagged.length).toBeGreaterThan(0);
    expect(text).toMatch(/"(Por|Debido) /);
    expect(text).not.toContain('"#');
  });
});
