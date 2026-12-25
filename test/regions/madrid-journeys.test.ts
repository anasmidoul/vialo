/**
 * Madrid journeys, disruptions and coverage on the fixture (real Renfe Madrid slice + recorded Renfe snapshot,
 * SYNTHETIC CRTM/EMT feeds and a SYNTHETIC EMT alert): CRTM bus → Cercanías → EMT across networks, no Metro legs ever,
 * legs without live data never presented as on time, the "could not be checked" wording for operators without an alert
 * source, and the coverage report in plain words.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { madrid } from "../../src/regions/madrid.js";
import { buildMadridFixtureStore, type MadridFixture } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "../realtime/helpers.js";

const NOW_S = RENFE_TU_TS + 10;
const T = GtfsRealtimeBindings.transit_realtime;
const EMT_ALERTS = (() => {
  const t = madrid.realtimeFeeds.find((f) => f.id === "emt-alerts")!.transport;
  if (t.kind !== "gtfs-rt-url") throw new Error("EMT alerts transport changed");
  return t.url;
})();
/** One invented EMT alert on line 1 (route_id 001), in EMT's observed format (empty stop id, Spanish only). */
const emtAlert = T.FeedMessage.encode(
  T.FeedMessage.fromObject({
    header: { gtfsRealtimeVersion: "2.0", timestamp: NOW_S - 3 },
    entity: [
      {
        id: "syn-1",
        alert: {
          activePeriod: [{ start: NOW_S - 600, end: NOW_S + 7200 }],
          informedEntity: [{ routeId: "001", stopId: "" }],
          headerText: { translation: [{ text: "Línea 1: desvío de prueba", language: "es" }] },
          descriptionText: { translation: [{ text: "Desvío sintético por obras de prueba.", language: "es" }] },
        },
      },
    ],
  }),
).finish();

function fetchWithEmt(emtDown = false): typeof fetch {
  const base = fakeFetch().fetch;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === EMT_ALERTS) return emtDown ? new Response("", { status: 503 }) : new Response(emtAlert, { status: 200 });
    return base(input, init);
  }) as typeof fetch;
}

type Leg = { mode: string; operatorId?: string; routeId?: string; routeShortName?: string; nominalTime?: true; realtime?: { status: string } };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test reads untyped structured tool output
type Structured = Record<string, any>;
type Alt = { itinerary: { legs: Leg[] } };
let fx: MadridFixture;
async function client(env: Record<string, string> = {}, emtDown = false) {
  const ctx = new AppContext({ region: madrid, dataDir: fx.dir, now: () => NOW_S * 1000, realtime: { env, fetch: fetchWithEmt(emtDown) } });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer(ctx).connect(a);
  const c = new Client({ name: "madrid-journeys", version: "0" });
  await c.connect(b);
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await c.callTool({ name, arguments: args });
    return { isError: !!r.isError, s: r.structuredContent as Structured, text: (r.content as Array<{ text?: string }>).map((x) => x.text ?? "").join("\n") };
  };
}
beforeAll(async () => {
  fx = await buildMadridFixtureStore();
});

const TRIP = { from_stop_id: "par_8_99102", to_stop_id: "EMT_73", date: "2026-12-11", time: "21:50" };

describe("Madrid journey planning", () => {
  it("interurban bus → Cercanías (live) → EMT (nominal), via walking links between the networks", async () => {
    const call = await client();
    const r = await call("plan_journey", TRIP);
    expect(r.isError).toBe(false);
    const legs = (r.s.plan.alternatives[0] as Alt).itinerary.legs.filter((l) => l.mode === "transit");
    expect(legs.map((l) => [l.operatorId, l.routeShortName])).toEqual([
      ["crtm-interurbanos", "991"],
      ["renfe-cercanias-madrid", "C5"],
      ["emt-madrid", "1"],
    ]);
    expect(legs[2]!.nominalTime).toBe(true);
    expect(legs[0]!.realtime!.status).toBe("scheduled-only");
    expect(legs[2]!.realtime!.status).toBe("scheduled-only");
    expect(legs[1]!.realtime!.status).not.toBe("scheduled-only");
    expect(r.text).toContain("1 leg with approximate times (service runs by frequency)");
    expect(r.text).toContain("those times are scheduled, not confirmed");
  });

  it("never a Metro leg; a Metro station (no platforms) is reached or left on foot through its footpaths", async () => {
    const call = await client();
    const routable = [TRIP, { ...TRIP, to_stop_id: "est_90_9958" }, { ...TRIP, from_stop_id: "est_90_9958", to_stop_id: "EMT_73" }];
    // The synthetic Plaza de Castilla has no fixture stop within walking distance: no journey, and never a Metro leg.
    for (const args of [...routable, { ...TRIP, from_stop_id: "est_4_9904", to_stop_id: "EMT_73" }]) {
      const r = await call("plan_journey", args);
      const alts = (r.s?.plan?.alternatives ?? []) as Alt[];
      if (routable.includes(args)) expect(alts.length, JSON.stringify(args)).toBeGreaterThan(0);
      for (const alt of alts) {
        for (const l of alt.itinerary.legs) {
          expect(l.operatorId, JSON.stringify(args)).not.toBe("metro-madrid");
          expect(l.routeId ?? "").not.toMatch(/^4__/);
        }
      }
    }
  });
});

