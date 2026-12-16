/**
 * Source credits on every answer: the feeds of the store the answer was computed with, and the
 * operators whose real-time payload was fetched, in both the structured and the text copy.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { RegionConfig } from "../../src/config/types.js";
import { creditsFor, creditsShown, feedsShown, sourcesUsed } from "../../src/mcp/attribution.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
const NOW_MS = (RENFE_TU_TS + 30) * 1000;

async function connect(dataDir: string, region: RegionConfig): Promise<Client> {
  const ctx = new AppContext({ region, dataDir, now: () => NOW_MS, realtime: { fetch: fakeFetch().fetch, env: {} } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  return client;
}
const call = async (c: Client, name: string, args: Record<string, unknown> = {}) => {
  const r = await c.callTool({ name, arguments: args });
  const text = (r.content as Array<{ type: string; text?: string }>).find((x) => x.type === "text")?.text ?? "";
  return { isError: !!r.isError, s: r.structuredContent as Structured, text };
};
const ids = (s: Structured) => (s.attribution as Array<{ id: string }>).map((a) => a.id);

describe("sourcesUsed / creditsFor (unit)", () => {
  const answer = {
    staticProvenance: { feeds: [{ feedId: "atm" }] },
    legs: [{ realtime: { operatorId: "tmb", fetchedAt: null } }, { operatorId: "fgc", fetchedAt: "2026-12-11T20:45:33.000Z" }],
  };

  it("collects static feeds from staticProvenance and only operators whose data was fetched", () => {
    const u = sourcesUsed(answer);
    expect([...u.staticFeedIds]).toEqual(["atm"]);
    expect([...u.realtimeOperatorIds]).toEqual(["fgc"]); // tmb was never fetched: not credited
  });

  it("maps them to the region's credit lines, in config order, with the NOTICE wording", () => {
    const c = creditsFor(catalonia, answer);
    expect(c.map((x) => x.id)).toEqual(["mitrams", "atm", "fgc"]);
    expect(c[0]!.text).toContain("Powered by MITRAMS");
    expect(c[0]!.url).toBe("https://www.transportes.gob.es/");
  });

  it("store feeds passed in are credited; echoed client input ('original') is ignored", () => {
    expect(creditsFor(catalonia, { summary: "x" }, ["renfe-cercanias"]).map((c) => c.id)).toEqual(["renfe"]);
    expect(creditsFor(catalonia, { report: { original: { legs: [{ operatorId: "tmb", fetchedAt: "2026-12-11T20:00:00Z" }] } } })).toEqual([]);
  });

  it("nothing used, nothing credited; a region without credits lists none", () => {
    expect(creditsFor(catalonia, { summary: "x" })).toEqual([]);
    expect(creditsFor({ ...catalonia, attribution: undefined }, answer)).toEqual([]);
  });
});

describe("attribution at the tool boundary (Renfe fixture store + recorded Renfe feeds)", () => {
  let client: Client;
  beforeAll(async () => {
    client = await connect((await buildRenfeFixtureStore()).dir, sliceRegion);
  }, 120_000);

  it("plan_journey credits Renfe (static timetable and live trip updates) and nothing it did not use", async () => {
    const { s, text } = await call(client, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" });
    expect(ids(s)).toEqual(["renfe"]); // this store holds no ATM feed, and no FGC/AMB/TMB feed was fetched for this journey
    expect(s.attribution[0]).toEqual({ id: "renfe", text: "Origen de los datos: Renfe Operadora (CC BY 4.0).", url: "https://data.renfe.com/legal" });
    // The text copy carries the same JSON, so a client reading only text sees the credits too.
    expect(JSON.parse(text.slice(text.indexOf("\n\n{") + 2)).attribution).toEqual(s.attribution);
    expect(text.startsWith(s.summary)).toBe(true);
  });

  it("static credits are store-wide: every answer computed with the store credits its feeds", async () => {
    // resolve_stop carries no provenance block, but its candidates come from the timetable store.
    const r = await call(client, "resolve_stop", { query: "Sants" });
    expect(ids(r.s)).toEqual(["renfe"]);
    const bad = await call(client, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-02-30", time: "10:00" });
    expect(bad.s.error.code).toBe("bad-date");
    expect(ids(bad.s)).toEqual(["renfe"]);
  });

  it("an itinerary echoed back from the client cannot add a credit", async () => {
    const plan = await call(client, "plan_journey", { from_stop_id: "ROD_71708", to_stop_id: "ROD_79004", date: "2026-12-11", time: "21:46" });
    const itinerary = { ...plan.s.plan.alternatives[plan.s.plan.recommended].itinerary, injected: { operatorId: "fgc", fetchedAt: "2000-01-01T00:00:00Z" } };
    const chk = await call(client, "check_journey_disruptions", { itinerary });
    expect(chk.s.report.original.injected.operatorId).toBe("fgc"); // echoed back...
    expect(ids(chk.s)).not.toContain("fgc"); // ...but not credited: no FGC feed was fetched
    expect(ids(chk.s)).toContain("renfe");
  });
});

describe("answers without a store", () => {
  it("credit nothing (no static data, nothing fetched)", async () => {
    const empty = await connect(mkdtempSync(join(tmpdir(), "transit-mcp-empty-")), sliceRegion);
    const r = await call(empty, "stop_board", { stop_id: "ROD_71802" });
    expect(r.s.error.code).toBe("no-static-data");
    expect(r.s.attribution).toEqual([]);
  });
});

describe("attribution config is validated with the region", () => {
  const bad = (attribution: unknown) => () => new AppContext({ region: { ...catalonia, attribution } as RegionConfig, dataDir: tmpdir() });
  it("rejects unknown feed or operator ids and malformed entries", () => {
    expect(bad([{ id: "x", text: "Font: X.", url: null, staticFeedIds: ["nope"], realtimeOperatorIds: [] }])).toThrow(/unknown static feed 'nope'/);
    expect(bad([{ id: "x", text: "Font: X.", url: null, staticFeedIds: [], realtimeOperatorIds: ["nope"] }])).toThrow(/unknown operator 'nope'/);
    expect(bad([{ id: "x", text: "Font: X." }])).toThrow(/needs a text, staticFeedIds and realtimeOperatorIds/);
    expect(() => new AppContext({ region: catalonia, dataDir: tmpdir() })).not.toThrow();
  });
});

describe("the text's Sources line: credits for the datasets the answer shows", () => {
  // A store with an ATM stop and route and a Renfe stop; a fetched AMB feed shows as realtimeProvenance.
  const store = {
    getStop: (id: string) => ({ ATM_S: { feedId: "atm" }, ROD_S: { feedId: "renfe-cercanias" } })[id] as never,
    getRoute: (id: string) => ({ ATM_R: { feedId: "atm" } })[id] as never,
  };
  const ids = (c: Array<{ id: string }>) => c.map((x) => x.id);
  const amb = { realtimeProvenance: [{ operatorId: "amb", fetchedAt: "2027-01-13T21:30:00Z" }] };

  it("an ATM bus board fetched with AMB live data credits MITRAMS, ATM and AMB, not Renfe", () => {
    const data = { stop: { stopId: "ATM_S", operatorStopIds: ["ATM_S"] }, departures: [{ routeId: "ATM_R" }], ...amb };
    const feeds = feedsShown(store, data);
    expect([...feeds]).toEqual(["atm"]);
    expect(ids(creditsShown(catalonia, data, feeds))).toEqual(["mitrams", "atm", "amb"]);
  });

  it("a Renfe stop in the answer brings the Renfe credit; an echoed input id does not", () => {
    expect(ids(creditsShown(catalonia, {}, feedsShown(store, { stop: { stopId: "ROD_S" } })))).toEqual(["renfe"]);
    expect([...feedsShown(store, { original: { stopId: "ROD_S" }, filter: { towards: "ROD_S" } })]).toEqual([]);
    // Unknown ids identify nothing: the caller falls back to the whole attribution.
    expect(feedsShown(store, { stop: { stopId: "NOPE" } }).size).toBe(0);
  });
});
