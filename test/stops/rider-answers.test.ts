/**
 * Rider answers on a SYNTHETIC ATM-shaped feed (test/fixtures/rider-board, ids shaped like the real
 * ones) with SYNTHETIC AMB GTFS-RT built here, under the production real-time config (FGC disabled,
 * no TMB key). One block per regression scenario: exact stop ids, every operator at a pole, exact
 * lines, `towards`, a label on every departure, stale feeds, invalid ids, no live data.
 * The same scenarios run on the real store in test/maintainer/stops/rider-answers-real.test.ts.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import GtfsRealtimeBindings from "gtfs-realtime-bindings";
import { beforeAll, describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { serviceTimeToEpoch } from "../../src/core/time.js";
import { AppContext } from "../../src/mcp/context.js";
import { createServer } from "../../src/mcp/server.js";
import { RealtimeService } from "../../src/realtime/service.js";
import { catalonia } from "../../src/regions/catalonia.js";
import { nearby, resolveStop, stopBoard, type NearbyResult, type StopBoardResult, type StopsDeps } from "../../src/stops/index.js";
import { ingestRegion } from "../../src/store/ingest.js";
import { openCurrentStore, type SqliteStore } from "../../src/store/sqlite-store.js";

const FEED = fileURLToPath(new URL("../fixtures/rider-board/atm", import.meta.url));
const DATE = "20270113";
const NOW = serviceTimeToEpoch(DATE, 22 * 3600 + 30 * 60, "Europe/Madrid"); // 22:30 local
const region: RegionConfig = { ...catalonia, staticFeeds: catalonia.staticFeeds.filter((f) => f.id === "atm").map((f) => ({ ...f, hasFares: false })) };
const url = (id: string) => {
  const t = catalonia.realtimeFeeds.find((f) => f.id === id)!.transport;
  return t.kind === "gtfs-rt-url" ? t.url : "";
};
const PROD_ENV = { TRANSIT_MCP_REALTIME_DISABLED_OPERATORS: "fgc" };

const T = GtfsRealtimeBindings.transit_realtime;
/**
 * SYNTHETIC AMB TripUpdates, absolute predicted times as AMB publishes them (delaySemantics
 * "absolute-times"): L77_1 +29 min at the stop, N24_1 +6 min, L77_2 +2 min one stop earlier only.
 */
function ambTripUpdates(header: number, tripTimestamp?: number): Uint8Array {
  const at = (hhmm: string) => serviceTimeToEpoch(DATE, +hhmm.slice(0, 2) * 3600 + +hhmm.slice(3) * 60, "Europe/Madrid");
  const tu = (id: string, trip: string, seq: number, stopId: string, scheduled: string, delay: number) => ({
    id,
    tripUpdate: {
      trip: { tripId: trip, startDate: DATE },
      ...(tripTimestamp ? { timestamp: tripTimestamp } : {}),
      stopTimeUpdate: [{ stopSequence: seq, stopId, departure: { time: at(scheduled) + delay } }],
    },
  });
  return T.FeedMessage.encode(
    T.FeedMessage.fromObject({
      header: { gtfsRealtimeVersion: "2.0", timestamp: header },
      entity: [tu("e1", "L77_1", 1, "000276", "22:23", 29 * 60), tu("e2", "N24_1", 1, "000286", "22:48", 6 * 60), tu("e3", "L77_2", 1, "000902", "22:40", 120)],
    }),
  ).finish();
}
const emptyAlerts = (header: number) => T.FeedMessage.encode(T.FeedMessage.fromObject({ header: { gtfsRealtimeVersion: "2.0", timestamp: header }, entity: [] })).finish();

function feeds(opts: { header?: number; tripTimestamp?: number; ambDown?: boolean } = {}) {
  const fetched: string[] = [];
  const header = opts.header ?? NOW - 20;
  const fetchFn = (async (input: string | URL | Request) => {
    const u = String(input);
    fetched.push(u);
    if (opts.ambDown && u.includes("ambmobilitat")) throw new TypeError("network down");
    if (u === url("amb-trip-updates")) return new Response(ambTripUpdates(header, opts.tripTimestamp), { status: 200 });
    if (u === url("amb-alerts")) return new Response(emptyAlerts(header), { status: 200 });
    throw new TypeError(`unexpected fetch ${u}`);
  }) as typeof globalThis.fetch;
  return { fetch: fetchFn, fetched };
}

