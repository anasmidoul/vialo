/** /health timetable warnings: a feed ending within 7 days is a warning; status and HTTP code stay as they were. */
import { describe, expect, it } from "vitest";
import type { ToolContext } from "../../src/mcp/context.js";
import { health, TIMETABLE_WARNING_DAYS } from "../../src/remote/health.js";

const NOW = Date.parse("2027-01-08T10:00:00Z"); // 11:00 in Madrid
const ctxWith = (lastDates: Record<string, string>) =>
  ({
    region: { id: "catalonia", timezone: "Europe/Madrid" },
    now: () => NOW,
    get: () => ({
      store: {
        provenance: () => ({ storeVersion: "v", ingestedAt: new Date(NOW - 3_600_000).toISOString(), feeds: Object.keys(lastDates).map((feedId) => ({ feedId, sourceLastModified: null })) }),
        feedServiceRanges: () => Object.entries(lastDates).map(([feedId, lastServiceDate]) => ({ feedId, lastServiceDate })),
      },
    }),
  }) as unknown as ToolContext;
const run = (lastDates: Record<string, string>) => health({ ctx: ctxWith(lastDates), realtimeMode: "online", refresh: null, sessions: { active: 0, max: 1 }, storeMaxAgeHours: 48 });

describe("health: timetable warnings", () => {
  it("warns 7 days ahead without changing the status; days left on every feed", () => {
    expect(TIMETABLE_WARNING_DAYS).toBe(7);
    const h = run({ "renfe-cercanias": "20270115", atm: "20281231" });
    expect(h.status).toBe("ok");
    expect(h.problems).toEqual([]);
    expect(h.warnings).toEqual(["timetable of feed 'renfe-cercanias' ends on 20270115 (7 day(s) left)"]);
    const feeds = h.store.available ? h.store.feeds : [];
    expect(feeds.map((f) => [f.feedId, f.daysLeft])).toEqual([["renfe-cercanias", 7], ["atm", 723]]);
  });

  it("8 days ahead: no warning; ending today: a warning (0 days left), not yet a problem; past: a problem only", () => {
    expect(run({ r: "20270116" }).warnings).toEqual([]);
    expect(run({ r: "20270108" })).toMatchObject({ status: "ok", warnings: ["timetable of feed 'r' ends on 20270108 (0 day(s) left)"] });
    expect(run({ r: "20270107" })).toMatchObject({ status: "degraded", warnings: [], problems: ["timetable of feed 'r' ended on 20270107"] });
  });

  it("a feed with no known service range has daysLeft null and no warning", () => {
    const h = health({ ctx: { ...ctxWith({}), get: () => ({ store: { provenance: () => ({ storeVersion: "v", ingestedAt: new Date(NOW).toISOString(), feeds: [{ feedId: "f", sourceLastModified: null }] }) } }) } as unknown as ToolContext, realtimeMode: "online", refresh: null, sessions: { active: 0, max: 1 }, storeMaxAgeHours: 48 });
    expect(h.warnings).toEqual([]);
    expect(h.store.available && h.store.feeds[0]!.daysLeft).toBeNull();
  });
});
