/**
 * Cross-region names and coverage messages (src/mcp/router.ts). resolve_stop: an exact name match in one region
 * answers from that region alone (Sagrada Família: exact TMB station in Catalonia, only "Camarena - Sagrada Familia"
 * in Madrid); exact in several stays ambiguous across them. Messages about the covered area name every served region.
 * Madrid's EMT stops 74 "Tarragona" and 75 "Prueba - Manresa" are synthetic rows added for these collisions.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { RegionConfig } from "../../src/config/types.js";
import { AppContext, type ToolContext } from "../../src/mcp/context.js";
import { RegionRouter } from "../../src/mcp/router.js";
import { createServer } from "../../src/mcp/server.js";
import { madrid } from "../../src/regions/madrid.js";
import { buildMadridFixtureStore } from "../helpers/madrid-fixture.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;
const VALENCIA = { lat: 39.4699, lon: -0.3763 };
const CAT = "Catalonia (ATM integrated fare system + Rodalies)";
const MAD = "Comunidad de Madrid (CRTM, EMT, Renfe Cercanías)";

async function connect(ctx: ToolContext): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  return { isError: !!r.isError, s: r.structuredContent as Structured, text: (r.content as Array<{ text: string }>)[0]!.text };
};

describe("cross-region names and coverage messages", () => {
  let catOnly: Client;
  let madOnly: Client;
  let catMad: Client;
  let madCat: Client;
  beforeAll(async () => {
    const [cat, mad] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    const ctx = (region: RegionConfig, dir: string) => new AppContext({ region, dataDir: dir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
    catOnly = await connect(ctx(sliceRegion, cat.dir));
    madOnly = await connect(ctx(madrid, mad.dir));
    catMad = await connect(new RegionRouter([ctx(sliceRegion, cat.dir), ctx(madrid, mad.dir)]));
    madCat = await connect(new RegionRouter([ctx(madrid, mad.dir), ctx(sliceRegion, cat.dir)]));
  });

  it("exact in one region, partial in the other: that region's own answer, whichever region is the default", async () => {
    // Catalonia: "Manresa" (exact) and "Montcada i Reixac-Manresa"; Madrid: only "Prueba - Manresa".
    const own = await call(catOnly, "resolve_stop", { query: "Manresa" });
    expect(own.s.candidates.some((c: Structured) => c.name === "Manresa")).toBe(true);
    expect((await call(madOnly, "resolve_stop", { query: "Manresa" })).s.status).not.toBe("not-found");
    for (const query of ["Manresa", "MANRESA", " manresa. "]) {
      const ownQ = await call(catOnly, "resolve_stop", { query });
      expect(await call(catMad, "resolve_stop", { query })).toEqual(ownQ);
      expect(await call(madCat, "resolve_stop", { query })).toEqual(ownQ);
    }
  });

  it("a name found in one region only answers from it", async () => {
    expect(await call(catMad, "resolve_stop", { query: "Sitges" })).toEqual(await call(catOnly, "resolve_stop", { query: "Sitges" }));
    expect(await call(catMad, "resolve_stop", { query: "Santa Eugenia" })).toEqual(await call(madOnly, "resolve_stop", { query: "Santa Eugenia" }));
    expect(await call(madCat, "resolve_stop", { query: "Sitges" })).toEqual(await call(catOnly, "resolve_stop", { query: "Sitges" }));
  });

  it("exact in both regions stays ambiguous across them, in the configured order", async () => {
    for (const [client, order] of [
      [catMad, ["catalonia", "madrid"]],
      [madCat, ["madrid", "catalonia"]],
    ] as const) {
      const r = await call(client, "resolve_stop", { query: "Tarragona" });
      expect(r.s.status).toBe("ambiguous");
      expect(r.s.regions.map((x: Structured) => x.region)).toEqual(order);
      expect(r.s.candidates.filter((c: Structured) => c.name === "Tarragona").map((c: Structured) => c.region).sort()).toEqual(["catalonia", "madrid"]);
      expect(r.text).toMatch(/not picking one/);
    }
  });

  it("an explicit region narrows to that region's own answer", async () => {
    for (const query of ["Tarragona", "Manresa"]) {
      expect(await call(catMad, "resolve_stop", { query, region: "madrid" })).toEqual(await call(madOnly, "resolve_stop", { query }));
      expect(await call(madCat, "resolve_stop", { query, region: "catalonia" })).toEqual(await call(catOnly, "resolve_stop", { query }));
    }
  });

  it("no match anywhere: the default region's not-found answer, which names no region", async () => {
    const own = await call(catOnly, "resolve_stop", { query: "Nowhere Xyz" });
    expect(own.s.status).toBe("not-found");
    expect(own.text).not.toMatch(/Catalonia|Madrid/);
    expect(await call(catMad, "resolve_stop", { query: "Nowhere Xyz" })).toEqual(own);
  });

  it("operator_id lists every served region's operators; an id none has is refused", async () => {
    const opDesc = async (c: Client) =>
      ((await c.listTools()).tools.find((t) => t.name === "resolve_stop")!.inputSchema.properties as Structured).operator_id.description as string;
    expect(await opDesc(catOnly)).not.toMatch(/'emt-madrid'/);
    for (const c of [catMad, madCat]) expect(await opDesc(c)).toMatch(/'tmb'.*'emt-madrid'|'emt-madrid'.*'tmb'/);
    expect((await call(catMad, "resolve_stop", { query: "Prueba", operator_id: "emt-madrid" })).s).toEqual(
      (await call(madOnly, "resolve_stop", { query: "Prueba", operator_id: "emt-madrid" })).s,
    );
    const bogus = await call(catMad, "resolve_stop", { query: "Sants", operator_id: "nope" });
    expect(bogus.isError).toBe(true);
    expect(bogus.text).toMatch(/tmb/);
    expect(bogus.text).toMatch(/emt-madrid/);
  });

  describe("a location outside every served region", () => {
    const point = { ...VALENCIA, location_consent: true };
    const outside = (names: string) => `The location is outside the area this server covers (${names}); no stops or alerts are known there.`;

    it("nearby and service_alerts: one region keeps its text; several name every region, default first", async () => {
      for (const tool of ["nearby", "service_alerts"]) {
        const own = await call(catOnly, tool, point);
        expect(own.s.status).toBe("out-of-region");
        expect(own.s.message).toBe(outside(CAT)); // unchanged single-region text
        expect((await call(madOnly, tool, point)).s.message).toBe(outside(MAD));
        for (const [client, names] of [
          [catMad, `${CAT} and ${MAD}`],
          [madCat, `${MAD} and ${CAT}`],
        ] as const) {
          const r = await call(client, tool, point);
          expect(r.isError).toBe(own.isError);
          expect(r.s.status).toBe("out-of-region");
          expect(r.s.message).toBe(outside(names));
          expect(r.s.alternatives).toEqual(own.s.alternatives);
          expect(r.s.summary).toBe(`${outside(names)} ${own.s.alternatives.join(" Or: ")}`);
        }
      }
    });

    it("plan_journey from coordinates: the same answer as one region, naming no region", async () => {
      const args = { from_lat: VALENCIA.lat, from_lon: VALENCIA.lon, to_lat: 39.48, to_lon: -0.37, location_consent: true, date: "2026-12-11", time: "21:30" };
      const own = await call(catOnly, "plan_journey", args);
      expect(own.text).not.toMatch(/Catalonia|Madrid/);
      expect(await call(catMad, "plan_journey", args)).toEqual(own);
      expect(await call(madCat, "plan_journey", args)).toEqual(await call(madOnly, "plan_journey", args));
    });
  });
});
