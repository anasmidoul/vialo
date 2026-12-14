/**
 * Regression tests for the LOW findings of the review of 2026-12-12 ("Independent review: real-time
 * work after review cycle 2", L1–L8). Inputs are SYNTHETIC: each reproduces a hostile or rare upstream
 * value the real captures do not contain.
 */
import { describe, expect, it } from "vitest";
import { parseBusAlerts, parseMetroAlerts } from "../../src/realtime/adapters/tmb-alerts.js";
import { fetchBytes, readBodyCapped, RtFetchError } from "../../src/realtime/http.js";
import { ClientCredentialsToken } from "../../src/realtime/oauth.js";
import { EntityResolver, StructuredScopeResolver } from "../../src/realtime/resolver.js";
import { normalizeAlerts, normalizeStructuredAlerts } from "../../src/realtime/normalize.js";
import { decodeFeed } from "../../src/realtime/gtfs-rt-decode.js";
import { resolveOpendatasoftFileUrl } from "../../src/realtime/adapters/gtfs-rt.js";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import type { StaticStore } from "../../src/store/types.js";
import { decodeHtmlEntities } from "../../src/realtime/text.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { describeBaseline } from "../../src/realtime/baseline.js";
import { alertsSummary } from "../../src/stops/alerts.js";
import { buildFakeStore } from "./fake-store.js";

const PROTO_KEYS = ["constructor", "toString", "__proto__", "hasOwnProperty", "valueOf"];

const metroAlert = (effect_code: string, cause_code: string) => ({
  data: { alerts: [{ id: 1, entities: [], categories: { effect_type: "INFRASTRUCTURE", effect_code, cause_code } }] },
});

describe("L1: TMB effect and cause codes are looked up as own keys only", () => {
  it.each(PROTO_KEYS)("metro effect_code/cause_code %s → OTHER_EFFECT / UNKNOWN_CAUSE strings, never a built-in", (k) => {
    const [a] = parseMetroAlerts(metroAlert(k, k))!;
    expect(a!.effect).toBe("OTHER_EFFECT");
    expect(a!.cause).toBe("UNKNOWN_CAUSE");
  });

  it("known codes keep their mapping (negative case)", () => {
    const [a] = parseMetroAlerts(metroAlert("PP7", "CONSTRUCTION"))!;
    expect(a).toMatchObject({ effect: "ACCESSIBILITY_ISSUE", cause: "CONSTRUCTION" });
  });

  it("bus typeId is a number; an unknown one is OTHER_EFFECT, a known one keeps its mapping", () => {
    const bus = (typeId: unknown) => parseBusAlerts({ data: { alerts: [{ id: 1, typeId, linesAffected: [] }] } })!.alerts[0]!.effect;
    expect(bus(6)).toBe("DETOUR");
    expect(bus(999)).toBe("OTHER_EFFECT");
    expect(typeof bus("constructor")).toBe("string");
  });
});

describe("L2/L3: HTML entity decoding", () => {
  it.each(PROTO_KEYS.filter((k) => /^[A-Za-z]/.test(k)))("&%s; is left as written, never replaced by a built-in", (k) => {
    expect(decodeHtmlEntities(`a &${k}; b`)).toBe(`a &${k}; b`);
  });

  it("known named and numeric references still decode (negative case)", () => {
    expect(decodeHtmlEntities("Pl. Catalunya &amp; Sants &middot; &#233;s &#x00E0;")).toBe("Pl. Catalunya & Sants · és à");
  });

  it.each([
    ["C1 control U+0080", "&#128;"],
    ["C1 control U+009F", "&#x9F;"],
    ["DEL U+007F", "&#127;"],
    ["right-to-left override U+202E", "&#x202E;"],
    ["left-to-right embedding U+202A", "&#8234;"],
    ["right-to-left isolate U+2067", "&#x2067;"],
    ["pop directional isolate U+2069", "&#x2069;"],
    ["right-to-left mark U+200F", "&#x200F;"],
  ])("a numeric reference to a %s is not decoded", (_name, ref) => {
    expect(decodeHtmlEntities(`x${ref}y`)).toBe(`x${ref}y`);
  });

  it("raw C1 and direction-control characters in the text are removed", () => {
    expect(decodeHtmlEntities("Línia‮ 5\u0085 tallada⁦!⁩")).toBe("Línia 5 tallada!");
  });

  it("tab and newline survive, ordinary non-ASCII text is untouched (negative case)", () => {
    expect(decodeHtmlEntities("a&#9;b&#10;c — Plaça d’Espanya")).toBe("a\tb\nc — Plaça d’Espanya");
  });
});

