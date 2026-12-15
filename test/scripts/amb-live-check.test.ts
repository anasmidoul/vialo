import { describe, expect, it } from "vitest";
import { assessBoard, inServiceHours, MAX_AGE_S } from "../../scripts/amb-live-check.js";

// Synthetic stop_board answers (structuredContent), shaped like src/stops/types.ts StopBoardResult.
const board = (feed: { coverage: string; reason: string | null }, counts: Record<string, number>, ageSeconds: number | null = 40) => ({
  status: "ok",
  stop: { name: "Hub" },
  perOperator: [{ operatorId: "amb", counts, feeds: [{ feedId: "amb-trip-updates", detail: "d", ...feed }, { feedId: "amb-alerts", coverage: "scheduled-only", reason: "stale-feed", detail: "d" }] }],
  realtimeProvenance: ageSeconds === null ? [] : [{ feedId: "amb-trip-updates", ageSeconds, feedTimestamp: "t", fetchedAt: "t", fromCache: false }],
});
const live = { coverage: "live", reason: null };

describe("amb-live-check", () => {
  it("service hours are 07:00–21:00 Madrid time in winter and summer", () => {
    expect(inServiceHours(new Date("2026-12-15T05:59:00Z"))).toBe(false); // 06:59 CET
    expect(inServiceHours(new Date("2026-12-15T06:00:00Z"))).toBe(true); // 07:00 CET
    expect(inServiceHours(new Date("2026-12-15T19:59:00Z"))).toBe(true); // 20:59 CET
    expect(inServiceHours(new Date("2026-12-15T20:00:00Z"))).toBe(false); // 21:00 CET
    expect(inServiceHours(new Date("2026-07-01T04:59:00Z"))).toBe(false); // 06:59 CEST
    expect(inServiceHours(new Date("2026-07-01T18:59:00Z"))).toBe(true); // 20:59 CEST
    expect(inServiceHours(new Date("2026-07-01T19:00:00Z"))).toBe(false); // 21:00 CEST
  });

  it("passes on a live feed with a live row; an unrelated stale alerts feed does not matter", () => {
    expect(assessBoard("S", board(live, { live: 1, "scheduled-only": 4 })).verdict).toBe("ok");
    expect(assessBoard("S", board(live, { "live-propagated": 2 })).verdict).toBe("ok");
  });

  it("moves to the next hub when the feed is live but this hub has no live row", () => {
    expect(assessBoard("S", board(live, { "scheduled-only": 3 }))).toMatchObject({ verdict: "next", feedLive: true });
    expect(assessBoard("S", { status: "not-found" })).toMatchObject({ verdict: "next" });
  });

  it("names the failed signal", () => {
    const sig = (b: ReturnType<typeof board>) => assessBoard("S", b).signal;
    expect(sig(board({ coverage: "no-data", reason: "disabled-on-server" }, {}, null))).toBe("AMB disabled");
    expect(sig(board({ coverage: "scheduled-only", reason: "stale-feed" }, { "scheduled-only": 3 }, 900))).toBe("AMB feed stale");
    expect(sig(board(live, { live: 3 }, MAX_AGE_S + 1))).toBe("AMB feed stale");
    expect(sig(board({ coverage: "no-data", reason: "fetch-failed" }, {}, null))).toBe("AMB feed fetch failed");
    expect(sig(board({ coverage: "scheduled-only", reason: "low-resolution-rate" }, {}))).toBe("AMB feed not live");
  });
});
