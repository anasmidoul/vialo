/**
 * Real-time answers for spain-rail through the MCP tools, on the recorded Renfe snapshots
 * (2026-12-16 17:40:13Z, CC BY 4.0): one departure per train, one reading of a train the feed reports
 * twice, and honest answers when a feed fails or is old.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { boardPhrases } from "../../src/stops/phrases.js";
import { buildSpainRailStore, snapshotFetch, SPAIN_RAIL_FETCHED_AT, SPAIN_RAIL_RT } from "../helpers/spain-rail-fixture.js";
import { call, type Structured } from "../remote/helpers.js";

const clients: Client[] = [];
async function connect(offsetMs = 0, files: Record<string, string> = SPAIN_RAIL_RT): Promise<Client> {
  const { dir } = await buildSpainRailStore();
  const ctx = new AppContext({ region: spainRail, dataDir: dir, now: () => SPAIN_RAIL_FETCHED_AT + offsetMs, realtime: { fetch: snapshotFetch(files).fetch, env: {} } });
  const [x, y] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(x);
  const client = new Client({ name: "spain-rail-rt-test", version: "0" });
  await client.connect(y);
  clients.push(client);
  return client;
}

let client: Client;
beforeAll(async () => {
  client = await connect();
}, 180_000);
afterAll(() => Promise.all(clients.map((c) => c.close())));

const rows = (s: Structured, prefix: string) => (s.departures as Structured[]).filter((d) => d.tripId.startsWith(prefix));

describe("stop_board on Renfe live data", () => {
  it("one AVE 03192 at Sants, though the timetable has it as two segment trips (Figueres and Sants → Madrid)", async () => {
    const r = await call(client, "stop_board", { stop_id: "ROD_71801", limit: 50, window_minutes: 30 });
    const ave = rows(r.s, "LD_03192");
    expect(ave).toHaveLength(1);
    expect(ave[0]).toMatchObject({ scheduledLocal: "18:55", liveLocal: "18:59", status: "live" });
    expect(r.text.match(/AVE → Madrid/g)).toHaveLength(1);
    // R1 25666: only a trip-level delay in the feed, so no stop is named for it; R2 25450: +14 min at stop 2.
    expect(rows(r.s, "ROD_5149X25666R1")[0]).toMatchObject({ delaySource: "feed-trip-delay", propagatedFrom: null });
    expect(r.text).toContain("R1 → L'Hospitalet de Llobregat · <1 min (18:41) · ESTIMACIÓN EN VIVO (22 min late)\n");
    expect(r.text).toContain("R2 → Sant Celoni · 4 min (18:45) · ESTIMACIÓN EN VIVO (14 min late at an earlier stop)");
  });

  it("a train the feed reports both CANCELED and running with skipped stops: running here, as train_status says", async () => {
    // Renfe 71852 (Santander → Oviedo): a bare CANCELED entity plus an update (+24 min, last three stops skipped).
    const r = await call(client, "stop_board", { stop_id: "ROD_05551", language: "en" });
    const [row] = rows(r.s, "LD_71852");
    const t = await call(client, "train_status", { train_number: "71852" });
    // Running, not cancelled. Its fresh position (Poo) is > 15 min behind timetable + 24 min, so train_status does
    // not use that delay (delayConflict), and neither does the board: no live time, and why.
    expect(t.s.trains[0]).toMatchObject({ state: "running", delaySeconds: null, delayConflict: { reason: "position-behind", feedDelaySeconds: 1440 } });
    expect(row).toMatchObject({ status: "scheduled-only", delaySeconds: null, liveTime: null, reasonCode: "delay-contradicted", dataStatus: "SIN DATOS EN TIEMPO REAL" });
    expect(row!.statusReason).toContain("reported position (Poo");
    expect(r.text).not.toMatch(/CANCEL/);
  });

  it("a stop where the train only sets down is never a departure, live or not; train_status still names it skipped (Renfe 18035)", async () => {
    // 18035 (four segment trips) sets down only at Madrid-Puerta de Atocha (pickup_type 1), which the update also skips.
    const r = await call(client, "stop_board", { stop_id: "ROD_18000", limit: 50, window_minutes: 60 });
    expect(rows(r.s, "LD_18035")).toEqual([]);
    const t = await call(client, "train_status", { train_number: "18035" });
    const stops = (t.s.trains as Structured[])[0]!.stops as Structured[];
    expect(stops.find((x) => x.stopId === "ROD_18000")).toMatchObject({ skipped: true, boarding: "none" });
  });

  it("a stale feed: every time is NO LIVE DATA, with the feed's age; its cancellations are not shown as live", async () => {
    const stale = await connect(10 * 60_000);
    const r = await call(stale, "stop_board", { stop_id: "ROD_71801", limit: 10, language: "en" });
    const deps = r.s.departures as Structured[];
    expect(deps.length).toBeGreaterThan(0);
    expect(deps.every((d) => d.dataStatus === "SIN DATOS EN TIEMPO REAL" && d.reasonCode === "stale-feed" && d.liveTime === null)).toBe(true);
    expect(r.text).toMatch(/live feed too old: 60\d s old/);
    expect(r.text).not.toMatch(/· LIVE|CANCELED/);
  });

  it("feeds down: NO LIVE DATA rows, and alerts said to be unusable now, not absent", async () => {
    const down = await connect(0, {});
    const b = await call(down, "stop_board", { stop_id: "ROD_71801", language: "es" });
    expect((b.s.departures as Structured[]).every((d) => d.dataStatus === "SIN DATOS EN TIEMPO REAL")).toBe(true);
    const a = await call(down, "service_alerts", { stop_id: "ROD_71801" });
    expect(a.text).toMatch(/Rodalies de Catalunya \(Renfe\): alert feed not usable now \(/);
    expect(a.text).toMatch(/Renfe AV\/LD\/MD: no alert feed available \(feed-kind-not-available\)/);
  });
});

describe("board phrases", () => {
  it("name every operator-level reason the realtime service gives, in each language (never a raw code)", () => {
    for (const lang of ["en", "es", "ca"]) {
      const why = boardPhrases(lang).why;
      for (const code of ["no-trip-updates", "missing-feed-timestamp", "static-feed-expired", "stale-feed", "fetch-failed", "low-resolution-rate"]) {
        expect(why[code], `${lang} ${code}`).toBeTruthy();
      }
    }
  });
});
