import { describe, expect, it } from "vitest";
import { parseIbusShape, parseItransitShape } from "../../src/realtime/adapters/tmb-ibus.js";
import { fetchBytes, redactUrl, RtFetchError } from "../../src/realtime/http.js";
import { FAILURE_TTL_SECONDS, RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { buildFakeStore } from "./fake-store.js";
import { fakeFetch, RENFE_TU_TS } from "./helpers.js";

const NOW = (RENFE_TU_TS + 30) * 1000;
const store = buildFakeStore();
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("staleness and failures", () => {
  it("a feed older than staleAfterSeconds is scheduled-only (stale-feed); items still returned", async () => {
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: {}, now: () => (RENFE_TU_TS + 181) * 1000 });
    const snap = await s.tripUpdates("renfe-rodalies");
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note).toMatchObject({ coverage: "scheduled-only", reason: "stale-feed" });
    expect(snap.provenance?.ageSeconds).toBe(181);
    expect(snap.items).toHaveLength(84);
  });

  it("network failure → no-data fetch-failed", async () => {
    const s = new RealtimeService(catalonia, store, {
      fetch: (() => Promise.reject(new TypeError("getaddrinfo ENOTFOUND"))) as typeof fetch,
      env: {},
      now: () => NOW,
    });
    const snap = await s.tripUpdates("renfe-rodalies");
    expect(snap).toMatchObject({ coverage: "no-data", note: { reason: "fetch-failed" }, provenance: null, items: [] });
  });

  it("HTTP 500 → no-data fetch-failed, cached briefly (no timeout storm), then recovers after the failure TTL", async () => {
    let fail = true;
    let t = NOW;
    let calls = 0;
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, {
      fetch: ((u: string) => {
        calls++;
        return fail ? Promise.resolve(new Response("x", { status: 500 })) : ff.fetch(u);
      }) as typeof fetch,
      env: {},
      now: () => t,
    });
    expect((await s.tripUpdates("renfe-rodalies")).note.reason).toBe("fetch-failed");
    fail = false;
    const again = await s.tripUpdates("renfe-rodalies");
    expect(again.coverage).toBe("no-data"); // honest reason kept, from the failure cache
    expect(again.note.reason).toBe("fetch-failed");
    expect(again.note.detail).toContain("cached failure");
    expect(calls).toBe(1);
    t += (FAILURE_TTL_SECONDS + 1) * 1000;
    const tu = await s.tripUpdates("renfe-rodalies");
    expect(tu.coverage).toBe("live"); // feed 46 s old: fresh
    expect(calls).toBe(2);
  });

  it("garbage payload → no-data decode-failed", async () => {
    const s = new RealtimeService(catalonia, store, {
      fetch: (() => Promise.resolve(new Response(new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x0f])))) as typeof fetch,
      env: {},
      now: () => NOW,
    });
    expect((await s.tripUpdates("renfe-rodalies")).note.reason).toBe("decode-failed");
  });

  it("max-bytes guard aborts oversized payloads", async () => {
    const big = (() => Promise.resolve(new Response(new Uint8Array(2048)))) as typeof fetch;
    await expect(fetchBytes(big, "https://x.test/a", { maxBytes: 1024 })).rejects.toMatchObject({ kind: "too-large" });
    const s = new RealtimeService(catalonia, store, { fetch: big, env: {}, now: () => NOW, maxBytes: 1024 });
    expect((await s.tripUpdates("renfe-rodalies")).note.reason).toBe("fetch-failed");
  });

  it("timeout aborts a hanging request", async () => {
    const hang = ((_: string, init?: RequestInit) =>
      new Promise((_r, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
    await expect(fetchBytes(hang, "https://x.test/a", { timeoutMs: 20 })).rejects.toBeInstanceOf(RtFetchError);
  });
});

describe("cache", () => {
  it("a cache hit sets fromCache and keeps the ORIGINAL fetchedAt and feed timestamp", async () => {
    let t = NOW;
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: {}, now: () => t });
    const a = await s.tripUpdates("renfe-rodalies");
    t += 10_000; // within ttl (15 s)
    const b = await s.tripUpdates("renfe-rodalies");
    expect(ff.calls).toHaveLength(1);
    expect(a.provenance?.fromCache).toBe(false);
    expect(b.provenance).toMatchObject({
      fromCache: true,
      fetchedAt: a.provenance!.fetchedAt,
      feedTimestamp: a.provenance!.feedTimestamp,
      ageSeconds: a.provenance!.ageSeconds! + 10,
    });
    t += 6_000; // past ttl
    const c = await s.tripUpdates("renfe-rodalies");
    expect(ff.calls).toHaveLength(2);
    expect(c.provenance?.fromCache).toBe(false);
  });

  it("concurrent callers share one fetch", async () => {
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: {}, now: () => NOW });
    const [a, b] = await Promise.all([s.tripUpdates("renfe-rodalies"), s.tripUpdates("renfe-rodalies")]);
    expect(ff.calls).toHaveLength(1);
    expect(a.items).toHaveLength(84);
    expect(b.items).toHaveLength(84);
  });
});