const CREDS = { tokenUrl: "https://auth.example/connect/token", clientId: "c", clientSecret: "s3cret-value" };
const tokenBody = (token: string, expires_in: unknown) => JSON.stringify({ token_type: "Bearer", access_token: token, expires_in });

function seqFetch(bodies: Array<() => Response>) {
  let n = 0;
  const fetch = (async () => bodies[Math.min(n++, bodies.length - 1)]!()) as unknown as typeof globalThis.fetch;
  return { fetch, calls: () => n };
}

describe("L4: expires_in is bounded", () => {
  it("a 30 s token is reused, not re-requested on every call, and renewed before it lapses", async () => {
    let now = 0;
    const f = seqFetch([() => new Response(tokenBody("t1", 30)), () => new Response(tokenBody("t2", 30))]);
    const t = new ClientCredentialsToken(CREDS, f.fetch, () => now);
    for (let i = 0; i < 5; i++) expect(await t.get()).toBe("t1");
    expect(f.calls()).toBe(1);
    now = 29_000; // past the renewal margin of a 30 s token, before its expiry
    expect(await t.get()).toBe("t2");
    expect(f.calls()).toBe(2);
  });

  it("a huge expires_in is capped: the token is renewed after at most 24 h", async () => {
    let now = 0;
    const f = seqFetch([() => new Response(tokenBody("t1", 1e300)), () => new Response(tokenBody("t2", 1e300))]);
    const t = new ClientCredentialsToken(CREDS, f.fetch, () => now);
    expect(await t.get()).toBe("t1");
    now = 23 * 3600_000;
    expect(await t.get()).toBe("t1");
    now = 24 * 3600_000;
    expect(await t.get()).toBe("t2");
  });

  it("the documented 3600 s token keeps the 60 s margin (negative case)", async () => {
    let now = 0;
    const f = seqFetch([() => new Response(tokenBody("t1", 3600)), () => new Response(tokenBody("t2", 3600))]);
    const t = new ClientCredentialsToken(CREDS, f.fetch, () => now);
    await t.get();
    now = 3539_000;
    expect(await t.get()).toBe("t1");
    now = 3541_000;
    expect(await t.get()).toBe("t2");
  });
});

const erroringBody = (name: string) =>
  new ReadableStream<Uint8Array>({
    start(c) {
      c.error(Object.assign(new Error("socket hang up"), { name }));
    },
  });

describe("L5: a failure while reading the token body is a network failure, not an auth failure", () => {
  it.each([
    ["TimeoutError", "timeout"],
    ["AbortError", "timeout"],
    ["TypeError", "network"],
  ])("a %s while reading → kind %s, and the message carries no secret", async (name, kind) => {
    const f = seqFetch([() => new Response(erroringBody(name), { status: 200 })]);
    const e = (await new ClientCredentialsToken(CREDS, f.fetch, () => 0).get().catch((x: unknown) => x)) as RtFetchError;
    expect(e).toBeInstanceOf(RtFetchError);
    expect(e.kind).toBe(kind);
    expect(e.message).not.toContain(CREDS.clientSecret);
  });

  it("a readable but malformed body is still an auth failure (negative case)", async () => {
    const f = seqFetch([() => new Response("{}", { status: 200 })]);
    const e = (await new ClientCredentialsToken(CREDS, f.fetch, () => 0).get().catch((x: unknown) => x)) as RtFetchError;
    expect(e.kind).toBe("auth");
  });

  it("a rejected request is reported as rejected even when its body cannot be read", async () => {
    const f = seqFetch([() => new Response(erroringBody("TypeError"), { status: 401 })]);
    const e = (await new ClientCredentialsToken(CREDS, f.fetch, () => 0).get().catch((x: unknown) => x)) as RtFetchError;
    expect(e).toMatchObject({ kind: "auth", status: 401 });
  });
});

/** A body of `chunks` chunks of 16 KiB; counts how many were pulled. */
function bigBody(chunks: number) {
  let pulled = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(c) {
      if (pulled >= chunks) return c.close();
      pulled++;
      c.enqueue(new Uint8Array(16 * 1024).fill(0x20));
    },
  });
  return { stream, pulled: () => pulled };
}

