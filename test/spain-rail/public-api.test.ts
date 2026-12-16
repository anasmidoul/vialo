/**
 * The public JSON paths of a spain-rail deployment (the map page's API): /trains/live.json,
 * /trains/network.json, /trains/status.json, /stations.json. Served over the real HTTP server and the
 * Vercel entry, with the Renfe fixture (CC BY 4.0) and its recorded snapshots.
 */
import { createServer as createHttp, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { createVercelHandler } from "../../src/vercel.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { buildSpainRailStore, snapshotFetch, SPAIN_RAIL_FETCHED_AT } from "../helpers/spain-rail-fixture.js";
import { fakeFetch } from "../realtime/helpers.js";
import { sliceRegion } from "../stops/helpers.js";
import { raw, startServer, type Running } from "../remote/helpers.js";

const H = { Host: "127.0.0.1" };
let rail: Running;
let cat: Running;
let dir: string;
const servers: Server[] = [];

beforeAll(async () => {
  dir = (await buildSpainRailStore()).dir;
  rail = await startServer(new AppContext({ region: spainRail, dataDir: dir, now: () => SPAIN_RAIL_FETCHED_AT, realtime: { fetch: snapshotFetch().fetch, env: {} } }));
  const catDir = (await buildRenfeFixtureStore()).dir;
  cat = await startServer(new AppContext({ region: sliceRegion, dataDir: catDir, now: () => SPAIN_RAIL_FETCHED_AT, realtime: { fetch: fakeFetch().fetch, env: {} } }));
}, 180_000);

afterAll(async () => {
  await rail?.app.close();
  await cat?.app.close();
  await Promise.all(servers.map((s) => new Promise((ok) => s.close(ok))));
});

const get = async (r: Running, path: string, headers: Record<string, string> = H) => {
  const res = await raw(r.port, { path, headers });
  return { ...res, json: res.headers["content-type"]?.toString().includes("json") ? JSON.parse(res.body) : null };
};

describe("public JSON API (spain-rail)", () => {
  it("live.json: running trains only, position classes, corrections, credits; CDN-cacheable and CORS-open", async () => {
    const r = await get(rail, "/trains/live.json");
    expect(r.status).toBe(200);
    expect(r.headers["access-control-allow-origin"]).toBe("*");
    expect(r.headers["cache-control"]).toBe("public, max-age=0, s-maxage=20, stale-while-revalidate=40");
    expect(r.headers["set-cookie"]).toBeUndefined();
    const d = r.json;
    expect(d.counts.running).toBe(d.trains.length);
    expect(d.trains.every((t: { state: string }) => t.state === "running")).toBe(true);
    const classes = new Set(d.trains.filter((t: { pos: unknown }) => t.pos).map((t: { pos: { cls: string } }) => t.pos.cls));
    expect([...classes].every((c) => ["reported", "estimated", "stale"].includes(c as string))).toBe(true);
    const reported = d.trains.find((t: { pos: { cls: string } | null }) => t.pos?.cls === "reported");
    expect(reported.pos.src).toBe("Reported position by Renfe");
    expect(JSON.stringify(d)).not.toMatch(/\bGPS\b/);
    expect(d.feeds.find((f: { operatorId: string }) => f.operatorId === "renfe-ld").corrections.join(" ")).toMatch(/header-clock/);
    expect(d.credits.map((c: { text: string }) => c.text).join(" ")).toMatch(/Renfe Operadora.*Powered by MITRAMS/s);
    expect(d.disclaimer).toMatch(/price|precio/i);
  });

  it("network.json: stations and per-feed segments with valid indices, cached for hours", async () => {
    const r = await get(rail, "/trains/network.json");
    expect(r.status).toBe(200);
    expect(r.headers["cache-control"]).toMatch(/s-maxage=21600/);
    const { stations, segments } = r.json;
    expect(stations.length).toBeGreaterThan(500);
    expect(Object.keys(segments).sort()).toEqual(["renfe-cercanias", "renfe-ld"]);
    for (const segs of Object.values(segments) as number[][][]) for (const [a, b] of segs) expect(a! < stations.length && b! < stations.length && a !== b).toBe(true);
    // LD_ and CER_ twins of one register code are one dot.
    expect(stations.filter((s: { name: string }) => s.name === "Madrid-Atocha Cercanías")).toHaveLength(1);
  });

  it("status.json: one train, or a clear refusal of bad input", async () => {
    const ok = await get(rail, "/trains/status.json?number=437&lang=es");
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ status: "ok", mode: "train" });
    expect(ok.json.trains[0].stops.length).toBeGreaterThan(5);
    expect(ok.json.summary).toMatch(/Alvia 00437/);
    for (const q of ["number=", "number=12;drop", "number=437&date=tomorrow"]) expect((await get(rail, `/trains/status.json?${q}`)).status).toBe(400);
  });

  it("stations.json: candidates, town groups and suggestions; q is required", async () => {
    const atocha = await get(rail, "/stations.json?q=atocha");
    expect(atocha.json.status).toBe("ambiguous");
    expect(atocha.json.candidates).toHaveLength(2);
    const typo = await get(rail, "/stations.json?q=zaragosa");
    expect(typo.json.searchedAs).toEqual({ query: "zaragoza", reason: "spelling" });
    expect(typo.json.candidates.every((c: { suggestion: boolean }) => c.suggestion)).toBe(true);
    expect((await get(rail, "/stations.json")).status).toBe(400);
  });

  it("the Host check still applies to the public paths", async () => {
    expect((await get(rail, "/trains/live.json", { Host: "evil.example" })).status).not.toBe(200);
  });

  it("a region without trains (Catalonia) does not serve them", async () => {
    expect((await get(cat, "/trains/live.json")).status).not.toBe(200);
    expect((await get(cat, "/stations.json?q=sants")).status).not.toBe(200);
  });

  it("Vercel entry: /api/mcp?route=<public path> keeps the path's own query; unknown routes go to /mcp", async () => {
    const s = createHttp(
      createVercelHandler({
        TRANSIT_MCP_REGION: "spain-rail",
        TRANSIT_MCP_DATA_DIR: dir,
        TRANSIT_MCP_OFFLINE: "1",
        TRANSIT_MCP_NOW_EPOCH_MS: String(SPAIN_RAIL_FETCHED_AT),
        TRANSIT_MCP_HTTP_ALLOWED_HOSTS: "127.0.0.1",
      }),
    );
    servers.push(s);
    await new Promise<void>((ok) => s.listen(0, "127.0.0.1", ok));
    const port = (s.address() as AddressInfo).port;
    const st = await raw(port, { path: "/api/mcp?route=trains/status.json&number=437", headers: H });
    expect(st.status).toBe(200);
    // Offline: the timetable answers, never presented as live.
    const body = JSON.parse(st.body);
    expect(body.trains[0].trainNumber).toBe("00437");
    expect(body.trains[0].delayLabel).not.toBe("LIVE");
    const other = await raw(port, { path: "/api/mcp?route=../../etc/passwd", headers: H });
    expect(other.headers["access-control-allow-origin"]).toBeUndefined();
  });
});
