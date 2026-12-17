/**
 * The spain-rail region through the MCP server (in-memory client), on the Renfe fixture (CC BY 4.0):
 * train_status exists only where a region has trains, fares answer "no official price data", the
 * coverage report names what is not loaded, and the region config is validated.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { getRegion, validateRegion } from "../../src/regions/index.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { buildSpainRailStore, snapshotFetch, SPAIN_RAIL_FETCHED_AT } from "../helpers/spain-rail-fixture.js";
import { call } from "../remote/helpers.js";
// @ts-expect-error -- plain JS module of the Vercel entry, no type declarations
import { deploymentDefaults } from "../../api/_defaults.js";

let client: Client;

beforeAll(async () => {
  const { dir } = await buildSpainRailStore();
  const ctx = new AppContext({ region: spainRail, dataDir: dir, now: () => SPAIN_RAIL_FETCHED_AT, realtime: { fetch: snapshotFetch().fetch, env: {} } });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(x);
  client = new Client({ name: "spain-rail-test", version: "0" });
  await client.connect(y);
}, 180_000);

afterAll(() => client?.close());

describe("spain-rail MCP tools", () => {
  it("adds train_status to the same tools; no operator-specific tools", async () => {
    const names = (await client.listTools()).tools.map((t) => t.name).sort();
    expect(names).toContain("train_status");
    expect(names.filter((n) => /renfe|ouigo|alsa|iryo/i.test(n))).toEqual([]);
    expect(client.getInstructions()).toMatch(/train_status/);
  });

  it("train_status: one train (structured), a delayed list, and language", async () => {
    const one = await call(client, "train_status", { train_number: "437", language: "es" });
    expect(one.isError).toBe(false);
    expect(one.s.trains[0]).toMatchObject({ trainNumber: "00437", product: "Alvia" });
    expect(one.text).toMatch(/EN TIEMPO REAL/);
    expect(one.s.staticProvenance).toBeDefined();
    const list = await call(client, "train_status", { delayed_only: true, product: "high-speed", limit: 5 });
    expect(list.s.trains.length).toBeLessThanOrEqual(5);
    expect(list.s.trains.every((t: { category: string; delaySeconds: number }) => t.category === "high-speed" && t.delaySeconds >= 300)).toBe(true);
    const near = await call(client, "train_status", { near_stop_id: "ROD_60000", radius_km: 40, limit: 3 });
    expect(near.isError).toBe(false);
  });

  it("train_status cancelled_only: cancelled trains only; refused with filters a cancelled train cannot meet", async () => {
    const r = await call(client, "train_status", { cancelled_only: true, limit: 50 });
    expect(r.isError).toBe(false);
    expect(r.s.trains.length).toBeGreaterThan(0);
    expect(r.s.trains.every((t: { state: string }) => t.state === "cancelled")).toBe(true);
    expect(r.s.feedAgeSeconds).toBeTypeOf("number");
    const bad = await call(client, "train_status", { cancelled_only: true, delayed_only: true });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/cancelled_only/);
  });

  it("fare_quote: an explicit 'no official price data' answer, never a number", async () => {
    const r = await call(client, "fare_quote", { from_stop_id: "ROD_60000", to_stop_id: "ROD_71801" });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/no-official-price-data|official/i);
    expect(r.text).not.toMatch(/\d+[.,]\d{2}\s*(€|EUR)/);
  });

  it("plan_journey: train number and product per leg; the fare note says no price data", async () => {
    const r = await call(client, "plan_journey", { from_stop_id: "ROD_60000", to_stop_id: "ROD_71801", date: "2026-12-16", time: "16:00" });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/(AVE|Avlo|Alvia|Intercity|Euromed|AVE Internacional) \d{5}/);
    expect(r.text).not.toMatch(/\bbook(able)?\b(?! ?ing is not)/i);
  });

  it("coverage_report: optional feeds not loaded and what is not covered are named", async () => {
    const r = await call(client, "coverage_report");
    expect(r.text).toMatch(/ouigo.*NOT loaded/i);
    expect(r.text).toMatch(/iryo: not covered/);
  });

  it("coverage notes say iryo is covered neither by timetable nor by live data", () => {
    const note = spainRail.coverageNotes?.find((n) => n.startsWith("iryo:"));
    expect(note).toMatch(/not covered/);
    expect(note).toMatch(/timetables, journeys or live data/);
  });

  it("coverage notes place ex-FEVE lines in Renfe's own files, timetable and live kept apart", () => {
    const note = spainRail.coverageNotes?.find((n) => n.startsWith("Ex-FEVE"));
    expect(note).toMatch(/AV\/LD\/MD timetable with a live delay per train/);
    expect(note).toMatch(/Cercanías timetable with live delays/);
    expect(note).toMatch(/checked 2026-12-17/);
    expect(note).not.toMatch(/NAP/);
  });

  it("coverage_report: OUIGO and ALSA are timetable-only, never live, and the missing NAP key is named", async () => {
    const r = await call(client, "coverage_report");
    for (const name of ["OUIGO España", "ALSA"]) {
      expect(r.text).toContain(`- ${name}: no verified live data source.`);
      expect(r.text).not.toMatch(new RegExp(`${name}: live data`));
    }
    expect(r.text).toMatch(/Timetable 'ouigo' NOT loaded/);
    expect(r.text).toMatch(/Timetable 'alsa' NOT loaded/);
    expect(r.text).toMatch(/OUIGO \(NAP file 1766\) and ALSA \(NAP file 1133\): timetables only, and only when the server has NAP_API_KEY/);
    expect(r.text).toMatch(/without it neither is loaded/);
    for (const id of ["ouigo", "alsa"]) {
      const op = r.s.operators.find((o: { operatorId: string }) => o.operatorId === id);
      expect(Object.values(op.capabilities).every((c) => c === "none")).toBe(true);
      expect(op.feeds).toEqual([]);
      expect(op.noRealtimeReason).toMatch(/no open real-time data .*timetable only .*NAP_API_KEY/);
    }
  });

  it("resolve_stop text lists the town's stations", async () => {
    const r = await call(client, "resolve_stop", { query: "Lerida" });
    expect(r.text).toMatch(/Lleida-Pirineus/);
    expect(r.text).toMatch(/Stations in Lleida/);
  });
});

describe("region config", () => {
  it("spain-rail is registered and valid", () => {
    expect(getRegion("spain-rail")).toBe(spainRail);
    expect(() => validateRegion(spainRail)).not.toThrow();
  });

  it("OUIGO and ALSA: optional NAP timetables behind NAP_API_KEY, no live feed, no train-number claim", () => {
    for (const id of ["ouigo", "alsa"]) {
      const op = spainRail.operators.find((o) => o.id === id)!;
      expect(op.realtimeFeedIds).toEqual([]);
      expect(op.noRealtimeReason).toMatch(/^(OUIGO|ALSA) publishes no open real-time data/);
      expect(spainRail.realtimeFeeds.filter((f) => f.operatorId === id)).toEqual([]);
      const feed = spainRail.staticFeeds.find((f) => f.id === id)!;
      expect(feed).toMatchObject({ optional: true, skipIfExpired: true });
      expect(feed.tripShortNameIsNumber).toBeUndefined();
      expect(feed.sources).toContainEqual(expect.objectContaining({ kind: "url", auth: expect.objectContaining({ envVar: "NAP_API_KEY" }) }));
      expect(feed.description).toMatch(/needs NAP_API_KEY/);
    }
    expect(spainRail.trains!.operators.map((t) => t.operatorId)).not.toContain("ouigo");
  });

  it("bad train products, transfer buffers, trip-number patterns and catalogue ids are refused", () => {
    const t = spainRail.trains!;
    const bad = [
      { ...spainRail, trains: { ...t, operators: [{ ...t.operators[0]!, operatorId: "nope" }] } },
      { ...spainRail, trains: { ...t, operators: [{ ...t.operators[0]!, products: [{ routeIdPattern: "(", product: "X", category: "regional" as const }] }] } },
      { ...spainRail, planner: { ...spainRail.planner, transferBuffers: [{ routeIdPattern: "[", seconds: 60, reason: "x" }] } },
      { ...spainRail, staticFeeds: spainRail.staticFeeds.map((f) => ({ ...f, tripShortNamePattern: "(" })) },
      { ...spainRail, placeCatalogue: { ...spainRail.placeCatalogue!, id: "renfe-ld" } },
    ];
    for (const r of bad) expect(() => validateRegion(r)).toThrow(/Invalid region 'spain-rail'/);
  });

  it("api/mcp.js: the Catalan FGC default never reaches spain-rail (its operator ids differ)", () => {
    expect(deploymentDefaults({ TRANSIT_MCP_REGION: "spain-rail" })).toEqual({});
  });
});