describe("L6: response bodies are capped while streaming, not after reading them whole", () => {
  it("readBodyCapped stops reading shortly after the cap and reports too-large", async () => {
    const b = bigBody(640); // 10 MiB
    const e = (await readBodyCapped(new Response(b.stream), 64 * 1024, () => new RtFetchError("network", "x")).catch((x: unknown) => x)) as RtFetchError;
    expect(e).toMatchObject({ kind: "too-large" });
    expect(b.pulled()).toBeLessThanOrEqual(8);
  });

  it("a body within the cap is returned whole (negative case)", async () => {
    const out = await readBodyCapped(new Response("hello"), 64 * 1024, () => new RtFetchError("network", "x"));
    expect(new TextDecoder().decode(out)).toBe("hello");
  });

  it("a 10 MiB token response is not read whole: too-large, never parsed", async () => {
    const b = bigBody(640);
    const f = seqFetch([() => new Response(b.stream, { status: 200 })]);
    const e = (await new ClientCredentialsToken(CREDS, f.fetch, () => 0).get().catch((x: unknown) => x)) as RtFetchError;
    expect(e.kind).toBe("too-large");
    expect(b.pulled()).toBeLessThanOrEqual(8);
  });
});

describe("L7: every issued token is reported to the caller, including renewals", () => {
  it("onToken sees the first token and each renewed one", async () => {
    let now = 0;
    const seen: string[] = [];
    const f = seqFetch([() => new Response(tokenBody("tok-A", 3600)), () => new Response(tokenBody("tok-B", 3600))]);
    const t = new ClientCredentialsToken(CREDS, f.fetch, () => now, (tok) => seen.push(tok));
    await t.get();
    await t.get();
    now = 3600_000;
    await t.get();
    expect(seen).toEqual(["tok-A", "tok-B"]);
  });

  it("a failed request reports no token (negative case)", async () => {
    const seen: string[] = [];
    const f = seqFetch([() => new Response("{}", { status: 500 })]);
    await new ClientCredentialsToken(CREDS, f.fetch, () => 0, (tok) => seen.push(tok)).get().catch(() => undefined);
    expect(seen).toEqual([]);
  });
});

describe("L8: a network error on a header-authenticated request does not echo the error text", () => {
  const SECRET = "Bearer tok-SECRET-123";
  const failing = (where: "fetch" | "read") =>
    (async () => {
      if (where === "fetch") throw new TypeError(`Headers.append: "${SECRET}\n" is an invalid header value.`);
      return new Response(
        new ReadableStream({
          start(c) {
            c.error(new TypeError(`terminated: ${SECRET}`));
          },
        }),
      );
    }) as unknown as typeof globalThis.fetch;

  it.each(["fetch", "read"] as const)("with auth headers, a %s error says 'network error' without the secret", async (where) => {
    const e = (await fetchBytes(failing(where), "https://x.example/a", { headers: { authorization: SECRET } }).catch((x: unknown) => x)) as RtFetchError;
    expect(e).toMatchObject({ kind: "network" });
    expect(e.message).not.toContain("tok-SECRET-123");
  });

  it("without auth headers the cause is still reported (negative case)", async () => {
    const e = (await fetchBytes(failing("fetch"), "https://x.example/a").catch((x: unknown) => x)) as RtFetchError;
    expect(e.message).toContain("invalid header value");
  });
});