describe("Madrid: Metro de Madrid has no timetable (audit F5)", () => {
  const NOTE = "Metro de Madrid is not included: there is no valid timetable for it, so these journeys never use it; a journey by Metro de Madrid may be faster or more direct.";

  it("plan_journey says Metro is not included, in the text and the notes, and reports it no-data (not scheduled-only)", async () => {
    const r = await (await client())("plan_journey", TRIP);
    expect(r.text).toContain(NOTE);
    expect(r.s.plan.notes).toContainEqual({ code: "operator-excluded", message: NOTE });
    const ops = r.s.realtimeOperators as Array<{ operatorId: string; coverage: string; reason: string }>;
    expect(ops.find((o) => o.operatorId === "metro-madrid")).toMatchObject({ coverage: "no-data", reason: "no-valid-timetable" });
    // Metro Ligero has a timetable: still scheduled-only.
    expect(ops.find((o) => o.operatorId === "metro-ligero")).toMatchObject({ coverage: "scheduled-only", reason: "operator-has-no-trip-feed" });
    // Once in the summary (the JSON after it repeats the explanation and notes).
    expect(r.text.split("\n\n{")[0]!.match(/Metro de Madrid is not included/g)).toHaveLength(1);
  });

  it("check_journey_disruptions says so, for a planned journey and for an itinerary passed back", async () => {
    const call = await client();
    expect((await call("check_journey_disruptions", TRIP)).text).toContain(NOTE);
    const plan = await call("plan_journey", TRIP);
    const itinerary = (plan.s.plan.alternatives as Alt[])[0]!.itinerary;
    expect((await call("check_journey_disruptions", { itinerary })).text).toContain(NOTE);
  });

  it("no answer says so when nothing is missing: a region without a stations-only feed makes no store call", async () => {
    const { operatorsWithoutTimetable } = await import("../../src/store/horizon.js");
    const throwing = { hasTripsForRouteIdPrefix: () => { throw new Error("store called"); } };
    expect(operatorsWithoutTimetable(throwing, { staticFeeds: [{}], operators: [{ staticIdPrefixes: ["X_"] }] })).toEqual([]);
    expect(operatorsWithoutTimetable(fx.store, madrid).map((o) => o.id)).toEqual(["metro-madrid"]);
  });
});

describe("Madrid journey alerts (T9)", () => {
  it("plan_journey lists the EMT alert on its line 1 leg as a warning, and says CRTM alerts could not be checked", async () => {
    const r = await (await client())("plan_journey", TRIP);
    expect(r.isError).toBe(false);
    expect(r.text).toContain("Alerts published for these journeys (warnings: the plan is not changed by them");
    expect(r.text).toContain('"Línea 1: desvío de prueba');
    expect(r.text).toMatch(/Alerts could not be checked for [^\n]*crtm-interurbanos/);
    const emt = (r.s.alerts as Array<{ operatorId: string; alternatives: number[]; matches: string[] }>).find((a) => a.operatorId === "emt-madrid")!;
    expect(emt.alternatives).toContain(1);
    expect(emt.matches).toEqual(["line 1"]);
    // The recorded Renfe snapshot's works notice on C5, active during the C5 leg, is listed too.
    expect((r.s.alerts as Array<{ operatorId: string; matches: string[] }>).find((a) => a.operatorId === "renfe-cercanias-madrid")!.matches).toEqual(["line C5"]);
    expect(r.s.plan.alternatives[0].itinerary.legs.length).toBeGreaterThan(0); // nothing removed
  });

  it("an alert feed that is down is not called a missing source", async () => {
    const { text } = await (await client({}, true))("plan_journey", TRIP);
    expect(text).toMatch(/Alerts could not be checked for [^\n]*crtm-interurbanos[^\n]* \(no live alert source here\)/);
    expect(text).toContain("Alerts could not be checked for emt-madrid (the alert feed gave no current data).");
  });
});

describe("Madrid disruptions", () => {
  it("Renfe live data and EMT line alerts are used; CRTM alerts 'could not be checked' — never 'no disruptions'", async () => {
    const call = await client();
    const r = await call("check_journey_disruptions", TRIP);
    expect(r.s.report.status).not.toBe("ok");
    expect(r.text).toContain("Línea 1: desvío de prueba");
    expect(r.text).toContain("alerts could not be checked for crtm-interurbanos");
    expect(r.text).toContain("so the journey as a whole is NOT verified");
    expect(r.text).not.toMatch(/no disruptions?\b/i);
  });
});

describe("Madrid coverage report", () => {
  it("says in plain words what is live, what needs credentials, what has no timetable and what is not covered", async () => {
    const { text } = await (await client())("coverage_report");
    expect(text).toContain("- Cercanías Madrid (Renfe): live data available.");
    expect(text).toContain(
      "- EMT Madrid buses (EMT): live service alerts; stop arrival predictions need credentials this server does not have (scheduled-only). Server setup: set EMT_EMAIL and EMT_PASSWORD (or EMT_CLIENT_ID and EMT_PASS_KEY) in the server environment.",
    );
    expect(text).toContain("- Autobuses interurbanos (CRTM): no verified live data source.");
    expect(text).toContain("- Metro de Madrid: no valid timetable (CRTM's Metro GTFS expired on 2026-05-27)");
    expect(text).toContain("EMT Madrid timetable times are nominal");
    expect(text).toContain("Not in this region's data: fares (CRTM publishes none), BiciMAD, EMT Fuenlabrada (licence unresolved).");
  });

  it("with EMT credentials, the arrivals still read as unverified, never live", async () => {
    const { text } = await (await client({ EMT_EMAIL: "rider@example.invalid", EMT_PASSWORD: "synthetic-password-1" }))("coverage_report");
    expect(text).toContain("- EMT Madrid buses (EMT): live service alerts; stop arrival predictions: source format not verified, never shown as live.");
    expect(text).not.toContain("rider@example.invalid");
  });
});