describe("offline, credentials, unverified sources", () => {
  it("offline (env TRANSIT_MCP_OFFLINE=1) never fetches and returns no-data offline", async () => {
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: { TRANSIT_MCP_OFFLINE: "1" }, now: () => NOW });
    for (const snap of [await s.tripUpdates("renfe-rodalies"), await s.alerts("fgc"), await s.stopArrivals("tmb", "108")]) {
      expect(snap.coverage).toBe("no-data");
      expect(snap.note.reason).toBe("offline");
    }
    const o = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: {}, offline: true, now: () => NOW });
    expect((await o.vehiclePositions("fgc")).note.reason).toBe("offline");
    expect(ff.calls).toHaveLength(0);
  });

  it("operators listed in TRANSIT_MCP_REALTIME_DISABLED_OPERATORS are never fetched; the others stay live", async () => {
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: " fgc , amb " }, now: () => NOW });
    for (const snap of [await s.alerts("fgc"), await s.tripUpdates("fgc"), await s.vehiclePositions("fgc"), await s.tripUpdates("amb"), await s.alerts("amb")]) {
      expect(snap).toMatchObject({ coverage: "no-data", note: { reason: "disabled-on-server" }, provenance: null, items: [] });
      expect(snap.note.detail).toMatch(/disabled on this server.*scheduled-only/);
    }
    expect(ff.calls).toHaveLength(0);
    for (const id of ["fgc", "amb"]) {
      const st = s.operatorStatus(id);
      expect(st.mode).toBe("offline");
      expect(Object.values(st.capabilities)).not.toContain("available");
      expect(st.summary).toMatch(/live data is DISABLED on this server/);
    }
    // Renfe is not listed: it is fetched and live as before.
    expect((await s.tripUpdates("renfe-rodalies")).coverage).toBe("live");
    expect(ff.calls).toHaveLength(1);
    expect(s.operatorStatus("renfe-rodalies").mode).toBe("online");
    // The journey overlay leaves out disabled operators' trip updates.
    const overlay = await s.buildOverlay(["fgc", "renfe-rodalies"]);
    expect(ff.calls).toHaveLength(1);
    expect(overlay).toBeDefined();
  });

  it("the disabled-operator option fails closed: an unknown operator id is a startup error, not a silent no-op", () => {
    expect(() => new RealtimeService(catalonia, store, { env: { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fcg" } })).toThrow(/unknown operator 'fcg'/);
    expect(() => new RealtimeService(catalonia, store, { env: {}, disabledOperators: ["fgc"] })).not.toThrow();
    expect(() => new RealtimeService(catalonia, store, { env: { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "" } })).not.toThrow();
  });

  it("TMB without keys → no-data missing-credentials in rider terms (no setup instructions); env vars in the operator status; no request made", async () => {
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: {}, now: () => NOW });
    const snap = await s.stopArrivals("tmb", "108");
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).toBe("missing-credentials");
    // The note reaches rider-facing answers: it says what it means, not how to configure the server.
    expect(snap.note.detail).toMatch(/not enabled on this server.*scheduled/);
    expect(snap.note.detail).not.toMatch(/TMB_APP_ID|TMB_APP_KEY|developer\.tmb\.cat|environment/);
    expect(ff.calls).toHaveLength(0);
    const status = s.operatorStatus("tmb");
    expect(status.capabilities["stop-arrivals"]).toBe("requires-credentials");
    // Setup guidance stays available to server operators (coverage_report shows it).
    expect(status.feeds.find((f) => f.feedId === "tmb-bus-arrivals")).toMatchObject({ credentials: "missing", credentialEnvVars: ["TMB_APP_ID", "TMB_APP_KEY"] });
    expect(status.headline).toMatch(/need credentials this server does not have; answers are scheduled-only/);
    expect(catalonia.operators.find((o) => o.id === "tmb")!.noRealtimeReason).not.toMatch(/TMB_APP_ID|TMB_APP_KEY/);
  });

  it("TMB with an unrecognized payload → no-data unrecognized-response (nothing guessed)", async () => {
    const calls: string[] = [];
    const s = new RealtimeService(catalonia, store, {
      fetch: ((u: string) => {
        calls.push(u);
        return Promise.resolve(json({ status: "success", data: { something: [{ eta: "soon" }] } }));
      }) as typeof fetch,
      env: { TMB_APP_ID: "id123", TMB_APP_KEY: "secretkey" },
      now: () => NOW,
    });
    const snap = await s.stopArrivals("tmb", "108");
    expect(snap).toMatchObject({ coverage: "no-data", note: { reason: "unrecognized-response" }, items: [] });
    expect(calls).toHaveLength(2); // tried both documented shapes
    expect(snap.sourceUrl).not.toContain("secretkey");
  });

  it("TMB SYNTHETIC payload in the legacy iBus shape (fallback) → NOT live (M3), arrivals kept relative to fetch for reference, labelled, secrets redacted", async () => {
    // SYNTHETIC: legacy iBus shape; not a recorded TMB response. Served for both URLs: the primary
    // iTransit endpoint does not recognize it, so the deprecated legacy endpoint is used.
    const s = new RealtimeService(catalonia, store, {
      fetch: (() =>
        Promise.resolve(json({ data: { ibus: [{ line: "V15", destination: "Barceloneta", "t-in-s": 420, "t-in-min": 7, "text-ca": "7 min" }] } }))) as typeof fetch,
      env: { TMB_APP_ID: "id123", TMB_APP_KEY: "secretkey" },
      now: () => NOW,
    });
    const snap = await s.stopArrivals("tmb", "108");
    expect(snap.coverage).toBe("scheduled-only");
    expect(snap.note.reason).toBe("unverified-source-shape");
    expect(snap.note.detail).toContain("must not be presented as live");
    expect(snap.items[0]).toMatchObject({
      sourceStopKey: "108",
      routeShortName: "V15",
      secondsToArrival: 420,
      predictedArrival: NOW / 1000 + 420,
      predictedArrivalSource: "relative-to-fetch",
    });
    // The deprecated legacy endpoint was never observed live: it stays labelled unverified.
    expect(snap.provenance?.source).toContain("legacy iBus endpoint (deprecated); format not verified against live data");
    expect(snap.provenance?.feedTimestamp).toBeNull();
    expect(JSON.stringify(snap)).not.toContain("secretkey");
    expect(JSON.stringify(snap)).not.toContain("id123");
  });

  it("TMB SYNTHETIC iTransit payloads: epoch-ms absolute times; malformed items reject the whole payload", () => {
    // SYNTHETIC payloads in the official iTransit shape.
    expect(
      parseItransitShape({
        parades: [{ linies_trajectes: [{ transit_namespace: "bus", codi_linia: "159", nom_linia: "V15", desti_trajecte: "X", id_sentit: 1, propers_busos: [{ temps_arribada: 1797022000000 }] }] }],
      }),
    ).toEqual({ arrivals: [{ routeShortName: "V15", destination: "X", secondsToArrival: null, absoluteArrival: 1797022000, foreignNamespace: null }], timestamp: null });
    expect(parseItransitShape({ parades: [{ linies_trajectes: [{ nom_linia: "V15", propers_busos: [{ temps_arribada: "7 min" }] }] }] })).toBeNull();
    expect(parseIbusShape({ data: { ibus: [{ line: "V15", "t-in-min": 7 }] } })).toBeNull();
  });

  it("TMB rejects non-numeric stop codes before any request", async () => {
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: { TMB_APP_ID: "a", TMB_APP_KEY: "b" }, now: () => NOW });
    expect((await s.stopArrivals("tmb", "../../x")).note.reason).toBe("invalid-stop-code");
    expect(ff.calls).toHaveLength(0);
  });

  it("ATM token feed (TRAM) is always no-data endpoint-unverified, and says when the token is missing", async () => {
    const ff = fakeFetch();
    const s = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: {}, now: () => NOW });
    const snap = await s.tripUpdates("tram");
    expect(snap).toMatchObject({ coverage: "no-data", note: { reason: "endpoint-unverified" } });
    expect(snap.note.detail).toContain("ATM_OPEN_DATA_TOKEN");
    const withToken = new RealtimeService(catalonia, store, { fetch: ff.fetch, env: { ATM_OPEN_DATA_TOKEN: "t" }, now: () => NOW });
    const s2 = await withToken.tripUpdates("tram");
    expect(s2.note.reason).toBe("endpoint-unverified");
    expect(s2.note.detail).not.toContain("ATM_OPEN_DATA_TOKEN");
    expect(ff.calls).toHaveLength(0);
  });

  it("an operator without a feed of that kind → no-data with the operator's reason", async () => {
    const s = new RealtimeService(catalonia, store, { fetch: fakeFetch().fetch, env: {}, now: () => NOW });
    const snap = await s.tripUpdates("tmb");
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).toBe("feed-kind-not-available");
    expect(snap.note.detail).toContain("TMB");
  });

  it("redactUrl strips every query value and userinfo", () => {
    expect(redactUrl("https://u:p@api.tmb.cat/v1/ibus/stops/108?app_id=abc&app_key=xyz")).toBe(
      "https://api.tmb.cat/v1/ibus/stops/108?app_id=REDACTED&app_key=REDACTED",
    );
  });

  it("operatorStatus reports capabilities and no-realtime reasons", () => {
    const s = new RealtimeService(catalonia, store, { env: {}, now: () => NOW });
    const r = s.operatorStatus("renfe-rodalies");
    expect(r.capabilities).toEqual({ "trip-updates": "available", alerts: "available", "vehicle-positions": "available", "stop-arrivals": "none" });
    const tram = s.operatorStatus("tram");
    expect(tram.capabilities["trip-updates"]).toBe("unverified");
    expect(tram.noRealtimeReason).toContain("documented Open Data API exists (opendata.tram.cat, free registration, OAuth2) but is not integrated yet");
    expect(tram.noRealtimeReason).toContain("Answers are scheduled-only.");
    expect(() => s.operatorStatus("nope")).toThrow(/Unknown operator/);
  });
});

describe("overlay from fixtures", () => {

  it("a stale snapshot contributes nothing to the overlay", async () => {
    const s = new RealtimeService(catalonia, store, { fetch: fakeFetch().fetch, env: {}, now: () => (RENFE_TU_TS + 3600) * 1000 });
    const ov = await s.buildOverlay(["renfe-rodalies"]);
    expect(ov.operators()).toEqual([{ operatorId: "renfe-rodalies", coverage: "scheduled-only", reason: "stale-feed" }]);
    expect(ov.get("ROD_5144V77992R4", "20261211")).toBeUndefined();
  });
});