describe("L9: an arrival whose predicted time has passed is no longer listed (with a short 'due' grace)", () => {
  const ibus = (items: Array<[string, number]>) =>
    new Response(JSON.stringify({ data: { ibus: items.map(([destination, t]) => ({ line: "V15", destination, "t-in-s": t })) } }));
  it("a cache hit past the grace drops it; within the grace it is 'due' (0), never a negative countdown", async () => {
    let t = 1_797_081_814_000;
    // SYNTHETIC payload in the documented iBus shape: arrivals 1 s and 400 s after the fetch.
    const s = new RealtimeService(catalonia, buildFakeStore(), { fetch: (() => Promise.resolve(ibus([["X", 1], ["Y", 400]]))) as typeof fetch, env: { TMB_APP_ID: "a", TMB_APP_KEY: "b" }, now: () => t });
    expect((await s.stopArrivals("tmb", "108")).items.map((a) => a.secondsToArrival)).toEqual([1, 400]);
    t += 6_000; // X is 5 s past: within the grace (the fetch timeout, 10 s) → due
    const due = await s.stopArrivals("tmb", "108");
    expect(due.provenance?.fromCache).toBe(true);
    expect(due.items.map((a) => [a.destination, a.secondsToArrival])).toEqual([["X", 0], ["Y", 394]]);
    t += 7_000; // X is 12 s past: dropped
    const later = await s.stopArrivals("tmb", "108");
    expect(later.provenance?.fromCache).toBe(true);
    expect(later.items.map((a) => [a.destination, a.secondsToArrival])).toEqual([["Y", 387]]);
  });
  it("round 2: a fresh answer whose request crossed a second is not emptied of an arriving-now bus", async () => {
    let t = 1_797_081_814_900; // x.900 s; the response arrives 1.2 s later
    const s = new RealtimeService(catalonia, buildFakeStore(), {
      fetch: (() => { t += 1_200; return Promise.resolve(ibus([["X", 0], ["Y", 400]])); }) as typeof fetch,
      env: { TMB_APP_ID: "a", TMB_APP_KEY: "b" },
      now: () => t,
    });
    const fresh = await s.stopArrivals("tmb", "108");
    expect(fresh.provenance?.fromCache).toBe(false);
    expect(fresh.items.map((a) => a.destination)).toEqual(["X", "Y"]); // was: X dropped
    expect(fresh.items[0]!.secondsToArrival).toBe(0);
    expect(fresh.items[1]!.secondsToArrival).toBeGreaterThanOrEqual(398);
    expect(fresh.items[1]!.secondsToArrival).toBeLessThanOrEqual(400);
  });
});

describe("L11: TMB's public baseline gives outcomes, not TMB-derived counts; the wording does not hard-code runtime status", () => {
  const tmb = catalonia.realtimeCoverageBaseline!.operators.find((o) => o.operatorId === "tmb")!;
  const alertSources = tmb.verification!.sources.filter((s) => s.feedId.startsWith("tmb-alerts-"));
  const tmbText = () => [...tmb.notes, ...tmb.verification!.sources.flatMap((s) => [s.sample, s.observed]), catalonia.operators.find((o) => o.id === "tmb")!.noRealtimeReason!].join("\n");

  it("each alert feed's outcome is stated against the 90% gate (the measured counts are pinned on the real store, maintainer-only)", () => {
    expect(alertSources.find((s) => s.feedId === "tmb-alerts-metro")!.observed).toMatch(/passed the 90% selector-matching gate/);
    expect(alertSources.find((s) => s.feedId === "tmb-alerts-bus")!.observed).toMatch(/below the 90% selector-matching gate/);
    // No blended figure: each feed is gated on its own share.
    expect(tmb.alertInformedEntities).toEqual({ resolved: 0, total: 0, rate: null });
  });

  it("no TMB-derived count, ratio or alert/stop pairing is published (TMB's terms limit reuse to the registered application)", () => {
    const text = tmbText();
    expect(text).not.toMatch(/\d+\/\d+/); // no matched/total ratio
    expect(text).not.toMatch(/\b\d+ (TMB )?(buses|trains|alerts)\b/); // no per-response counts
    expect(text).not.toMatch(/TMB_[12]\.\d+/); // no stop the observations were attached to
  });

  it("snapshots and measuredAt describe the alert captures the figure comes from", () => {
    const times = (s: string) => [...s.matchAll(/(\d\d:\d\d:\d\d)Z/g)].map((m) => m[1]!);
    for (const s of alertSources) {
      expect(times(s.sample)).toHaveLength(tmb.snapshots);
      expect(`${tmb.measuredAt!.slice(11, 19)}`).toBe(times(s.sample).at(-1));
    }
  });

  it("the operator text gives the 2026-12-12 results as measurements and says each feed is checked on every fetch", () => {
    const text = catalonia.operators.find((o) => o.id === "tmb")!.noRealtimeReason!;
    expect(text).not.toMatch(/are used as live/);
    expect(text).toMatch(/checked again on every fetch/);
    expect(text).toMatch(/2026-12-12/);
  });
});

