/**
 * EMT Madrid arrivals adapter (UNVERIFIED): SYNTHETIC login and arrivals payloads written from EMT's published OpenAPI
 * document; no EMT response exists in this repository. Credentials here are invented placeholders. What is pinned:
 * no credentials → no request; any one complete credential set works; one login serves many stops; the daily quota
 * margin; 401 drops the session; unknown shapes are rejected; answers are never presented as live; and no credential
 * or token ever appears in what the server returns.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { EMT_NO_ESTIMATE, parseArrivals, resetEmtSessions } from "../../src/realtime/adapters/emt-arrivals.js";
import { resolveAuth } from "../../src/realtime/http.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { madrid } from "../../src/regions/madrid.js";
import { buildMadridFixtureStore, type MadridFixture } from "../helpers/madrid-fixture.js";
import { fakeFetch, RENFE_TU_TS } from "./helpers.js";

const NOW_MS = (RENFE_TU_TS + 10) * 1000;
const FEED = madrid.realtimeFeeds.find((f) => f.id === "emt-arrivals")!;
const BASE = "https://openapi.emtmadrid.es";
const ENV = { EMT_EMAIL: "rider@example.invalid", EMT_PASSWORD: "synthetic-password-1" };
const TOKEN = "synthetic-token-0000-1111";

type Call = { url: string; method: string; headers: Record<string, string>; body: string | null };
function emtFetch(opts: { login?: unknown; arrivals?: (stop: string) => unknown; arrivalsStatus?: number } = {}) {
  const calls: Call[] = [];
  const base = fakeFetch().fetch;
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
  const impl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (!url.startsWith(BASE)) return base(input, init);
    calls.push({ url, method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string>) }, body: (init?.body as string) ?? null });
    if (url === `${BASE}/v3/mobilitylabs/user/login/`) {
      return json(opts.login ?? { code: "00", description: "synthetic", data: [{ accessToken: TOKEN, tokenSecExpiration: 86400, apiCounter: { current: 10, dailyUse: 20000 } }] });
    }
    const m = /\/v2\/transport\/busemtmad\/stops\/(\d+)\/arrives\/$/.exec(url);
    if (m) return opts.arrivalsStatus ? new Response("", { status: opts.arrivalsStatus }) : json(opts.arrivals ? opts.arrivals(m[1]!) : arrives(m[1]!));
    return new Response("not found", { status: 404 });
  };
  return { fetch: impl as typeof fetch, calls };
}
/** Arrivals in the spec's field names; values invented. */
const arrives = (stop: string) => ({
  code: "00",
  description: "synthetic",
  datetime: "2026-12-11T21:45:13",
  data: [
    {
      Arrive: [
        { line: "1", stop, destination: "Prueba Final", bus: 9001, estimateArrive: 95, DistanceBus: 400 },
        { line: "001", stop, destination: "Prueba Final", bus: 9002, estimateArrive: 610, DistanceBus: 2600 },
        { line: "1", stop, destination: "Prueba Final", bus: 9003, estimateArrive: EMT_NO_ESTIMATE, DistanceBus: 0 },
      ],
    },
  ],
});

let fx: MadridFixture;
beforeAll(async () => {
  fx = await buildMadridFixtureStore();
});
beforeEach(() => resetEmtSessions());
const service = (f: typeof fetch, env: Record<string, string> = ENV) => new RealtimeService(madrid, fx.store, { fetch: f, env, now: () => NOW_MS });
const leaks = (x: unknown) => [ENV.EMT_EMAIL, ENV.EMT_PASSWORD, TOKEN].filter((v) => JSON.stringify(x).includes(v));

describe("EMT credentials (auth kind 'login')", () => {
  it("any one complete set is enough; optional values are added; otherwise the first set's variables are missing", () => {
    expect(resolveAuth(FEED.auth, {})).toMatchObject({ login: null, missing: ["EMT_EMAIL", "EMT_PASSWORD"] });
    expect(resolveAuth(FEED.auth, {}).envVars).toEqual(["EMT_EMAIL", "EMT_PASSWORD", "EMT_CLIENT_ID", "EMT_PASS_KEY", "EMT_API_KEY"]);
    expect(resolveAuth(FEED.auth, { EMT_CLIENT_ID: "c", EMT_PASS_KEY: "k", EMT_API_KEY: "a" })).toMatchObject({ login: { XClientId: "c", passKey: "k", XApiKey: "a" }, missing: [] });
    expect(resolveAuth(FEED.auth, { EMT_EMAIL: "e", EMT_PASSWORD: " " }).login).toBeNull();
  });

  it("without credentials: no request at all, scheduled times, and the reason says live data is not enabled", async () => {
    const f = emtFetch();
    const snap = await service(f.fetch, {}).stopArrivals("emt-madrid", "72", "EMT_72");
    expect(f.calls).toEqual([]);
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).toBe("missing-credentials");
  });
});

