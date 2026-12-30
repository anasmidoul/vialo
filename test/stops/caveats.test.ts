/**
 * Answer-level caveats that must reach the TEXT (summary), not only structured fields:
 * expired timetables, alerts from non-current snapshots, and replayed real-time data.
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { RegionConfig } from "../../src/config/types.js";
import { ALERT_QUOTE_MAX_CHARS, quoteAlert } from "../../src/realtime/alert-text.js";
import { alertsSummary } from "../../src/stops/alerts.js";
import { alertsNear, linesAtStop, nearby, stopBoard, type AlertsResult, type NearbyResult, type StopAlert } from "../../src/stops/index.js";
import type { StaticStore } from "../../src/store/types.js";
import { buildRenfeFixtureStore } from "../helpers/store-fixture.js";
import { makeDeps, NOW, sliceRegion } from "./helpers.js";

let store: StaticStore;
beforeAll(async () => {
  store = (await buildRenfeFixtureStore()).store;
}, 120_000);

const PDG = { lat: 41.3917, lon: 2.1649 };
// 2027-01-10: the slice's Renfe timetable (ends 2026-12-11) has expired.
const LATER = NOW + 30 * 86_400;

describe("expired static timetable is never reported as 'no departures' alone", () => {
  it("lines_at_stop and nearby carry the note too", async () => {
    const l = linesAtStop(makeDeps(store, { now: LATER }), { stopId: "ROD_71802", now: LATER });
    expect(l.notes[0]).toContain("Rodalies de Catalunya (Renfe) (ends 2026-12-11)");
    expect(l.summary).toContain("timetable has expired");
    const n = (await nearby(makeDeps(store, { now: LATER }), { lat: 41.387, lon: 2.17, consent: true, now: LATER })) as NearbyResult;
    expect(n.notes[0]).toContain("Rodalies de Catalunya (Renfe)");
    expect(n.notes[0]).not.toContain("Transports Metropolitans");
    expect(n.summary).toContain("timetable has expired");
  });
});

describe("alerts from a non-live alert snapshot are not presented as current", () => {
  it.each([
    ["clock skew (feed ahead of the clock)", NOW - 600],
    ["stale alert feed", NOW + 3600],
  ])("%s", async (_label, now) => {
    const b = await stopBoard(makeDeps(store, { now }), { stopId: "ROD_71802", now });
    expect(b.alerts.length).toBeGreaterThan(0);
    expect(b.alerts.every((a) => a.snapshotCoverage !== "live")).toBe(true);
    expect(b.summary).not.toContain("alert(s) affect this stop");
    expect(b.summary).toMatch(/\d+ alert\(s\) from a snapshot that is not current \(not verified\), e\.g\. "/);
  });

  it("alertsNear says '(snapshot not reliable as current)' for a stale alert feed", async () => {
    const r = (await alertsNear(makeDeps(store, { now: NOW + 3600 }), { ...PDG, consent: true, now: NOW + 3600 })) as AlertsResult;
    const renfe = r.operators.find((o) => o.operatorId === "renfe-rodalies")!;
    expect(renfe.coverage).toBe("scheduled-only");
    expect(renfe.alerts.length).toBeGreaterThan(0);
    expect(r.summary).toContain("Rodalies de Catalunya (Renfe): 3 alert(s) (snapshot not reliable as current)");
  });

  it("a non-live snapshot with no matching alert says 'none matched', never 'no current alert'", () => {
    const op = { operatorId: "tmb", name: "TMB", coverage: "scheduled-only" as const, reason: "low-resolution-rate", detail: "", provenance: null, alerts: [], feedId: "tmb-alerts-bus", unlocatedAlerts: [] };
    const s = alertsSummary(sliceRegion, "Disruptions:", [op], NOW);
    expect(s).toContain("TMB: no alert matched these stops or lines (snapshot not reliable as current).");
    expect(s).not.toContain("no current alert");
    expect(alertsSummary(sliceRegion, "Disruptions:", [{ ...op, coverage: "live" as const, reason: null }], NOW)).toContain("TMB: no current alert.");
  });

  it("with a live alert snapshot the alerts ARE presented as current", async () => {
    const b = await stopBoard(makeDeps(store), { stopId: "ROD_71802", now: NOW });
    expect(b.summary).toContain("alert(s) affect this stop or its lines");
    expect(b.summary).not.toContain("not reliable as current");
  });
});

describe("replayed real-time data is labelled in the text", () => {
  const replayRegion: RegionConfig = { ...sliceRegion, realtimeFeeds: sliceRegion.realtimeFeeds.map((f) => ({ ...f, replayActive: true })) };
  const LABEL = "[REPLAY of recorded snapshot — not current data]";

  it("stop_board, nearby and alerts summaries carry the REPLAY label", async () => {
    const d = makeDeps(store, { region: replayRegion });
    const b = await stopBoard(d, { stopId: "ROD_71802", now: NOW });
    // A time from the arrival prediction is still the operator's live time: labelled live; the detail stays in the row.
    expect(b.departures.some((r) => r.reasonCode === "arrival-prediction-applied" && r.dataStatus === "EN TIEMPO REAL")).toBe(true);
    expect(b.summary).toMatch(/ · \d+ min \(\d\d:\d\d\) · EN TIEMPO REAL/);
    expect(b.summary).toMatch(/Live feed: Renfe [^\n]*\[REPLAY of recorded snapshot — not current data\]/);
    expect(b.summary).toContain(`alert(s) affect this stop or its lines ${LABEL}`);
    const n = (await nearby(d, { lat: 41.387, lon: 2.17, consent: true, now: NOW })) as NearbyResult;
    expect(n.summary).toContain(LABEL);
    const a = (await alertsNear(d, { ...PDG, consent: true, now: NOW })) as AlertsResult;
    expect(a.summary).toContain(`Rodalies de Catalunya (Renfe): 3 alert(s) ${LABEL}`);
  });

  it("not in normal (online) mode", async () => {
    const b = await stopBoard(makeDeps(store), { stopId: "ROD_71802", now: NOW });
    expect(b.summary).not.toContain("REPLAY");
  });
});

describe("alert descriptions reach stop_board and service_alerts text", () => {
  it("quotes header — description once, never a repeat, and marks a shortened quote outside the quotes", () => {
    expect(quoteAlert("Línia R2 tallada", "Línia R2 tallada. Servei alternatiu\n per carretera.")).toBe('"Línia R2 tallada — Servei alternatiu per carretera."');
    expect(quoteAlert("Andén cerrado.", "  andén   CERRADO ")).toBe('"Andén cerrado."');
    expect(quoteAlert(null, "Sin servicio entre A y B.")).toBe('"Sin servicio entre A y B."');
    expect(quoteAlert("Obras", null)).toBe('"Obras"');
    const long = quoteAlert("Obras", "palabra ".repeat(80));
    expect(long).toMatch(/^"Obras — (palabra )+palabra…" \[shortened here: 647 characters in full in the alert's header and description fields\]$/);
    expect(long.indexOf("…")).toBeLessThanOrEqual(ALERT_QUOTE_MAX_CHARS + 1);
  });

  it("service_alerts summary shows the description, not only the header", () => {
    const alert: StopAlert = {
      operatorId: "tmb", alertId: "a1", header: "Línia R2 tallada", description: "Servei alternatiu per carretera entre Sant Andreu i Mollet.",
      language: "ca", url: null, cause: null, effect: null, causeEffectNote: null, activePeriods: [], activeNow: true, matchedBy: ["route:x"],
      mergedCount: 1, snapshotCoverage: "live", tripSpecific: false, serviceDates: [],
    };
    const op = { operatorId: "tmb", name: "TMB", coverage: "live" as const, reason: null, detail: "", provenance: null, alerts: [alert], feedId: "f", unlocatedAlerts: [] };
    expect(alertsSummary(sliceRegion, "Disruptions:", [op], NOW)).toContain('TMB: 1 alert(s), e.g. "Línia R2 tallada — Servei alternatiu per carretera entre Sant Andreu i Mollet."');
  });

  it("stop_board quotes a real Renfe description-only alert (314 characters) shortened, saying so; alerts[] and service_alerts keep it whole", async () => {
    const tail = "con servicios directos y con parada en las estaciones intermedias.";
    const b = await stopBoard(makeDeps(store), { stopId: "ROD_71802", now: NOW });
    const d = b.alerts[0]!.description!;
    expect(b.alerts[0]!.header).toBeNull();
    expect(d.length).toBe(314);
    expect(d.endsWith(tail)).toBe(true);
    expect(b.summary).not.toContain(tail);
    expect(b.summary).toMatch(/"Por las obras de Adif[^"]{140,200}…" \(shortened; full text available\)/);
    const es = await stopBoard(makeDeps(store), { stopId: "ROD_71802", now: NOW, language: "es" });
    expect(es.summary).toContain("…\" (resumido; texto completo disponible)");
    expect(es.alerts).toEqual(b.alerts);
    const r = (await alertsNear(makeDeps(store), { ...PDG, consent: true, now: NOW })) as AlertsResult;
    expect(r.summary).toContain(tail);
    expect(r.summary).not.toContain("shortened here");
  });
});
