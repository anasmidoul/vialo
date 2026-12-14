/**
 * Adapter paths whose real recordings are maintainer-only, exercised here on SYNTHETIC payloads
 * written for these tests (no operator data): the FGC Opendatasoft two-step fetch and the TMB
 * i-Metro response shape.
 */
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { describe, expect, it } from "vitest";
import { resolveOpendatasoftFileUrl } from "../../src/realtime/adapters/gtfs-rt.js";
import { parseImetroShape } from "../../src/realtime/adapters/tmb-imetro.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { buildFakeStore } from "./fake-store.js";

const T = GtfsRealtimeBindings.transit_realtime;
const NOW = Date.parse("2026-12-11T20:46:30Z");
const HEADER_TS = Math.floor(NOW / 1000) - 40;
const PORTAL = "https://dadesobertes.fgc.cat";
const DATASET = "trip-updates-gtfs_realtime";

/** A synthetic FGC-shaped TripUpdates feed: one trip that is not in any static data. */
const FEED = T.FeedMessage.encode(
  T.FeedMessage.fromObject({
    header: { gtfsRealtimeVersion: "1.0", timestamp: HEADER_TS },
    entity: [{ id: "SYN|20261211|X1", tripUpdate: { trip: { tripId: "SYN_TRIP_X1", startDate: "20261211" }, stopTimeUpdate: [{ stopId: "SYN1", arrival: { time: HEADER_TS + 300 } }] } }],
  }),
).finish();

/** Synthetic Opendatasoft portal: records API → file URL (on `origin`, hash `hash`) → FEED bytes. */
function portal(opts: { origin?: string; hash?: string } = {}) {
  const origin = opts.origin ?? PORTAL;
  const hash = opts.hash ?? "a1b2c3";
  const calls: string[] = [];
  const fetchImpl = ((input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);
    const rec = /^https:\/\/dadesobertes\.fgc\.cat\/api\/explore\/v2\.1\/catalog\/datasets\/([^/]+)\/records\?limit=1&select=file$/.exec(url);
    if (rec) {
      const body = { total_count: 1, results: [{ file: { url: `${origin}/api/explore/v2.1/catalog/datasets/${rec[1]}/files/${hash}` } }] };
      return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
    }
    if (url === `${PORTAL}/api/explore/v2.1/catalog/datasets/${DATASET}/files/${hash}`) {
      return Promise.resolve(new Response(FEED, { status: 200, headers: { "content-type": "application/octet-stream" } }));
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  }) as typeof globalThis.fetch;
  return { fetch: fetchImpl, calls };
}

describe("FGC Opendatasoft two-step fetch (synthetic portal and feed)", () => {
  it("resolves the current file URL via the records API", async () => {
    const p = portal({ hash: "deadbeef" });
    const url = await resolveOpendatasoftFileUrl(p.fetch, PORTAL, DATASET, { timeoutMs: 1000 });
    expect(url).toBe(`${PORTAL}/api/explore/v2.1/catalog/datasets/${DATASET}/files/deadbeef`);
    expect(p.calls).toEqual([`${PORTAL}/api/explore/v2.1/catalog/datasets/${DATASET}/records?limit=1&select=file`]);
  });

  it("fetches the resolved file, reports its own header time, and re-resolves after the TTL", async () => {
    let t = NOW;
    const p = portal();
    const s = new RealtimeService(catalonia, buildFakeStore(), { fetch: p.fetch, env: {}, now: () => t });
    const snap = await s.tripUpdates("fgc");
    expect(snap.provenance).toMatchObject({ operatorId: "fgc", feedTimestamp: new Date(HEADER_TS * 1000).toISOString(), ageSeconds: 40, fromCache: false });
    expect(snap.items).toHaveLength(1);
    expect(snap.items[0]!.tripId).toBeNull(); // not in the static data: never attached to a guessed trip
    expect(snap.resolution).toMatchObject({ tripsTotal: 1, tripsResolved: 0 });
    expect(snap.coverage).not.toBe("live");
    t += 61_000; // past the 60 s TTL
    await s.tripUpdates("fgc");
    expect(p.calls.filter((u) => u.includes("/records?"))).toHaveLength(2);
    expect(p.calls.filter((u) => u.includes("/files/"))).toHaveLength(2);
  });

  it("refuses a file URL on another origin (untrusted JSON) → no-data, nothing fetched there", async () => {
    const p = portal({ origin: "https://evil.example" });
    const snap = await new RealtimeService(catalonia, buildFakeStore(), { fetch: p.fetch, env: {}, now: () => NOW }).tripUpdates("fgc");
    expect(snap.coverage).toBe("no-data");
    expect(snap.note.reason).toBe("file-url-unresolved");
    expect(p.calls.some((u) => u.startsWith("https://evil.example"))).toBe(false);
  });
});

describe("TMB i-Metro response shape (synthetic payload in the published format)", () => {
  const ms = Date.parse("2026-12-11T20:50:00Z");
  const body = {
    timestamp: ms - 5_000,
    linies: [
      {
        nom_linia: "LX",
        estacions: [
          { codi_estacio: 901, id_sentit: 1, linies_trajectes: [{ nom_linia: "LX", desti_trajecte: "Synthetic terminus A", propers_trens: [{ temps_arribada: ms + 60_000 }, { temps_arribada: ms + 300_000 }] }] },
          { codi_estacio: 901, id_sentit: 2, linies_trajectes: [{ desti_trajecte: "Synthetic terminus B", propers_trens: [{ temps_arribada: ms + 120_000 }] }] },
          { codi_estacio: 902, id_sentit: 1, linies_trajectes: [{ nom_linia: "LX", desti_trajecte: "Elsewhere", propers_trens: [{ temps_arribada: ms + 90_000 }] }] },
        ],
      },
    ],
  };

  it("reads only the requested station, absolute epoch-ms times, direction and destination", () => {
    const r = parseImetroShape(body, "901")!;
    expect(r.timestamp).toBe(Math.floor((ms - 5_000) / 1000));
    expect(r.arrivals).toEqual([
      { routeShortName: "LX", destination: "Synthetic terminus A", secondsToArrival: null, absoluteArrival: ms / 1000 + 60, directionId: 1 },
      { routeShortName: "LX", destination: "Synthetic terminus A", secondsToArrival: null, absoluteArrival: ms / 1000 + 300, directionId: 1 },
      // The line name falls back to the parent line when the journey omits it.
      { routeShortName: "LX", destination: "Synthetic terminus B", secondsToArrival: null, absoluteArrival: ms / 1000 + 120, directionId: 2 },
    ]);
  });

  it("an unknown station gives no arrivals, not an error", () => {
    expect(parseImetroShape(body, "999")).toEqual({ arrivals: [], timestamp: Math.floor((ms - 5_000) / 1000) });
  });

  it.each([
    ["not an object", 42],
    ["no linies array", { linies: {} }],
    ["timestamp not epoch ms", { ...body, timestamp: "yesterday" }],
    ["arrival not epoch ms", { linies: [{ nom_linia: "LX", estacions: [{ codi_estacio: 901, linies_trajectes: [{ propers_trens: [{ temps_arribada: 12 }] }] }] }] }],
    ["no line name anywhere", { linies: [{ estacions: [{ codi_estacio: 901, linies_trajectes: [{ propers_trens: [{ temps_arribada: ms }] }] }] }] }],
  ])("unrecognized shape (%s) → null, nothing guessed", (_label, b) => {
    expect(parseImetroShape(b, "901")).toBeNull();
  });
});