describe("L13: an in-scope stop-code match must agree with the published stop name", () => {
  // SYNTHETIC store: code 38 is "Pl. Espanya" on line 54; another stop "Sants Estació" is on the same line.
  const stops = [
    { stopId: "TMB_2.38.1", name: "Pl. Espanya", code: "38" },
    { stopId: "TMB_2.99.1", name: "Sants Estació", code: "99" },
  ];
  const store = {
    findStopsByCode: (c: string) => stops.filter((s) => s.code === c),
    searchStopsByName: (n: string) => stops.filter((s) => s.name.toLowerCase().includes(n.toLowerCase().slice(0, 5))),
    routesServingStops: () => [{ routeId: "TMB_2.54.1" }],
    routesByShortName: (n: string) => (n === "54" ? [{ routeId: "TMB_2.54.1" }] : []),
  } as unknown as StaticStore;
  const scopes = (fallback: boolean) => ({ bus: { routeIdPrefixes: ["TMB_2."], stopIdPrefixes: ["TMB_2."], ...(fallback ? { nameAndLineFallback: true } : {}) } });
  const r = (fallback = false) => new StructuredScopeResolver(store, scopes(fallback));

  it("same code, same name → resolved by code", () => {
    expect(r().stop("bus", "38", "Pl. Espanya", "TMB_2.54.1")).toEqual({ stopId: "TMB_2.38.1", by: "code" });
  });
  it("same code, a DIFFERENT name → not resolved (was: placed at the code's stop)", () => {
    expect(r().stop("bus", "38", "Sants Estació", "TMB_2.54.1")).toBeNull();
  });
  it("conflicting code and name are not redirected to the named stop by the name-and-line fallback", () => {
    expect(r(true).stop("bus", "38", "Sants Estació", "TMB_2.54.1")).toBeNull();
  });
  it("negative: a name differing only in accents, case or spacing still matches", () => {
    expect(r().stop("bus", "38", "  PL.  ESPANYA ", "TMB_2.54.1")).toEqual({ stopId: "TMB_2.38.1", by: "code" });
    expect(r().stop("bus", "99", "sants estacio", null)).toEqual({ stopId: "TMB_2.99.1", by: "code" });
  });
  it("negative: no published name → the code alone decides, as before", () => {
    expect(r().stop("bus", "38", null, "TMB_2.54.1")).toEqual({ stopId: "TMB_2.38.1", by: "code" });
  });
  it("negative: an unknown code with a unique same-name stop on the line still uses the name-and-line fallback", () => {
    expect(r(true).stop("bus", "12345", "Sants Estació", "TMB_2.54.1")).toEqual({ stopId: "TMB_2.99.1", by: "name-and-line" });
  });
});

