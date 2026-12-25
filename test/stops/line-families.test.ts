/** Line filter families: C4 also lists C4a and C4b and says so; never another number. Real Renfe Madrid slice (CC BY 4.0). */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { madrid } from "../../src/regions/madrid.js";
import { lineFilterOf, lineMatches } from "../../src/stops/util.js";
import { buildMadridFixtureStore } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

describe("lineMatches", () => {
  it("the line and its lettered variants, never another number or a prefixed line", () => {
    expect(["C4", "c4", "C4a", "C4B", "R2N"].map((s) => lineMatches(s.startsWith("R") ? "R2" : "C4", s))).toEqual([true, true, true, true, true]);
    expect(lineMatches("24", "N24")).toBe(false);
    expect(lineMatches("24", "240")).toBe(false);
    expect(lineMatches("C4", "C40")).toBe(false);
    expect(lineMatches("C4a", "C4b")).toBe(false); // a letter-ended name is matched exactly
    expect(lineMatches("L", "L1")).toBe(false);
  });
});

describe("lineFilterOf", () => {
  // Invented routes: L4 run by agencies A and B, L4E by C (another company), L4M by A.
  const routes = [
    { shortName: "L4", agencyId: "A" },
    { shortName: "L4", agencyId: "B" },
    { shortName: "L4E", agencyId: "C" },
    { shortName: "L4M", agencyId: "A" },
    { shortName: "C8a", agencyId: "R" },
    // The metro publishes its L9 only as two halves; another company has a line called L9.
    { shortName: "L9", agencyId: "D" },
    { shortName: "L9N", agencyId: "TMB" },
    { shortName: "L9S", agencyId: "TMB" },
    { shortName: "L9E", agencyId: "C" },
  ];
  const store = { routesByNameStart: (n: string) => routes.filter((r) => r.shortName.toUpperCase().startsWith(n)).map((r) => ({ ...r, routeId: "x", agencyName: "", longName: null, routeType: 3, color: null, feedId: "f" })) };
  it("takes variants only from an agency that runs the asked line; every variant when no route has that name", () => {
    const l4 = lineFilterOf(store, "L4");
    expect(routes.filter(l4).map((r) => `${r.shortName}/${r.agencyId}`)).toEqual(["L4/A", "L4/B", "L4M/A"]);
    expect(routes.filter(lineFilterOf(store, "C8")).map((r) => r.shortName)).toEqual(["C8a"]);
  });
  it("takes a line an agency runs only as two or more variants, though another company has a line of that name", () => {
    expect(routes.filter(lineFilterOf(store, "l9")).map((r) => `${r.shortName}/${r.agencyId}`)).toEqual(["L9/D", "L9N/TMB", "L9S/TMB"]);
    expect(routes.filter(lineFilterOf(store, "L9N")).map((r) => r.shortName)).toEqual(["L9N"]);
  });
});

describe("stop_board line filter at Atocha (Renfe Madrid slice)", () => {
  let call: (args: Record<string, unknown>) => Promise<{ text: string; s: Record<string, unknown> }>;
  beforeAll(async () => {
    const fx = await buildMadridFixtureStore();
    const ctx = new AppContext({ region: madrid, dataDir: fx.dir, now: () => (RENFE_TU_TS + 10) * 1000, realtime: { env: {}, fetch: fakeFetch().fetch } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    const c = new Client({ name: "line-families", version: "0" });
    await c.connect(b);
    call = async (args) => {
      const r = await c.callTool({ name: "stop_board", arguments: { stop_id: "REN_18000", window_minutes: 120, limit: 20, ...args } });
      return { text: (r.content as Array<{ text?: string }>).map((x) => x.text ?? "").join("\n"), s: r.structuredContent as Record<string, unknown> };
    };
  });

  it("line C4 lists C4a and C4b and says so (es / en)", async () => {
    const en = await call({ line: "C4", language: "en" });
    const lines = new Set((en.s.departures as Array<{ routeShortName: string }>).map((d) => d.routeShortName));
    expect([...lines].sort()).toEqual(["C4a", "C4b"]);
    expect(en.text).toContain("Line C4 includes its variants here: C4a, C4b.");
    expect((await call({ line: "C4", language: "es" })).text).toContain("La línea C4 incluye aquí sus variantes: C4a, C4b.");
  });

  it("line C4a stays exact, with no variants sentence", async () => {
    const r = await call({ line: "C4a", language: "en" });
    expect(new Set((r.s.departures as Array<{ routeShortName: string }>).map((d) => d.routeShortName))).toEqual(new Set(["C4a"]));
    expect(r.text).not.toContain("includes its variants");
  });
});
