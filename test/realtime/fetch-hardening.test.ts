/**
 * Fetch hardening (release security review): credentialed requests never follow redirects, and the
 * GTFS-RT payload cap stays tight because protobuf decoding amplifies small records.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { describe, expect, it } from "vitest";
import type { StaticFeedConfig } from "../../src/config/types.js";
import { decodeFeed } from "../../src/realtime/gtfs-rt-decode.js";
import { carriesCredentials, DEFAULT_MAX_BYTES, fetchBytes, RtFetchError } from "../../src/realtime/http.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { resolveFeedSource } from "../../src/store/source.js";
import { buildFakeStore } from "./fake-store.js";

function spyFetch(body: Uint8Array = new Uint8Array([1, 2, 3])) {
  const inits: RequestInit[] = [];
  const f = ((_u: string, init?: RequestInit) => {
    inits.push(init ?? {});
    return Promise.resolve(new Response(body, { status: 200 }));
  }) as typeof fetch;
  return { f, inits };
}

describe("redirects", () => {
  it("a request carrying credentials refuses redirects (a key is never sent to another URL)", async () => {
    const s = spyFetch();
    await fetchBytes(s.f, "https://api.example.invalid/x?app_key=k", { credentialed: true });
    await fetchBytes(s.f, "https://api.example.invalid/x", { headers: { authorization: "Bearer t" } });
    await fetchBytes(s.f, "https://open.example.invalid/feed.pb");
    expect(s.inits.map((i) => i.redirect)).toEqual(["error", "error", "follow"]);
  });

  it("carriesCredentials: query parameters or headers", () => {
    expect(carriesCredentials({ query: [["app_key", "k"]], headers: {}, missing: [], envVars: [] })).toBe(true);
    expect(carriesCredentials({ query: [], headers: { authorization: "x" }, missing: [], envVars: [] })).toBe(true);
    expect(carriesCredentials({ query: [], headers: {}, missing: [], envVars: [] })).toBe(false);
  });
});

describe("payload cap", () => {
  it("is at most 2 MiB (well above every live feed checked on 2026-12-14) and enforced", async () => {
    expect(DEFAULT_MAX_BYTES).toBeLessThanOrEqual(2 * 1024 * 1024);
    const big = spyFetch(new Uint8Array(DEFAULT_MAX_BYTES + 1));
    await expect(fetchBytes(big.f, "https://open.example.invalid/feed.pb")).rejects.toBeInstanceOf(RtFetchError);
    const ok = spyFetch(new Uint8Array(200_000));
    expect((await fetchBytes(ok.f, "https://open.example.invalid/feed.pb")).byteLength).toBe(200_000);
  });
});

describe("redirect refusal is wired where keys travel (test review, finding 6; security review, finding 1)", () => {
  it("TMB requests (key in the query string) refuse redirects", async () => {
    const s = spyFetch();
    const svc = new RealtimeService(catalonia, buildFakeStore(), { fetch: s.f, env: { TMB_APP_ID: "a", TMB_APP_KEY: "b" }, now: () => 1_797_081_814_000 });
    await svc.stopArrivals("tmb", "108");
    expect(s.inits.length).toBeGreaterThan(0);
    expect(s.inits.map((i) => i.redirect)).toEqual(s.inits.map(() => "error"));
  });

  it("a static download with a key refuses redirects; one without a key may follow them", async () => {
    const feed = (auth: unknown) => ({ id: "t", sources: [{ kind: "url", url: "https://example.invalid/feed.zip", auth }] }) as unknown as StaticFeedConfig;
    const redirects: Array<RequestInit["redirect"]> = [];
    const fetchImpl = ((_u: string, init?: RequestInit) => {
      redirects.push(init?.redirect);
      return Promise.resolve(new Response(null, { status: 500 }));
    }) as typeof fetch;
    const opts = () => ({ dataDir: mkdtempSync(join(tmpdir(), "redir-")), offline: false, fetchImpl });
    process.env.TRANSIT_MCP_TEST_FEED_KEY = "k";
    try {
      await expect(resolveFeedSource(feed({ kind: "query", params: [{ name: "key", envVar: "TRANSIT_MCP_TEST_FEED_KEY" }] }), opts())).rejects.toThrow();
      await expect(resolveFeedSource(feed({ kind: "header", header: "x-api-key", envVar: "TRANSIT_MCP_TEST_FEED_KEY" }), opts())).rejects.toThrow();
      await expect(resolveFeedSource(feed({ kind: "none" }), opts())).rejects.toThrow();
    } finally {
      delete process.env.TRANSIT_MCP_TEST_FEED_KEY;
    }
    expect(redirects).toEqual(["error", "error", "follow"]);
  });
});

describe("GTFS-RT translation languages are untrusted keys too (security review, finding 3)", () => {
  it("a language key is stripped of hidden characters and bounded in length", () => {
    const T = GtfsRealtimeBindings.transit_realtime;
    const lang = "\u202Eca\u200B" + "x".repeat(10_000);
    const bytes = T.FeedMessage.encode(T.FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "2.0", timestamp: 1 }, entity: [{ id: "a", alert: { headerText: { translation: [{ language: lang, text: "t" }] } } }] })).finish();
    const keys = Object.keys(decodeFeed(bytes).alerts[0]!.header);
    expect(keys).toHaveLength(1);
    expect(keys[0]!.length).toBeLessThanOrEqual(35);
    expect(keys[0]).toMatch(/^cax+$/);
  });
});
