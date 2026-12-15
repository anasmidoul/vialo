import { afterEach, describe, expect, it, vi } from "vitest";
import { assessBoard, inServiceHours, MAX_AGE_S, run } from "../../scripts/amb-live-check.js";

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

  describe("one retry, only when the endpoint could not be reached", () => {
    const NOON = new Date("2026-12-15T11:00:00Z");
    const answer = () =>
      new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { structuredContent: board(live, { live: 2 }) } }), { headers: { "content-type": "application/json" } });
    const check = async (...replies: Array<() => Response | Promise<never>>) => {
      const fetch = vi.fn();
      for (const r of replies) fetch.mockImplementationOnce(async () => r());
      vi.stubGlobal("fetch", fetch);
      vi.useFakeTimers({ toFake: ["setTimeout"] });
      const log: string[] = [];
      const done = run("https://example.test/mcp", ["S"], NOON, (l) => log.push(l));
      await vi.runAllTimersAsync();
      return { outcome: await done, calls: fetch.mock.calls.length, log };
    };
    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it("a network error, then an answer: ok after one retry", async () => {
      const r = await check(() => Promise.reject(new TypeError("fetch failed")), answer);
      expect(r).toMatchObject({ outcome: { verdict: "ok" }, calls: 2 });
      expect(r.log[0]).toMatch(/fetch failed; retrying once in 10 s/);
    });

    it("a gateway error twice: fails after exactly one retry", async () => {
      const r = await check(() => new Response("bad gateway", { status: 502 }), () => new Response("bad gateway", { status: 502 }));
      expect(r).toMatchObject({ outcome: { verdict: "fail", signal: "endpoint" }, calls: 2 });
      expect(r.outcome.message).toMatch(/HTTP 502.*\(after one retry\)/);
    });

    it("a 403 (firewall or protection) is an answer: no retry", async () => {
      const r = await check(() => new Response("forbidden", { status: 403 }));
      expect(r).toMatchObject({ outcome: { verdict: "fail", signal: "endpoint" }, calls: 1 });
    });

    it("a healthy check makes one request", async () => {
      expect(await check(answer)).toMatchObject({ outcome: { verdict: "ok" }, calls: 1 });
    });

    it("outside service hours: skipped without a request, unless the hours check is off (manual run)", async () => {
      vi.stubGlobal("fetch", vi.fn(async () => answer()));
      const night = new Date("2026-12-15T02:00:00Z");
      expect((await run("https://example.test/mcp", ["S"], night, () => {})).message).toMatch(/^skipped: outside service hours/);
      expect(fetch).not.toHaveBeenCalled();
      expect(await run("https://example.test/mcp", ["S"], night, () => {}, false)).toMatchObject({ verdict: "ok" });
      expect(fetch).toHaveBeenCalledTimes(1);
    });
  });
});
