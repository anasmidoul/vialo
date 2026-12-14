import { describe, expect, it } from "vitest";
import { RequestContext } from "../../src/stops/context.js";
import type { StopsDeps } from "../../src/stops/types.js";

const op = (name: string, coverage: "live" | "scheduled-only" | "no-data", reason: string | null = null) =>
  ({ operatorId: name, name, coverage, reason, detail: "", feeds: [], counts: {} }) as never;
const ctx = new RequestContext({ store: { provenance: () => ({}) } as never, realtime: {} as never, region: {} as never } as StopsDeps);

describe("overall coverage is conservative", () => {
  it("is scheduled-only when any operator with content is scheduled-only", async () => {
    const c = await ctx.coverages([op("Rodalies", "live"), op("TMB", "scheduled-only")]);
    expect(c.coverage).toBe("scheduled-only");
    expect(c.coverageNote).toMatch(/Mixed coverage/);
  });
  it("is live only when EVERY operator is live (M5 of the review: an operator with no data makes the whole answer not live)", async () => {
    const mixed = await ctx.coverages([op("Rodalies", "live"), op("FGC", "live"), op("TRAM", "no-data")]);
    expect(mixed.coverage).toBe("scheduled-only");
    expect(mixed.coverageReason).toBe("partial-live");
    expect(mixed.coverageNote).toMatch(/^Mixed coverage, so the answer as a whole is not live/);
    expect(mixed.coverageNote).toContain("TRAM");
    const all = await ctx.coverages([op("Rodalies", "live"), op("FGC", "live")]);
    expect(all).toMatchObject({ coverage: "live", coverageReason: null });
  });
  it("is no-data only when no operator has data; scheduled + no-data is scheduled-only without the partial-live reason", async () => {
    expect(await ctx.coverages([op("TMB", "no-data"), op("TRAM", "no-data")])).toMatchObject({ coverage: "no-data", coverageReason: null });
    expect(await ctx.coverages([])).toMatchObject({ coverage: "no-data" });
    expect(await ctx.coverages([op("TMB", "scheduled-only"), op("TRAM", "no-data")])).toMatchObject({ coverage: "scheduled-only", coverageReason: null });
  });
  it("a single operator that is only partly live (some rows live) gives the answer the partial-live reason too", async () => {
    const one = await ctx.coverages([op("TMB", "scheduled-only", "partial-live")]);
    expect(one).toMatchObject({ coverage: "scheduled-only", coverageReason: "partial-live" });
    expect(one.coverageNote).toContain("TMB (partly live — see each row's status)");
  });
});
