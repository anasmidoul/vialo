/**
 * Cross-region names and coverage messages (src/mcp/router.ts). resolve_stop: an exact name match in one region
 * answers from that region alone (Sagrada Família: exact TMB station in Catalonia, only "Camarena - Sagrada Familia"
 * in Madrid); exact in several stays ambiguous across them. Messages about the covered area name every served region.
 * Madrid's EMT stops 74 "Tarragona", 75 "Prueba - Manresa" and 76 "Av. Gelida - Barcelona" are synthetic rows added
 * for these collisions.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { RegionConfig } from "../../src/config/types.js";
import { AppContext, type ToolContext } from "../../src/mcp/context.js";
import { RegionRouter } from "../../src/mcp/router.js";
import { ok } from "../../src/mcp/respond.js";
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
const MAD = "Comunidad de Madrid (CRTM, EMT, Renfe Cercanías; Metro de Madrid stations only, no times)";

async function connect(ctx: ToolContext): Promise<Client> {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  // An unresolved place names the regions served (its own test in router-names.test.ts), which differ between these servers.
  const own = (t: string) => t.replace(/\nStops and timetables here cover only .*/, "");
  const s = r.structuredContent as Structured;
  return { isError: !!r.isError, s: typeof s?.summary === "string" ? { ...s, summary: own(s.summary) } : s, text: own((r.content as Array<{ text: string }>)[0]!.text) };
};

