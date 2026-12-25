/**
 * Answer text words a "no live data" reason as the board does; the code stays in structuredContent.
 * Found on 2026-12-16: service_alerts at Sagalés stop SAG_2314 said "no alert feed available
 * (operator-has-no-realtime)".
 */
import { describe, expect, it } from "vitest";
import { catalonia } from "../../src/regions/catalonia.js";
import { alertsSummary } from "../../src/stops/alerts.js";
import { boardPhrases, reasonText } from "../../src/stops/phrases.js";

const noFeed = (reason: string) => ({
  operatorId: "sagales",
  name: "Sagalés buses (SAG_)",
  coverage: "no-data" as const,
  reason,
  detail: "",
  provenance: null,
  alerts: [],
  unlocatedAlerts: [],
  feedId: "",
});

describe("readable no-realtime reasons", () => {
  it("service_alerts: an operator without an alert feed (the Sagalés case)", () => {
    const text = alertsSummary(catalonia, "Alerts for Roca Grossa:", [noFeed("operator-has-no-realtime")], 0);
    expect(text).toContain('Sagalés buses (SAG_): no alert feed available (no live source) — unknown, not "no disruption".');
    expect(text).not.toContain("operator-has-no-realtime");
  });

  it("live data switched off on the server (FGC in production) reads as such", () => {
    expect(alertsSummary(catalonia, "Alerts:", [noFeed("disabled-on-server")], 0)).toContain("(live data switched off on this server)");
  });

  it("a code with no wording falls back to plain words, never the code", () => {
    expect(reasonText("some-future-code")).toBe(boardPhrases(undefined).noLiveData);
    expect(reasonText(null)).toBe(boardPhrases(undefined).noLiveData);
  });

  it.each(["en", "es", "ca"])("every code the board words is worded in %s", (lang) => {
    const P = boardPhrases(lang);
    for (const code of Object.keys(boardPhrases("en").why)) expect(Object.hasOwn(P.why, code), `${lang} ${code}`).toBe(true);
  });
});
