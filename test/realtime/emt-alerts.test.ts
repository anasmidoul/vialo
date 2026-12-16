/**
 * EMT Madrid service alerts (GTFS-RT, openapi.emtmadrid.es): SYNTHETIC feeds written from the format observed on
 * 2026-12-16 (alerts name lines by EMT route_id, zero-padded; stop ids empty; Spanish text only). Every id, text and
 * period here is invented; no EMT response is copied. Run against the Madrid fixture store (synthetic EMT lines 001
 * "1" and 361 "001", both serving stops 72 and 73).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { madrid } from "../../src/regions/madrid.js";
import { buildMadridFixtureStore, type MadridFixture } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "./helpers.js";

const T = GtfsRealtimeBindings.transit_realtime;
const EMT_URL = madrid.realtimeFeeds.find((f) => f.id === "emt-alerts")!.transport;
const NOW_S = RENFE_TU_TS + 10;
const OP = "emt-madrid";

type Al = { id: string; route?: string; stop?: string; start?: number; end?: number; header: string; desc?: string };
const es = (text: string) => ({ translation: [{ text, language: "es" }] });
function feed(alerts: Al[], headerTs = NOW_S - 3): Uint8Array {
  return T.FeedMessage.encode(
    T.FeedMessage.fromObject({
      header: { gtfsRealtimeVersion: "2.0", incrementality: 0, timestamp: headerTs },
      entity: alerts.map((a) => ({
        id: a.id,
        alert: {
          activePeriod: a.start !== undefined || a.end !== undefined ? [{ start: a.start, end: a.end }] : [],
          // EMT sends an empty stop_id next to the line.
          informedEntity: [{ routeId: a.route ?? "", stopId: a.stop ?? "" }],
          headerText: es(a.header),
          descriptionText: es(a.desc ?? a.header),
        },
      })),
    }),
  ).finish();
}

const ACTIVE: Al = { id: "s1", route: "001", start: NOW_S - 3600, end: NOW_S + 3600, header: "Línea 1: desvío de prueba", desc: "Desvío sintético de la línea 1 por obras de prueba." };
const SOON: Al = { id: "s2", route: "001", start: NOW_S + 1800, end: NOW_S + 86400, header: "Línea 1: corte próximo de prueba" };
const LATER: Al = { id: "s5", route: "001", start: NOW_S + 2 * 86400, end: NOW_S + 3 * 86400, header: "Línea 1: cambio futuro de prueba" };
const LINE_001: Al = { id: "s3", route: "361", header: "Línea 001: parada provisional de prueba" };
const UNKNOWN: Al = { id: "s4", route: "999", header: "Línea inexistente de prueba" };

function fetchWith(bytes: Uint8Array): typeof fetch {
  const base = fakeFetch().fetch;
  if (EMT_URL.kind !== "gtfs-rt-url") throw new Error("EMT alerts transport changed");
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === EMT_URL.url) return new Response(bytes, { status: 200, headers: { "content-type": "application/octet-stream" } });
    return base(input, init);
  }) as typeof fetch;
}

let fx: MadridFixture;
beforeAll(async () => {
  fx = await buildMadridFixtureStore();
});
const service = (bytes: Uint8Array, nowS = NOW_S) => new RealtimeService(madrid, fx.store, { fetch: fetchWith(bytes), env: {}, now: () => nowS * 1000 });

async function tools(bytes: Uint8Array) {
  const ctx = new AppContext({ region: madrid, dataDir: fx.dir, now: () => NOW_S * 1000, realtime: { env: {}, fetch: fetchWith(bytes) } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const client = new Client({ name: "emt-alerts-test", version: "0" });
  await client.connect(b);
  return async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as Array<{ type: string; text?: string }>).map((c) => c.text ?? "").join("\n");
    return { isError: !!r.isError, s: r.structuredContent as Record<string, unknown>, text };
  };
}

describe("EMT alerts (synthetic, EMT's observed format)", () => {
  it("join by line: EMT route_id (zero-padded) → EMT_ route; the empty stop id is ignored, not a failed selector", async () => {
    const snap = await service(feed([ACTIVE, SOON, LINE_001])).alerts(OP);
    expect(snap.coverage).toBe("live");
    expect(snap.resolution).toMatchObject({ informedEntitiesTotal: 3, informedEntitiesResolved: 3 });
    const routes = snap.items.flatMap((a) => a.informedEntities.map((e) => e.routeId)).sort();
    expect(routes).toEqual(["EMT_001", "EMT_001", "EMT_361"]);
    expect(snap.items.flatMap((a) => a.informedEntities.map((e) => e.stopId))).toEqual([null, null, null]);
    expect(snap.items.find((a) => a.entityId === "s1")!.header).toEqual({ es: "Línea 1: desvío de prueba" });
  });

  it("an alert for a line the timetable does not know counts against the resolution gate", async () => {
    const snap = await service(feed([ACTIVE, SOON, LINE_001, UNKNOWN])).alerts(OP);
    expect(snap.resolution).toMatchObject({ informedEntitiesTotal: 4, informedEntitiesResolved: 3 });
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note.reason).toBe("low-resolution-rate");
  });

  it("a feed older than 10 minutes is stale", async () => {
    const snap = await service(feed([ACTIVE], NOW_S - 601)).alerts(OP);
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note.reason).toBe("stale-feed");
  });

  it("service_alerts at an EMT stop: the line's alerts, one starting within the hour as upcoming, later ones left out; EMT credited", async () => {
    const call = await tools(feed([ACTIVE, SOON, LATER, LINE_001]));
    const { s, text } = await call("service_alerts", { stop_id: "EMT_72" });
    const ops = s.operators as Array<{ operatorId: string; coverage: string; alerts: Array<{ alertId: string; activeNow: boolean; matchedBy: string[] }> }>;
    const emt = ops.find((o) => o.operatorId === OP)!;
    expect(emt.coverage).toBe("live");
    expect(emt.alerts.map((a) => [a.alertId, a.activeNow])).toEqual([
      ["s1", true],
      ["s2", false],
      ["s3", true],
    ]);
    expect(emt.alerts.find((a) => a.alertId === "s3")!.matchedBy).toEqual(["route:EMT_361"]);
    expect(text).toContain("Línea 1: desvío de prueba");
    expect((s.attribution as Array<{ id: string }>).map((a) => a.id)).toContain("emt");
  });

  it("stop_board at an EMT stop: nominal times, the alerts with exact line names, and the EMT credit line", async () => {
    const call = await tools(feed([ACTIVE, LINE_001]));
    const { text } = await call("stop_board", { stop_id: "EMT_72", language: "es", limit: 5 });
    expect(text).toContain("Horario aproximado (servicio por frecuencia)");
    expect(text).toContain('"Línea 1: desvío de prueba" (líneas 1)');
    expect(text).toContain('"Línea 001: parada provisional de prueba" (líneas 001)');
    expect(text).toMatch(/Fuentes: Powered by EMT de Madrid \(www\.emtmadrid\.es\)\./);
    expect(text).not.toContain("EN TIEMPO REAL");
  });

  it("without a reachable feed, EMT alerts are no-data and the board says nothing is known (no silent 'no alerts')", async () => {
    const snap = await new RealtimeService(madrid, fx.store, { fetch: fakeFetch().fetch, env: {}, now: () => NOW_S * 1000 }).alerts(OP);
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).not.toBeNull();
  });
});