describe("cross-region names and coverage messages", () => {
  let catOnly: Client;
  let madOnly: Client;
  let catMad: Client;
  let madCat: Client;
  let catNoMad: Client;
  let catDir: string;
  /** A new server (own live-feed caches) for the region ids given, default first: answers that read live data compare only between fresh servers. */
  let fresh: (...ids: Array<"catalonia" | "madrid">) => Promise<Client>;
  beforeAll(async () => {
    const [cat, mad] = await Promise.all([buildRenfeFixtureStore(), buildMadridFixtureStore()]);
    const ctx = (region: RegionConfig, dir: string) => new AppContext({ region, dataDir: dir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
    catOnly = await connect(ctx(sliceRegion, cat.dir));
    madOnly = await connect(ctx(madrid, mad.dir));
    catMad = await connect(new RegionRouter([ctx(sliceRegion, cat.dir), ctx(madrid, mad.dir)]));
    madCat = await connect(new RegionRouter([ctx(madrid, mad.dir), ctx(sliceRegion, cat.dir)]));
    catNoMad = await connect(new RegionRouter([ctx(sliceRegion, cat.dir), ctx(madrid, mkdtempSync(join(tmpdir(), "transit-mcp-no-store-")))]));
    catDir = cat.dir;
    fresh = (...ids) => {
      const cs = ids.map((id) => (id === "catalonia" ? ctx(sliceRegion, cat.dir) : ctx(madrid, mad.dir)));
      return connect(cs.length > 1 ? new RegionRouter(cs) : cs[0]!);
    };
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

  it("the city a name gives picks the region, over a street elsewhere with that city in its name", async () => {
    // "Gelida, Barcelona": Catalonia's Gelida, not Madrid's "Av. Gelida - Barcelona" (which has every word).
    const cases: Array<[string, Client]> = [["Gelida, Barcelona", catOnly], ["Tarragona, Barcelona", catOnly], ["Tarragona, Madrid", madOnly], ["Manresa, Madrid", madOnly]];
    for (const [query, own] of cases) {
      const ownQ = await call(own, "resolve_stop", { query });
      expect(ownQ.s.status).not.toBe("not-found");
      expect(await call(catMad, "resolve_stop", { query })).toEqual(ownQ);
      expect(await call(madCat, "resolve_stop", { query })).toEqual(ownQ);
    }
  });

  it("a translated name does not hide the region where the rider's own words are a longer name", async () => {
    // Catalonia's vocabulary folds aeropuerto to aeroport ("El Prat Aeroport"); Madrid has "Madrid-Aeropuerto T4".
    const both = async (query: string) => (await call(catMad, "resolve_stop", { query })).s.regions?.map((x: Structured) => x.region);
    expect(await both("Aeropuerto")).toEqual(["catalonia", "madrid"]);
    expect(await both("Aeroport")).toBeUndefined(); // Catalan: only Catalonia has it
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

  it("an unresolved place says which regions are covered, for a city elsewhere; a resolved one does not", async () => {
    const summary = async (c: Client, name: string, args: Record<string, unknown>) => ((await c.callTool({ name, arguments: args })).structuredContent as Structured).summary as string;
    const line = (names: string) => `\nStops and timetables here cover only ${names}: if the rider means a city elsewhere, say it is not covered yet.`;
    const both = line("Catalonia and Comunidad de Madrid");
    for (const query of ["Tarragona", "Santa", "Nowhere Xyz"]) expect(await summary(catMad, "resolve_stop", { query })).toContain(both);
    expect(await summary(madOnly, "resolve_stop", { query: "Nowhere Xyz" })).toContain(line("Comunidad de Madrid"));
    for (const [from_query, to_query] of [["Nowhere Xyz", "Nowhere Abc"], ["Santa", "Tarragona"]]) expect(await summary(catMad, "plan_journey", { from_query, to_query })).toContain(both);
    expect(await summary(catMad, "resolve_stop", { query: "Gelida, Barcelona" })).toMatch(/^Resolved to [^\n]*$/);
    expect(await summary(catMad, "stop_board", { stop_id: "NOPE_1" })).not.toContain("cover only");
  });

  it("operator_id lists every served region's operators; an id none has is refused", async () => {
    const opDesc = async (c: Client) =>
      ((await c.listTools()).tools.find((t) => t.name === "resolve_stop")!.inputSchema.properties as Structured).operator_id.description as string;
    expect(await opDesc(catOnly)).not.toMatch(/'emt-madrid'/);
    expect(await opDesc(catMad)).toMatch(/^Operator id, by region: catalonia: .*'tmb'.*; madrid: .*'emt-madrid'/);
    expect(await opDesc(madCat)).toMatch(/^Operator id, by region: madrid: .*'emt-madrid'.*; catalonia: .*'tmb'/);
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

    it("plan_journey from coordinates: the same sentence, not 'no stop near you'", async () => {
      const args = { from_lat: VALENCIA.lat, from_lon: VALENCIA.lon, to_lat: 39.48, to_lon: -0.37, location_consent: true, date: "2026-12-11", time: "21:30" };
      for (const [client, names] of [[catOnly, CAT], [madOnly, MAD], [catMad, `${CAT} and ${MAD}`]] as const) {
        const r = await call(client, "plan_journey", args);
        expect(r.s.error).toMatchObject({ code: "out-of-region", message: outside(names) });
      }
    });
  });

  describe("journeys by place name pick the region of the names", () => {
    const when = { date: "2026-12-11", time: "21:30" };
    const journey = (from_query: string, to_query: string) => ({ from_query, to_query, ...when });
    const same = async (tool: string, args: Record<string, unknown>, router: Array<"catalonia" | "madrid">, own: "catalonia" | "madrid") => {
      const { region: _omit, ...ownArgs } = args;
      expect(await call(await fresh(...router), tool, args)).toEqual(await call(await fresh(own), tool, ownArgs));
    };

    it("names in one region only: that region's answer, whichever is the default", async () => {
      expect((await call(madOnly, "plan_journey", journey("Aravaca", "Majadahonda"))).s.error).toBeUndefined();
      for (const tool of ["plan_journey", "check_journey_disruptions"]) {
        await same(tool, journey("Aravaca", "Majadahonda"), ["catalonia", "madrid"], "madrid");
        await same(tool, journey("Sitges", "Gavà"), ["madrid", "catalonia"], "catalonia");
      }
    });

    it("exact names win; partial matches decide only when the exact ones would split the journey", async () => {
      // Tarragona: exact in both; Manresa: exact in Catalonia only.
      await same("plan_journey", journey("Manresa", "Tarragona"), ["madrid", "catalonia"], "catalonia");
      // Manresa (exact in Catalonia, partial in Madrid) to Aravaca (Madrid only): only Madrid has both.
      await same("plan_journey", journey("Manresa", "Aravaca"), ["catalonia", "madrid"], "madrid");
    });

    it("the city a name gives picks the region; two cities are two regions", async () => {
      const args = journey("Gelida, Barcelona", "Tarragona");
      expect((await call(catOnly, "plan_journey", args)).s.error?.code).not.toBe("place-ambiguous");
      await same("plan_journey", args, ["madrid", "catalonia"], "catalonia");
      await same("plan_journey", journey("Aravaca, Madrid", "Majadahonda"), ["catalonia", "madrid"], "madrid");
      for (const [from, to] of [["Gelida, Barcelona", "Tarragona, Madrid"], ["Barcelona", "Madrid"], ["Barcelona Sants", "Madrid"]] as const) {
        expect((await call(catMad, "plan_journey", journey(from, to))).s.error.code).toBe("several-regions");
      }
    });

    it("names in different regions, or matching several, get an honest error; no match at all goes to the default region", async () => {
      const cross = await call(catMad, "plan_journey", journey("Aravaca", "Sitges"));
      expect(cross.isError).toBe(true);
      expect(cross.s.error.code).toBe("several-regions");
      const both = await call(catMad, "plan_journey", journey("Santa", "Tarragona"));
      expect(both.isError).toBe(true);
      expect(both.s.error.code).toBe("region-ambiguous");
      expect(both.text).toMatch(/'catalonia' or 'madrid'/);
      // A name found nowhere is said to be, and not to exist in both.
      const half = await call(catMad, "plan_journey", journey("Nowhere Xyz", "Santa"));
      expect(half.s.error.message).toMatch(/^No stop named 'Nowhere Xyz' in any region covered\. Stops named 'Santa' exist in /);
      // Narrowed by region: that region's own answer.
      await same("plan_journey", { ...journey("Santa", "Tarragona"), region: "madrid" }, ["catalonia", "madrid"], "madrid");
      await same("plan_journey", journey("Nowhere Xyz", "Nowhere Abc"), ["madrid", "catalonia"], "madrid");
    });
  });

  describe("resolve_stop across regions", () => {
    it("a merged answer lists each region's candidates (no 'Resolved to'), with one attribution and one Sources line", async () => {
      const r = await call(catMad, "resolve_stop", { query: "Tarragona" });
      expect(r.text).not.toMatch(/Resolved to/);
      expect(r.text).toMatch(/^Matches in .*\n\nCatalonia [^\n]*: 1\. Tarragona \[/m);
      expect(r.text.match(/Sources:/g)).toHaveLength(1);
      const ids = r.s.attribution.map((a: Structured) => a.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids.length).toBeGreaterThan(0);
    });

    it("nothing found: one region's suggestions as on its own", async () => {
      const mad = await call(madOnly, "resolve_stop", { query: "x10001" });
      expect(mad.s.suggestions.length).toBeGreaterThan(0);
      expect(await call(catMad, "resolve_stop", { query: "x10001" })).toEqual(mad);
    });

    it("a region that cannot be searched is named, not silently skipped", async () => {
      const own = await call(catOnly, "resolve_stop", { query: "Sitges" });
      const r = await call(catNoMad, "resolve_stop", { query: "Sitges" });
      expect(r.s.status).toBe(own.s.status);
      expect(r.s.summary).toMatch(new RegExp(`^${own.s.summary.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\nComunidad de Madrid .* could not be searched: No static timetable data`));
      expect(r.text.startsWith(r.s.summary)).toBe(true);
    });

    it("several regions' suggestions are merged, tagged by region (router unit)", async () => {
      const ctx = (region: RegionConfig) => new AppContext({ region, dataDir: catDir, now: () => NOW_MS });
      const router = new RegionRouter([ctx(sliceRegion), ctx(madrid)]);
      const cand = (stopId: string) => ({ stopId, name: `Stop ${stopId}`, operatorStops: [{ stopId, operatorName: "Op", lines: [] }], lines: [], matchedBy: "stop-code" });
      const r = await router.dispatch("resolve_stop", { query: "q1" }, async () =>
        ok("Nothing.", { status: "not-found", candidates: [], suggestions: [cand(router.region.id === "madrid" ? "M1" : "C1")], message: "Nothing." }),
      );
      const s = r.structuredContent as Structured;
      expect(s.status).toBe("not-found");
      expect(s.suggestions.map((c: Structured) => [c.stopId, c.region])).toEqual([
        ["C1", "catalonia"],
        ["M1", "madrid"],
      ]);
      expect((r.content[0] as { text: string }).text).toMatch(/not assumed/);
    });
  });

  it("coverage_report without region adds one line naming the other served regions", async () => {
    const own = await call(catOnly, "coverage_report");
    const r = await call(catMad, "coverage_report");
    expect(r.s.summary).toBe(`${own.s.summary}\nThis server also covers ${MAD} (region 'madrid'): call coverage_report with region for its coverage.`);
    expect({ ...r.s, summary: own.s.summary }).toEqual(own.s);
  });

  it("recommend_fare_title by zones names no region: the answer says which one it is for; region or stops leave it out", async () => {
    const args = { trips_per_month: 40, zones: 1 };
    const own = await call(catOnly, "recommend_fare_title", args);
    const r = await call(catMad, "recommend_fare_title", args);
    expect(r.s.summary).toBe(`${own.s.summary}\nThis answer is for ${CAT}: the call named no region. For ${MAD} (region 'madrid'), call again with region.`);
    expect(r.text).toContain("the call named no region");
    expect(await call(catMad, "recommend_fare_title", { ...args, region: "catalonia" })).toEqual(own);
    const byStops = await call(catMad, "recommend_fare_title", { trips_per_month: 40, from_stop_id: "ROD_71801", to_stop_id: "ROD_71708" });
    expect(byStops.text).not.toContain("named no region");
  });

  describe("an explicit region contradicted by the call", () => {
    it("a stop id or a location of another served region: region-mismatch naming the stop's region", async () => {
      const stop = await call(catMad, "stop_board", { stop_id: "REN_10000", region: "catalonia" });
      expect(stop.isError).toBe(true);
      expect(stop.s.error.code).toBe("region-mismatch");
      expect(stop.text).toMatch(/Stop REN_10000 is in Comunidad de Madrid .*\(region 'madrid'\), not in Catalonia/);
      const near = await call(catMad, "nearby", { lat: 40.4215, lon: -3.719, location_consent: true, region: "catalonia" });
      expect(near.s.error.code).toBe("region-mismatch");
      expect(near.text).toMatch(/The location is in Comunidad de Madrid/);
      // Outside every region: the region's own refusal, naming every served region (true for this point).
      const out = await call(catMad, "nearby", { ...VALENCIA, location_consent: true, region: "catalonia" });
      expect(out.s.status).toBe("out-of-region");
      expect(out.s.message).toMatch(/and Comunidad de Madrid/);
      // Agreeing ids and regions route as before.
      expect(await call(await fresh("catalonia", "madrid"), "stop_board", { stop_id: "REN_10000", region: "madrid", window_minutes: 60 })).toEqual(
        await call(await fresh("madrid"), "stop_board", { stop_id: "REN_10000", window_minutes: 60 }),
      );
    });

    it("a store error while looking up a stop surfaces instead of routing to the default region", () => {
      const ctx = (region: RegionConfig) => new AppContext({ region, dataDir: catDir, now: () => NOW_MS });
      const broken = ctx(sliceRegion);
      broken.get = () => {
        throw new Error("SQLITE_CORRUPT");
      };
      expect(() => new RegionRouter([broken, ctx(madrid)]).select({ stop_id: "X_1" })).toThrow(/SQLITE_CORRUPT/);
    });
  });
});