let store: SqliteStore;
let dataDir: string;
const deps = (opts: Parameters<typeof feeds>[0] & { now?: number } = {}): StopsDeps & { fetched: string[] } => {
  const f = feeds(opts);
  const realtime = new RealtimeService(region, store, { fetch: f.fetch, env: PROD_ENV, now: () => (opts.now ?? NOW) * 1000 });
  return { store, region, realtime, fetched: f.fetched };
};
const board = (stopId: string, extra: Omit<Partial<Parameters<typeof stopBoard>[1]>, "stopId" | "now"> = {}, d = deps()) =>
  stopBoard(d, { stopId, now: NOW, ...extra });
/** The departure lines of a summary ("- …"). */
const lines = (b: StopBoardResult) => b.summary.split("\n").filter((l) => l.startsWith("- "));

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "transit-mcp-rider-"));
  await ingestRegion({ region, dataDir, offline: true, feedOverrides: { atm: FEED } });
  store = openCurrentStore(region.id, dataDir);
}, 120_000);

describe("1. 'parada 000276, ¿cuánto falta para el próximo bus en tiempo real?'", () => {
  it("000276 is AMB's own stop id: resolved exactly, with the TMB record of the same pole, and the other code-276 stop named", () => {
    const r = resolveStop(deps(), { query: "000276" });
    expect(r.status).toBe("resolved");
    const c = r.candidates[0]!;
    expect(c.matchedBy).toBe("stop-id");
    expect(c.operatorStops.map((o) => [o.stopId, o.operatorId, o.lines])).toEqual([
      ["AMB_000276", "amb", ["L46", "L77"]],
      ["TMB_2.276.691697", "tmb", ["78"]],
    ]);
    expect(r.summary).toContain("Centre Miquel Martí i Pol [AMB_000276 + TMB_2.276.691697, code 276]");
    expect(r.summary).toContain("Code 276 is also used by 1 other stop(s): Vallpineda - Passeig de Sant Didac [TCC_13746]");
    expect(r.suggestions.map((s) => s.stopId)).toEqual(["TCC_13746"]);
  });

  it("the board: every operator, time order, minutes first, a label on every line, live delay only where AMB predicted it", async () => {
    const b = await board("AMB_000276");
    expect(b.stop?.operatorStopIds).toEqual(["AMB_000276", "TMB_2.276.691697"]);
    expect(b.departures.map((r) => [r.tripId, r.dataStatus, r.minutes])).toEqual([
      ["TMB_78_1", "HORARIO", 14],
      ["AMB_L77_1", "EN TIEMPO REAL", 22],
      ["AMB_L77_2", "ESTIMACIÓN EN VIVO", 25],
      ["AMB_L46_1", "SIN DATOS EN TIEMPO REAL", 40],
    ]);
    expect(lines(b)).toEqual([
      "- 78 → Sant Joan Despí · 14 min (22:44) · SEGÚN HORARIO",
      "- L77 → Gavà Mar · 22 min (22:52) · EN TIEMPO REAL (29 min late)",
      "- L77 → Gavà Mar · 25 min (22:55) · ESTIMACIÓN EN VIVO (2 min late at an earlier stop)",
    ]);
    expect(b.summary.split("\n")[0]).toBe("Next departures at Centre Miquel Martí i Pol (as of 22:30):");
    // Why each line is not live, per line (L46 is not among the three shown, but has no live time at all),
    // never one status for the whole operator; then the age of the feed the live times come from.
    expect(b.summary).toContain("Not live: TMB 78 (live data not configured on this server); AMB L46 (trip not in the live feed).");
    expect(b.summary).toContain("Live feed: AMB 20 s old.");
    // Concise: no intro, no operator essay, no source list; short.
    expect(b.summary.length).toBeLessThan(600);
    expect(b.summary).not.toMatch(/Sources|publishes live updates|Live data not usable/);
  });
});