describe("L15: freshness of alerts in service_alerts text; an accurate baseline-drift note", () => {
  const T = 1_797_081_814;
  const prov = (ageSeconds: number | null, fetchedAgo: number) => ({
    operatorId: "tmb", feedId: "tmb-alerts-metro", source: "SYNTHETIC", fetchedAt: new Date((T - fetchedAgo) * 1000).toISOString(),
    feedTimestamp: ageSeconds === null ? null : new Date((T - ageSeconds) * 1000).toISOString(), ageSeconds, fromCache: true,
  });
  const op = (provenance: ReturnType<typeof prov> | null, coverage: "live" | "scheduled-only" | "no-data" = "live") =>
    ({ operatorId: "tmb", name: "TMB", coverage, reason: coverage === "live" ? null : "x", detail: "", provenance, alerts: [], feedId: "tmb-alerts-metro", unlocatedAlerts: [] });

  it("a fetch-time feed (no source timestamp): the text gives the time since fetch", () => {
    expect(alertsSummary(catalonia, "Alerts:", [op(prov(null, 30))], T)).toBe("Alerts: TMB: no current alert. Alert snapshot fetched 30 s ago.");
  });
  it("a timestamped feed: the text gives the feed's own age", () => {
    expect(alertsSummary(catalonia, "Alerts:", [op(prov(12, 3))], T)).toContain("TMB: no current alert. Alert snapshot 12 s old.");
  });
  it("a non-live snapshot keeps its qualifier and also says how old it is", () => {
    expect(alertsSummary(catalonia, "Alerts:", [op(prov(null, 400), "scheduled-only")], T)).toContain("(snapshot not reliable as current). Alert snapshot fetched 400 s ago.");
  });
  it("negative: no snapshot (no-data / no provenance) → no age is invented", () => {
    expect(alertsSummary(catalonia, "Alerts:", [op(null)], T)).toBe("Alerts: TMB: no current alert.");
    expect(alertsSummary(catalonia, "Alerts:", [op(null, "no-data")], T)).not.toMatch(/Alert snapshot/);
  });

  const drifted = { regionId: "catalonia", storeVersion: "y", ingestedAt: "", feeds: [{ feedId: "atm", version: "other", sourceLastModified: null }] };
  const base = catalonia.realtimeCoverageBaseline!;
  const of = (id: string) => base.operators.find((o) => o.operatorId === id)!;
  it("drift note on a trip-update operator: no longer claims every live answer is checked trip by trip", () => {
    const t = describeBaseline(of("fgc"), { file: base, store: drifted, nowMs: Date.parse("2026-12-21T12:00:00Z") });
    expect(t).toContain("measured on an earlier static store (feeds: atm)");
    expect(t).not.toContain("live answers are still checked trip by trip");
    expect(t).toContain("each live snapshot is still checked against the open timetable when fetched: trip updates trip by trip, alerts by the share of their selectors that match it");
  });
  it("drift note on a stop-level operator (TMB): stated too (was: omitted)", () => {
    const t = describeBaseline(of("tmb"), { file: base, store: drifted });
    expect(t).toContain("measured on an earlier static store (feeds: atm)");
    expect(t).toContain("stop-level arrivals by their age");
  });
  it("negative: same store → no drift note", () => {
    const same = { ...drifted, feeds: base.feedVersions!.map((f) => ({ ...f, sourceLastModified: null })) };
    expect(describeBaseline(of("fgc"), { file: base, store: same })).not.toContain("earlier static store");
    expect(describeBaseline(of("tmb"), { file: base, store: same })).not.toContain("earlier static store");
  });
});

