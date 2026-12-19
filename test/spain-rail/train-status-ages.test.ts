/**
 * train_status reuses its train list for up to 10 s while the live feeds are unchanged (CPU). The ages it reports must
 * still be those of the call: recorded spain-rail snapshots, clock moved between two calls.
 */
import { describe, expect, it } from "vitest";
import { RealtimeService } from "../../src/realtime/service.js";
import { spainRail } from "../../src/regions/spain-rail.js";
import { TrainService } from "../../src/trains/service.js";
import { buildSpainRailStore, snapshotFetch, SPAIN_RAIL_FETCHED_AT } from "../helpers/spain-rail-fixture.js";

describe("train_status ages when the train list is reused", () => {
  it("a second call 6 s later reports feed ages and position ages 6 s older, and its snapshots as cached", async () => {
    const { store } = await buildSpainRailStore();
    const clock = { ms: SPAIN_RAIL_FETCHED_AT };
    const f = snapshotFetch();
    const realtime = new RealtimeService(spainRail, store, { fetch: f.fetch, env: {}, now: () => clock.ms });
    const svc = new TrainService(spainRail, store, realtime, () => clock.ms);

    const a = await svc.status({ limit: 100 });
    clock.ms += 6_000;
    const b = await svc.status({ limit: 100 });
    expect(f.calls.length).toBe(new Set(f.calls).size); // the second call downloaded nothing: same snapshots, reused list

    const prov = (r: typeof a) => r.feeds.flatMap((x) => x.provenance).map((p) => [p.feedId, p.ageSeconds, p.fromCache]);
    expect(prov(a).length).toBeGreaterThan(0);
    expect(prov(b)).toEqual(prov(a).map(([id, age]) => [id, (age as number) + 6, true]));

    const ages = (r: typeof a) => new Map(r.trains.filter((t) => t.position?.ageSeconds != null).map((t) => [`${t.trainNumber}|${t.serviceDate}`, t.position!.ageSeconds!]));
    const before = ages(a);
    expect(before.size).toBeGreaterThan(0);
    for (const [k, age] of ages(b)) expect([k, age]).toEqual([k, before.get(k)! + 6]);
    expect(b.feedAgeSeconds).toBe(a.feedAgeSeconds! + 6);
  });
});