describe("1b. 'next bus' vs 'next bus in real time': what the rider asked, never a timetable time as the live answer", () => {
  const summaryLines = (b: StopBoardResult) => b.summary.split("\n");

  it("in real time: the next live prediction leads; the earlier timetable-only TMB 78 is named after it, not as the answer", async () => {
    const b = await board("AMB_000276", { prefer: "live" });
    expect(summaryLines(b).slice(0, 5)).toEqual([
      "Next departures at Centre Miquel Martí i Pol (as of 22:30):",
      "Next live: L77 → Gavà Mar · 22 min (22:52) · EN TIEMPO REAL (29 min late)",
      "Earlier, no live prediction: 78 → Sant Joan Despí · 14 min (22:44) · SEGÚN HORARIO.",
      "- L77 → Gavà Mar · 25 min (22:55) · ESTIMACIÓN EN VIVO (2 min late at an earlier stop)",
      "- L46 → Cornellà · 40 min (23:10) · SIN DATOS EN TIEMPO REAL",
    ]);
    expect(b.summary).not.toMatch(/more in the next/);
    expect(b.summary).toContain("Not live: TMB 78 (live data not configured on this server); AMB L46 (trip not in the live feed).");
    // Only the text changes: the structured rows keep their time order and labels.
    const plain = await board("AMB_000276");
    expect(b.departures).toEqual(plain.departures);
  });

  it("next bus (no preference): strict time order, the timetable-only TMB 78 first with its label, no 'Next live' line", async () => {
    const b = await board("AMB_000276");
    expect(summaryLines(b)[1]).toBe("- 78 → Sant Joan Despí · 14 min (22:44) · SEGÚN HORARIO");
    expect(b.summary).not.toMatch(/Next live|Earlier, no live|No live prediction/);
    const order = lines(b).map((l) => +/ · (\d+) min \(/.exec(l)![1]!);
    expect(order).toEqual([...order].sort((x, y) => x - y));
  });

  it("in real time, no live prediction at all: said first, then the timetable times with their own labels, nothing upgraded", async () => {
    for (const d of [deps({ header: NOW - 600 }), deps({ ambDown: true })]) {
      const b = await board("AMB_000276", { prefer: "live" }, d);
      expect(summaryLines(b)[1]).toBe("No live prediction here in the next 60 min: the times below are not live.");
      expect(summaryLines(b)[2]).toBe("- 78 → Sant Joan Despí · 14 min (22:44) · SEGÚN HORARIO");
      expect(b.summary).not.toMatch(/· EN TIEMPO REAL|ESTIMACIÓN|Next live|Earlier/);
      expect(lines(b).every((l) => / · (SEGÚN HORARIO|SIN DATOS EN TIEMPO REAL)$/.test(l))).toBe(true);
    }
    // A line with no live source: the same, for that line.
    const b = await board("AMB_000276", { prefer: "live", line: "78" });
    expect(summaryLines(b).slice(1, 3)).toEqual(["No live prediction for line 78 here in the next 60 min: the times below are not live.", "- 78 → Sant Joan Despí · 14 min (22:44) · SEGÚN HORARIO"]);
  });

  it("an estimate from an earlier stop is not a live prediction here: it never leads", async () => {
    const b = await board("AMB_000276", { prefer: "live", line: "L77", towards: "AMB_000900" });
    const live = b.departures.filter((r) => r.dataStatus === "EN TIEMPO REAL");
    const first = summaryLines(b)[1]!;
    if (live.length) expect(first).toMatch(/^Next live: .* · EN TIEMPO REAL/);
    else expect(first).toMatch(/^No live prediction/);
    expect(b.summary).not.toMatch(/^Next live: .*ESTIMACIÓN/m);
  });

  it("labels follow the rider's language: English on request, Spanish by default; structuredContent keeps the Spanish values", async () => {
    const en = await board("AMB_000276", { language: "en" });
    expect(lines(en)).toEqual([
      "- 78 → Sant Joan Despí · 14 min (22:44) · SCHEDULED",
      "- L77 → Gavà Mar · 22 min (22:52) · LIVE (29 min late)",
      "- L77 → Gavà Mar · 25 min (22:55) · LIVE ESTIMATE (2 min late at an earlier stop)",
    ]);
    expect(en.summary).not.toMatch(/EN TIEMPO REAL|ESTIMACIÓN|HORARIO|SIN DATOS/);
    expect(en.departures.map((r) => r.dataStatus)).toEqual(["HORARIO", "EN TIEMPO REAL", "ESTIMACIÓN EN VIVO", "SIN DATOS EN TIEMPO REAL"]);
    const enLive = await board("AMB_000276", { language: "en", prefer: "live" });
    expect(enLive.summary.split("\n").slice(1, 3)).toEqual([
      "Next live: L77 → Gavà Mar · 22 min (22:52) · LIVE (29 min late)",
      "Earlier, no live prediction: 78 → Sant Joan Despí · 14 min (22:44) · SCHEDULED.",
    ]);
    const stale = await board("AMB_000276", { language: "en" }, deps({ header: NOW - 600 }));
    expect(lines(stale)[1]).toBe("- L77 → Gavà Mar · 23 min (22:53) · NO LIVE DATA");
    expect(lines(await board("AMB_000276", { language: "en-GB" }))[0]).toMatch(/ · SCHEDULED$/);
    // No language, or one without a table: English phrases with the Spanish labels.
    expect(lines(await board("AMB_000276", { language: "fr" }))).toEqual(lines(await board("AMB_000276")));
  });

  it("Spanish and Catalan: the server writes the opening, the labels and the closing in that language", async () => {
    const es = await board("AMB_000276", { language: "es-ES" });
    expect(es.summary.split("\n")).toEqual([
      "Próximas salidas en Centre Miquel Martí i Pol (a las 22:30):",
      "- 78 → Sant Joan Despí · 14 min (22:44) · SEGÚN HORARIO",
      "- L77 → Gavà Mar · 22 min (22:52) · EN TIEMPO REAL (29 min de retraso)",
      "- L77 → Gavà Mar · 25 min (22:55) · ESTIMACIÓN EN VIVO (2 min de retraso en una parada anterior)",
      "(1 más en los próximos 60 min)",
      "Sin tiempo real: TMB 78 (tiempo real no configurado en este servidor); AMB L46 (el viaje no figura en los datos en tiempo real). Datos en tiempo real: AMB de hace 20 s. Avisos no consultados en tiempo real para TMB.",
    ]);
    const ca = await board("AMB_000276", { language: "ca", prefer: "live" });
    expect(ca.summary.split("\n")).toEqual([
      "Properes sortides a Centre Miquel Martí i Pol (a les 22:30):",
      "Pròxim en temps real: L77 → Gavà Mar · 22 min (22:52) · EN TEMPS REAL (29 min de retard)",
      "Abans, sense predicció en temps real: 78 → Sant Joan Despí · 14 min (22:44) · SEGONS HORARI.",
      "- L77 → Gavà Mar · 25 min (22:55) · ESTIMACIÓ EN DIRECTE (2 min de retard en una parada anterior)",
      "- L46 → Cornellà · 40 min (23:10) · SENSE DADES EN TEMPS REAL",
      "Sense temps real: TMB 78 (temps real no configurat en aquest servidor); AMB L46 (el viatge no consta a les dades en temps real). Dades en temps real: AMB de fa 20 s. Avisos no consultats en temps real per a TMB.",
    ]);
    const none = await board("AMB_000276", { language: "es", prefer: "live" }, deps({ ambDown: true }));
    expect(none.summary.split("\n")[1]).toBe("Sin predicción en tiempo real aquí en los próximos 60 min: las horas de abajo no son en tiempo real.");
    expect((await board("AMB_000286", { line: "25", language: "es" })).summary).toContain("La línea 25 no para aquí (líneas aquí: AMB N24; TMB 22, 24).");
    // Only the text: the structured rows are the same in every language.
    expect(es.departures).toEqual((await board("AMB_000276")).departures);
    expect(ca.departures.map((r) => r.dataStatus)).toEqual(["HORARIO", "EN TIEMPO REAL", "ESTIMACIÓN EN VIVO", "SIN DATOS EN TIEMPO REAL"]);
  });
});

describe("1c. rider format and asking again later", () => {
  it("one opening line with the time it is for, compact departure lines, one closing line; no ids or JSON", async () => {
    const b = await board("AMB_000276");
    const ls = b.summary.split("\n");
    expect(ls[0]).toBe("Next departures at Centre Miquel Martí i Pol (as of 22:30):");
    expect(ls.slice(1, 4).every((l) => /^- \S+ → .+ · (<1|\d+) min \(\d\d:\d\d\) · (EN TIEMPO REAL|ESTIMACIÓN EN VIVO|SEGÚN HORARIO|SIN DATOS EN TIEMPO REAL)( \(.*\))?$/.test(l))).toBe(true);
    expect(ls.slice(4)).toEqual([
      "(1 more in the next 60 min)",
      "Not live: TMB 78 (live data not configured on this server); AMB L46 (trip not in the live feed). Live feed: AMB 20 s old. Alerts not checked live for TMB.",
    ]);
    expect(b.summary).not.toMatch(/AMB_|TMB_|[{}]|timetable \d|none listed/);
  });

  it("the same question five minutes later is answered from a new call: new 'as of', minutes counted from then", async () => {
    const later = NOW + 300;
    const b = await stopBoard(deps({ now: later, header: later - 20 }), { stopId: "AMB_000276", now: later });
    expect(b.summary.split("\n")[0]).toBe("Next departures at Centre Miquel Martí i Pol (as of 22:35):");
    expect(lines(b)[0]).toBe("- 78 → Sant Joan Despí · 9 min (22:44) · SEGÚN HORARIO");
  });
});

describe("2. '¿Cuál es el próximo bus en la parada 000286?'", () => {
  it("000286 resolves to the pole with both operators; the board merges TMB 22/24 and AMB N24 in time order", async () => {
    const r = resolveStop(deps(), { query: "000286" });
    expect(r.status).toBe("resolved");
    expect(r.candidates[0]!.operatorStops.map((o) => `${o.stopId}:${o.lines.join(",")}`)).toEqual(["AMB_000286:N24", "TMB_2.286.693860:22,24"]);
    const b = await board("AMB_000286");
    expect(b.departures.map((r) => `${r.routeShortName} ${r.scheduledLocal} ${r.dataStatus}`)).toEqual([
      "22 22:37 HORARIO",
      "24 22:40 HORARIO",
      "N24 22:48 EN TIEMPO REAL",
      "24 22:58 HORARIO",
      "N24 23:08 SIN DATOS EN TIEMPO REAL",
    ]);
    // Three lines by default, plus nothing else: AMB is already among them.
    expect(lines(b)).toHaveLength(3);
    expect(b.summary).toContain("(2 more in the next 60 min)");
    expect(b.summary).toContain("Not live: TMB 22, 24 (live data not configured on this server).");
  });
});

describe("3. '¿Cuándo pasa el bus 24 en esta parada?' (24 is not N24)", () => {
  it("line 24 → only TMB 24; line N24 → only AMB N24", async () => {
    const b24 = await board("AMB_000286", { line: "24" });
    expect(b24.filter).toEqual({ line: "24", towards: null });
    expect(b24.departures.map((r) => `${r.operatorId} ${r.routeShortName} ${r.scheduledLocal}`)).toEqual(["tmb 24 22:40", "tmb 24 22:58"]);
    expect(b24.summary).not.toContain("N24");
    const bN = await board("AMB_000286", { line: "n24" });
    expect(bN.departures.map((r) => r.routeShortName)).toEqual(["N24", "N24"]);
  });

  it("a line that does not stop here is said so, with the lines that do; nothing similar is substituted", async () => {
    const b = await board("AMB_000286", { line: "25" });
    expect(b.departures).toEqual([]);
    expect(b.summary).toContain("Line 25 does not stop here (lines here: AMB N24; TMB 22, 24). Not substituted by a similar line.");
  });
});

describe("4. 'Plaça Espanya, FGC, ¿cuándo pasa el próximo tren para Cornellà?'", () => {
  it("towards keeps only trains that stop later at Cornellà, with their time there; FGC is HORARIO (live off on this server)", async () => {
    expect(resolveStop(deps(), { query: "Plaça Espanya", operatorId: "fgc" }).candidates[0]?.stopId).toBe("FGC_PE");
    const b = await board("FGC_PE", { towards: "Cornella" });
    expect(b.departures.map((r) => [r.tripId, r.via?.name, r.via?.scheduledLocal, r.dataStatus])).toEqual([
      ["FGC_L8_1", "Cornellà Riera", "23:00", "HORARIO"],
      ["FGC_S8_1", "Cornellà Riera", "23:15", "HORARIO"],
    ]);
    expect(lines(b)[0]).toBe("- L8 → Molí Nou - Ciutat Cooperativa (via Cornellà Riera 23:00) · 15 min (22:45) · SEGÚN HORARIO");
    // S8 ends at Cornellà Riera: its time there, without repeating the name.
    expect(lines(b)[1]).toBe("- S8 → Cornellà Riera (there 23:15) · 30 min (23:00) · SEGÚN HORARIO");
    expect(b.summary).toContain("Not live: FGC L8, S8 (live data switched off on this server).");
    expect(b.summary).not.toMatch(/EN TIEMPO REAL|ESTIMACIÓN/);
  });

  it("no train going there: said, not replaced by another destination", async () => {
    const b = await board("FGC_PE", { towards: "Terrassa" });
    expect(b.departures).toEqual([]);
    expect(b.summary).toContain("No departure stopping later at 'Terrassa' in the next 60 min.");
  });
});

describe("5. multi-operator pole: no operator dropped, one bus published twice listed once", () => {
  it("each operator's next departure is in the summary even beyond the first three", async () => {
    const b = await board("AMB_000286", { limit: 1 });
    expect(lines(b)).toEqual([
      "- 22 → Pl. Catalunya · 7 min (22:37) · SEGÚN HORARIO",
      "- N24 → La Barceloneta · 24 min (22:54) · EN TIEMPO REAL (6 min late)",
    ]);
  });

  it("GEN and Sagalés publish the same N62 at the same pole and minute: one row, the configured operator's", async () => {
    const b = await board("GEN_PF1");
    expect(b.departures.map((r) => [r.tripId, r.operatorId])).toEqual([["SAG_N62_1", "sagales"], ["GEN_N62_2", null]]);
    // Two operators run a line named N62 here: each line keeps its operator (elsewhere the line name alone).
    expect(lines(b)).toEqual(["- SAG_ N62 → Final de línia · 10 min (22:40) · SEGÚN HORARIO", "- Synthetic Generalitat bus N62 → Final de línia · 28 min (22:58) · SEGÚN HORARIO"]);
  });

  it("nearby lists a shared pole once, with both operators' lines", async () => {
    const n = (await nearby(deps(), { lat: 41.396421, lon: 2.155036, radiusM: 50, consent: true, now: NOW })) as NearbyResult;
    expect(n.stops.map((s) => [s.stopId, s.lines.map((l) => l.shortName).join(",")])).toEqual([["AMB_000286", "22,24,N24"]]);
  });
});

describe("6. stale feed: never presented as live", () => {
  it("an AMB snapshot 10 min old downgrades every AMB row to SIN DATOS EN TIEMPO REAL and says how old", async () => {
    const b = await board("AMB_000286", {}, deps({ header: NOW - 600 }));
    expect(b.departures.filter((r) => r.operatorId === "amb").map((r) => r.dataStatus)).toEqual(["SIN DATOS EN TIEMPO REAL", "SIN DATOS EN TIEMPO REAL"]);
    expect(b.departures.every((r) => r.liveTime === null)).toBe(true);
    expect(b.summary).not.toMatch(/EN TIEMPO REAL \(|ESTIMACIÓN/);
    expect(b.summary).toContain("AMB N24 (live feed too old: 600 s old)");
    expect(b.summary).not.toContain("Live feed:");
  });

  it("a fresh feed with an old update for the trip itself: that prediction is not used", async () => {
    const b = await board("AMB_000286", { line: "N24" }, deps({ tripTimestamp: NOW - 900 }));
    expect(b.departures[0]).toMatchObject({ tripId: "AMB_N24_1", status: "scheduled-only", reasonCode: "trip-update-stale", dataStatus: "SIN DATOS EN TIEMPO REAL", liveTime: null });
  });
});

describe("7. invalid or ambiguous stop id: never guessed", () => {
  it("n000276 is not an id or code: not-found, the digit matches offered and marked as not assumed", () => {
    const r = resolveStop(deps(), { query: "n000276" });
    expect(r.status).toBe("not-found");
    expect(r.candidates).toEqual([]);
    expect(r.suggestions.map((s) => s.stopId)).toEqual(["AMB_000276", "TCC_13746"]);
    expect(r.summary).toMatch(/^'n000276' is not a stop id or code\. .*not assumed: confirm with the rider/);
  });

  it("276 is a code at two different places: ambiguous, the shared pole counted once", () => {
    const r = resolveStop(deps(), { query: "276" });
    expect(r.status).toBe("ambiguous");
    expect(r.candidates.map((c) => c.operatorStops.map((o) => o.stopId).join("+"))).toEqual(["AMB_000276+TMB_2.276.691697", "TCC_13746"]);
    expect(r.summary).toContain("Stop code 276 exists at 2 different stops");
    expect(r.summary).toContain("Ask the rider which one");
  });

  it("a zero-padded code that is not an operator id still finds the code (0286 → 286), ambiguous", () => {
    expect(resolveStop(deps(), { query: "0286" }).candidates.map((c) => c.stopId)).toEqual(["AMB_000286", "CAS_13198"]);
  });

  it("an unknown stop id on the board is refused, not substituted", async () => {
    const b = await board("AMB_000999");
    expect(b.status).toBe("not-found");
    expect(b.summary).toContain("Unknown stop id 'AMB_000999'. Use resolve_stop first");
  });
});

describe("8. no live data", () => {
  it("an operator without a live source is HORARIO; an AMB feed that fails is SIN DATOS EN TIEMPO REAL", async () => {
    const tcc = await board("TCC_13746");
    expect(tcc.departures.map((r) => r.dataStatus)).toEqual(["HORARIO"]);
    expect(tcc.summary).toContain("Not live: Synthetic TCC SL1 (no live source).");
    const down = await board("AMB_000286", { line: "N24" }, deps({ ambDown: true }));
    expect(down.departures.map((r) => r.dataStatus)).toEqual(["SIN DATOS EN TIEMPO REAL", "SIN DATOS EN TIEMPO REAL"]);
    expect(down.summary).toContain("Not live: AMB N24 (live feed unavailable).");
  });

  it("FGC (disabled) and TMB (no key) are never fetched", async () => {
    const d = deps();
    await board("AMB_000286", {}, d);
    await board("FGC_PE", {}, d);
    expect(d.fetched.every((u) => u.includes("ambmobilitat.cat"))).toBe(true);
  });
});

describe("stop identity: one physical stop, never two merged by mistake", () => {
  // Each candidate's stop ids, sorted (store order is not meaningful here).
  const poles = (q: string) =>
    resolveStop(deps(), { query: q })
      .candidates.map((c) => c.operatorStops.map((o) => o.stopId).sort().join("+"))
      .sort();

  it("the same code at two stops 20 m apart with unrelated names: two stops, the rider is asked", async () => {
    const r = resolveStop(deps(), { query: "950" });
    expect(r.status).toBe("ambiguous");
    expect(poles("950")).toEqual(["GEN_PF9500", "SAB_9500"]);
    expect((await board("SAB_9500")).stop?.platformIds).toEqual(["SAB_9500"]);
  });

  it("the same code and name 25 m apart: one stop published twice", () => {
    expect(resolveStop(deps(), { query: "960" }).status).toBe("resolved");
    expect(poles("960")).toEqual(["GEN_PF9600+SAB_9600"]);
  });

  it("different codes 2 m apart stay different stops", () => {
    expect(poles("970")).toEqual(["SAB_9700"]);
    expect(poles("971")).toEqual(["GEN_PF9700"]);
  });

  it("a platform is never merged with a bus stop that uses its code", async () => {
    expect(poles("7001")).toEqual(["FGC_PE", "TMB_2.7001.1"]);
    expect((await board("TMB_2.7001.1")).stop?.platformIds).toEqual(["TMB_2.7001.1"]);
  });

  it("codes equal up to leading zeros at different places: asked both ways, never picked", () => {
    expect(resolveStop(deps(), { query: "0370" }).status).toBe("ambiguous");
    expect(poles("0370")).toEqual(["AMB_000370+TMB_2.370.1", "SSI_15746"]);
    expect(resolveStop(deps(), { query: "370" }).status).toBe("ambiguous");
    expect(poles("370")).toEqual(["AMB_000370+TMB_2.370.1", "SSI_15746"]);
    // The exact operator id resolves, and the padded code elsewhere is named for the rider to check.
    const r = resolveStop(deps(), { query: "000370" });
    expect(r.status).toBe("resolved");
    expect(r.summary).toContain("Code 370 is also used by 1 other stop(s): Sant Josep - Claverol [SSI_15746]");
  });

  it("a bare id that two operators use is ambiguous", () => {
    const r = resolveStop(deps(), { query: "001500" });
    expect(r.status).toBe("ambiguous");
    expect(r.candidates.map((c) => c.stopId).sort()).toEqual(["AMB_001500", "SAG_001500"]);
    expect(r.summary).toContain("'001500' is the stop id of 2 different stops; not picking one.");
  });
});

describe("through the MCP server: the new optional inputs reach the board", () => {
  it("stop_board line and towards are applied, not silently dropped", async () => {
    const f = feeds();
    // Credits only for the one static feed this store has (the region validator checks them).
    const mcpRegion = { ...region, attribution: (region.attribution ?? []).filter((x) => x.staticFeedIds.length === 0 || x.staticFeedIds.includes("atm")) };
    const ctx = new AppContext({ region: mcpRegion, dataDir, now: () => NOW * 1000, realtime: { fetch: f.fetch, env: PROD_ENV } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    const r = await client.callTool({ name: "stop_board", arguments: { stop_id: "AMB_000286", line: "24" } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped structured tool output
    const s = r.structuredContent as any;
    expect(s.departures.map((x: { routeShortName: string }) => x.routeShortName)).toEqual(["24", "24"]);
    const t = await client.callTool({ name: "stop_board", arguments: { stop_id: "FGC_PE", towards: "Cornellà" } });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped structured tool output
    expect((t.structuredContent as any).departures.map((x: { tripId: string }) => x.tripId)).toEqual(["FGC_L8_1", "FGC_S8_1"]);
    await client.close();
  });

  const mcp = async () => {
    const f = feeds();
    const mcpRegion = { ...region, attribution: (region.attribution ?? []).filter((x) => x.staticFeedIds.length === 0 || x.staticFeedIds.includes("atm")) };
    const ctx = new AppContext({ region: mcpRegion, dataDir, now: () => NOW * 1000, realtime: { fetch: f.fetch, env: PROD_ENV } });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createServer(ctx).connect(a);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(b);
    return client;
  };
  const textOf = (r: Awaited<ReturnType<Client["callTool"]>>) => (r.content as Array<{ type: string; text: string }>)[0]!.text;

  it("the text Claude reads is brief: the summary, then one 'Sources:' line and no JSON; every field stays in structuredContent", async () => {
    const client = await mcp();
    for (const [name, args] of [
      ["stop_board", { stop_id: "AMB_000276" }],
      ["resolve_stop", { query: "000276" }],
    ] as const) {
      const brief = await client.callTool({ name, arguments: args });
      const full = await client.callTool({ name, arguments: { ...args, detail: "full" } });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped structured tool output
      const s = brief.structuredContent as any;
      // The data is the same; only the text differs (perOperator order follows feed cache state).
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped structured tool output
      const f = full.structuredContent as any;
      for (const k of ["summary", "status", "stop", "departures", "alerts", "candidates", "suggestions", "attribution"]) expect(f[k]).toEqual(s[k]);
      // The summary once, then the publishers' credit lines (their terms require them with the data); nothing else.
      expect(textOf(brief)).toBe(`${s.summary}\n\nSources: ${s.attribution.map((c: { text: string }) => c.text).join(" ")}`);
      expect(s.attribution.length).toBeGreaterThan(0);
      expect(textOf(brief)).not.toMatch(/[{}]|"stopId"|structuredContent/);
      // Resolving names the stop ids (they are the answer); the board does not repeat them.
      if (name === "stop_board") expect(textOf(brief)).not.toMatch(/AMB_000276|TMB_2\./);
      expect(textOf(brief).length).toBeLessThan(textOf(full).length);
      if (name === "stop_board") expect(textOf(brief).length).toBeLessThan(1100);
      // detail "full" restores the previous text: every field as JSON.
      const { summary: _s, ...rest } = f;
      expect(JSON.parse(textOf(full).split("\n\n")[1]!)).toEqual(rest);
    }
    const b = await client.callTool({ name: "stop_board", arguments: { stop_id: "AMB_000276" } });
    expect(textOf(b).split("\n").slice(0, 2)).toEqual([
      "Next departures at Centre Miquel Martí i Pol (as of 22:30):",
      "- 78 → Sant Joan Despí · 14 min (22:44) · SEGÚN HORARIO",
    ]);
    // "How long until the next bus in real time?" in English: the live answer is the first thing Claude reads.
    const live = await client.callTool({ name: "stop_board", arguments: { stop_id: "AMB_000276", prefer: "live", language: "en" } });
    expect(textOf(live).split("\n").slice(1, 3)).toEqual([
      "Next live: L77 → Gavà Mar · 22 min (22:52) · LIVE (29 min late)",
      "Earlier, no live prediction: 78 → Sant Joan Despí · 14 min (22:44) · SCHEDULED.",
    ]);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped structured tool output
    expect((live.structuredContent as any).departures.map((r: { dataStatus: string }) => r.dataStatus)).toEqual(["HORARIO", "EN TIEMPO REAL", "ESTIMACIÓN EN VIVO", "SIN DATOS EN TIEMPO REAL"]);
    // The closing credits line follows the language too; the credit texts are the publishers' own wording.
    expect(textOf(live)).toMatch(/\n\nSources: Fuente de los datos: MITRAMS/);
    for (const [language, label] of [["es", "Fuentes"], ["ca-ES", "Fonts"]] as const) {
      const t = textOf(await client.callTool({ name: "stop_board", arguments: { stop_id: "AMB_000276", language } }));
      expect(t).toMatch(new RegExp(`\\n\\n${label}: Fuente de los datos: MITRAMS`));
      expect(t).not.toMatch(/Sources:/);
    }
    await client.close();
  });

  it("tool list and input schemas only gained optional inputs", async () => {
    const client = await mcp();
    const tools = Object.fromEntries((await client.listTools()).tools.map((t) => [t.name, t.inputSchema as { properties: Record<string, unknown>; required?: string[] }]));
    expect(Object.keys(tools).sort()).toEqual(
      ["check_journey_disruptions", "coverage_report", "fare_quote", "lines_at_stop", "nearby", "plan_journey", "recommend_fare_title", "resolve_stop", "service_alerts", "stop_board", "transport_card"].sort(),
    );
    expect(Object.keys(tools.stop_board!.properties).sort()).toEqual(["detail", "language", "limit", "line", "prefer", "stop_id", "towards", "window_minutes"]);
    expect(tools.stop_board!.required).toEqual(["stop_id"]);
    expect(Object.keys(tools.resolve_stop!.properties).sort()).toEqual(["detail", "operator_id", "query"]);
    expect(tools.resolve_stop!.required).toEqual(["query"]);
    await client.close();
  });
});