describe("Second review (2026-12-13) of the LOW fixes", () => {
  const HIDDEN = "\u202E\u{E0049}\u{E0047}\u200B\u200C\u200D\u2060\uFEFF\u0085";
  it("R2: tag characters, zero-width and invisible format characters are stripped raw, and left as written when referenced", () => {
    expect(decodeHtmlEntities(`a${HIDDEN}b`)).toBe("ab");
    for (const ref of ["&#xE0041;", "&#x200B;", "&#x200D;", "&#xFEFF;", "&#x2062;", "&#x180E;", "&#xFFF9;", "&#x206A;"]) expect(decodeHtmlEntities(`x${ref}y`)).toBe(`x${ref}y`);
    // negative: ordinary letters, accents, emoji and line breaks are untouched
    expect(decodeHtmlEntities("Línia L1 — Plaça d'Espanya 🚇\nSegona línia")).toBe("Línia L1 — Plaça d'Espanya 🚇\nSegona línia");
  });
  it("R1: TMB (structured) alert text is sanitised too, not only AMB's html-entities feed", () => {
    const store = { findStopsByCode: () => [], searchStopsByName: () => [], routesServingStops: () => [], routesByShortName: () => [] } as unknown as StaticStore;
    const r = new StructuredScopeResolver(store, { metro: { routeIdPrefixes: ["TMB_1."], stopIdPrefixes: ["TMB_1."] } });
    const out = normalizeStructuredAlerts(
      [{ entityId: "m1", cause: "UNKNOWN_CAUSE", effect: "OTHER_EFFECT", sourceCodes: {}, header: { ca: `Línia L1 ${HIDDEN}tallada` }, description: { ca: `Obres${HIDDEN}.` }, url: {}, activePeriods: [], selectors: [] }],
      r,
    );
    expect(out.items[0]!.header).toEqual({ ca: "Línia L1 tallada" });
    expect(out.items[0]!.description).toEqual({ ca: "Obres." });
  });
  it("R1: plain GTFS-RT alert text (FGC, Rodalies) is sanitised; its ampersand references stay as published", () => {
    const feed = { gtfsRealtimeVersion: "2.0", timestamp: 1_797_081_814, tripUpdates: [], vehiclePositions: [], entityCount: 1,
      alerts: [{ entityId: "a1", cause: "UNKNOWN_CAUSE", effect: "UNKNOWN_EFFECT", header: { ca: `R5 ${HIDDEN}tallada &amp; obres` }, description: {}, url: {}, activePeriods: [], informedEntities: [{ agencyId: "FGC", routeId: null, stopId: null, trip: null }] }] };
    const out = normalizeAlerts(feed, new EntityResolver(buildFakeStore(), null, "Europe/Madrid"), 1_797_081_814);
    expect(out.items[0]!.header).toEqual({ ca: "R5 tallada &amp; obres" });
  });
  it("alert URLs other than http(s) are dropped, in both alert paths (security review, L1)", () => {
    const url = { ca: "javascript:alert(1)", es: "data:text/html,x", en: "https://example.invalid/avis", fr: "not a url" };
    const feed = { gtfsRealtimeVersion: "2.0", timestamp: 1_797_081_814, tripUpdates: [], vehiclePositions: [], entityCount: 1,
      alerts: [{ entityId: "a1", cause: "UNKNOWN_CAUSE", effect: "UNKNOWN_EFFECT", header: { ca: "R5" }, description: {}, url, activePeriods: [], informedEntities: [{ agencyId: "FGC", routeId: null, stopId: null, trip: null }] }] };
    expect(normalizeAlerts(feed, new EntityResolver(buildFakeStore(), null, "Europe/Madrid"), 1_797_081_814).items[0]!.url).toEqual({ en: "https://example.invalid/avis" });
    const store = { findStopsByCode: () => [], searchStopsByName: () => [], routesServingStops: () => [], routesByShortName: () => [] } as unknown as StaticStore;
    const r = new StructuredScopeResolver(store, { metro: { routeIdPrefixes: ["TMB_1."], stopIdPrefixes: ["TMB_1."] } });
    const out = normalizeStructuredAlerts([{ entityId: "m1", cause: "UNKNOWN_CAUSE", effect: "OTHER_EFFECT", sourceCodes: {}, header: { ca: "L1" }, description: {}, url, activePeriods: [], selectors: [] }], r);
    expect(out.items[0]!.url).toEqual({ en: "https://example.invalid/avis" });
  });
  it("R1: a stop-level arrival's destination is sanitised too", async () => {
    const s = new RealtimeService(catalonia, buildFakeStore(), {
      fetch: (() => Promise.resolve(new Response(JSON.stringify({ data: { ibus: [{ line: "V15", destination: `Zona${HIDDEN} Franca`, "t-in-s": 60 }] } })))) as typeof fetch,
      env: { TMB_APP_ID: "a", TMB_APP_KEY: "b" },
      now: () => 1_797_081_814_000,
    });
    expect((await s.stopArrivals("tmb", "108")).items.map((a) => a.destination)).toEqual(["Zona Franca"]);
  });
  it("R4: a GTFS-RT translation whose language is a built-in name is kept, not silently dropped", () => {
    const T = GtfsRealtimeBindings.transit_realtime;
    const t = (language: string, text: string) => ({ language, text });
    const bytes = T.FeedMessage.encode(T.FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "2.0", timestamp: 1 }, entity: [{ id: "a", alert: { headerText: { translation: [t("constructor", "c"), t("toString", "s"), t("ca", "x")] } } }] })).finish();
    expect(decodeFeed(bytes).alerts[0]!.header).toEqual({ constructor: "c", toString: "s", ca: "x" });
  });
  it("R3: a records-API file URL with a username or password is refused (would carry credentials into errors)", async () => {
    const body = (url: string) => (() => Promise.resolve(new Response(JSON.stringify({ results: [{ file: { url } }] })))) as typeof fetch;
    await expect(resolveOpendatasoftFileUrl(body("https://u:p@dadesobertes.fgc.cat/files/x"), "https://dadesobertes.fgc.cat", "d", { timeoutMs: 1000 })).rejects.toMatchObject({ kind: "unrecognized-response" });
    await expect(resolveOpendatasoftFileUrl(body("https://u@dadesobertes.fgc.cat/files/x"), "https://dadesobertes.fgc.cat", "d", { timeoutMs: 1000 })).rejects.toMatchObject({ kind: "unrecognized-response" });
    // negative: a plain same-origin URL still resolves
    await expect(resolveOpendatasoftFileUrl(body("https://dadesobertes.fgc.cat/files/x"), "https://dadesobertes.fgc.cat", "d", { timeoutMs: 1000 })).resolves.toBe("https://dadesobertes.fgc.cat/files/x");
  });
});