describe("EMT arrivals (synthetic, unverified)", () => {
  it("parsed but never live: 'unverified-source-shape'; 999999 left out and said so; nothing secret returned", async () => {
    const f = emtFetch();
    const snap = await service(f.fetch).stopArrivals("emt-madrid", "72", "EMT_72");
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note.reason).toBe("unverified-source-shape");
    expect(snap.items.map((a) => [a.routeShortName, a.secondsToArrival])).toEqual([
      ["1", 95],
      ["001", 610],
    ]);
    expect(snap.items.every((a) => a.stopId === "EMT_72")).toBe(true);
    expect(snap.note.detail).toContain("1 bus(es) without an estimate (999999) left out");
    expect(leaks(snap)).toEqual([]);
    // The documented request: login with the credential headers, then a POST with the token and the required body.
    expect(f.calls.map((c) => [c.method, c.url.replace(BASE, "")])).toEqual([
      ["GET", "/v3/mobilitylabs/user/login/"],
      ["POST", "/v2/transport/busemtmad/stops/72/arrives/"],
    ]);
    expect(f.calls[0]!.headers).toMatchObject({ email: ENV.EMT_EMAIL, password: ENV.EMT_PASSWORD });
    expect(f.calls[1]!.headers).toMatchObject({ accessToken: TOKEN });
    expect(f.calls[1]!.headers).not.toHaveProperty("password");
    expect(JSON.parse(f.calls[1]!.body!)).toEqual({
      cultureInfo: "ES",
      Text_StopRequired_YN: "N",
      Text_EstimationsRequired_YN: "Y",
      Text_IncidencesRequired_YN: "N",
      DateTime_Referenced_Incidencies_YYYYMMDD: "20261211",
    });
  });

  it("one login serves several stops", async () => {
    const f = emtFetch();
    const svc = service(f.fetch);
    await svc.stopArrivals("emt-madrid", "72", "EMT_72");
    await svc.stopArrivals("emt-madrid", "73", "EMT_73");
    expect(f.calls.filter((c) => c.url.endsWith("/login/")).length).toBe(1);
    expect(f.calls.filter((c) => c.method === "POST").length).toBe(2);
  });

  it("stops calling near the daily quota (5% margin): 'daily-quota', no arrivals request", async () => {
    const f = emtFetch({ login: { code: "00", data: [{ accessToken: TOKEN, tokenSecExpiration: 3600, apiCounter: { current: 19000, dailyUse: 20000 } }] } });
    const snap = await service(f.fetch).stopArrivals("emt-madrid", "72", "EMT_72");
    expect(snap.note.reason).toBe("daily-quota");
    expect(f.calls.filter((c) => c.method === "POST")).toEqual([]);
  });

  it("a rejected login or session: 'invalid-credentials'; a 401 drops the session so the next call logs in again", async () => {
    const bad = emtFetch({ login: { code: "80", description: "synthetic error", data: [] } });
    expect((await service(bad.fetch).stopArrivals("emt-madrid", "72", "EMT_72")).note.reason).toBe("invalid-credentials");

    const f = emtFetch({ arrivalsStatus: 401 });
    const svc = service(f.fetch);
    expect((await svc.stopArrivals("emt-madrid", "72", "EMT_72")).note.reason).toBe("invalid-credentials");
    await service(f.fetch).stopArrivals("emt-madrid", "73", "EMT_73");
    expect(f.calls.filter((c) => c.url.endsWith("/login/")).length).toBe(2);
  });

  it("an unrecognized answer is rejected, never guessed", async () => {
    const f = emtFetch({ arrivals: () => ({ code: "00", data: [{ Arrive: [{ line: "1", estimateArrive: "soon" }] }] }) });
    const snap = await service(f.fetch).stopArrivals("emt-madrid", "72", "EMT_72");
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).toBe("unrecognized-response");
    expect(parseArrivals({ code: "99", data: [] }, "72")).toBeNull();
    expect(parseArrivals({ code: "03", data: [{ Arrive: [{ line: "1", stop: "73", estimateArrive: 60 }] }] }, "72")).toEqual({ arrivals: [], noEstimate: 0, otherStop: 1 });
  });

  it("stop_board with credentials: EMT rows are SIN DATOS EN TIEMPO REAL (never live) and the text leaks nothing", async () => {
    const f = emtFetch();
    const ctx = new AppContext({ region: madrid, dataDir: fx.dir, now: () => NOW_MS, realtime: { env: ENV, fetch: f.fetch } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    const client = new Client({ name: "emt-arrivals-test", version: "0" });
    await client.connect(b);
    const r = await client.callTool({ name: "stop_board", arguments: { stop_id: "EMT_72", language: "es", detail: "full" } });
    const text = (r.content as Array<{ text?: string }>).map((c) => c.text ?? "").join("\n");
    expect(f.calls.some((c) => c.method === "POST")).toBe(true);
    // Asked, answered, and still not live: rows keep their timetable time with "no reliable live data".
    expect(text).toContain("· SIN DATOS EN TIEMPO REAL");
    expect(text).toContain("unverified-source-shape");
    expect(text).not.toMatch(/· (EN TIEMPO REAL|ESTIMACIÓN EN VIVO)/);
    expect(leaks(r)).toEqual([]);
  });
});
