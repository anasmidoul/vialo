/**
 * AMB's real-time data is not republished as observations (docs/data-licensing.md §5): the public
 * coverage baseline states AMB's results as outcomes, with no counts, rates or feed times. This guards
 * against a re-measure (scripts/measure-coverage.ts) writing them back.
 */
import { describe, expect, it } from "vitest";
import { describeBaseline } from "../../src/realtime/baseline.js";
import { catalonia } from "../../src/regions/catalonia.js";

const amb = catalonia.realtimeCoverageBaseline!.operators.find((o) => o.operatorId === "amb")!;
const ambText = () => [...amb.notes, ...(amb.verification?.sources ?? []).flatMap((s) => [s.sample, s.observed])].join("\n");

describe("AMB's public coverage baseline gives outcomes, not observations", () => {
  it("is trip-level verified, with every count empty", () => {
    expect(amb.status).toBe("verified-trip-level");
    for (const c of [amb.trips, amb.stops, amb.alertInformedEntities]) expect(c).toEqual({ resolved: 0, total: 0, rate: null });
    expect(amb.stopTimeUpdates).toEqual({ matched: 0, total: 0, rate: null });
    expect(amb.liveShareOfRunningService).toEqual({ withUpdate: 0, running: 0, rate: null });
    expect(amb.liveShareByRouteType).toBeUndefined();
  });

  it("its text carries no ratio, percentage, feed time or AMB id", () => {
    const text = ambText();
    expect(text).not.toMatch(/\d+\/\d+/);
    expect(text).not.toMatch(/\d+(\.\d+)?\s?%/);
    expect(text).not.toMatch(/\d\d:\d\d(:\d\d)?/);
    expect(text).not.toMatch(/AMB_\d/);
  });

  it("coverage_report describes it as verified, without rates", () => {
    const d = describeBaseline(amb);
    expect(d).toMatch(/^Verified against real responses on 2026-12-12 \(trip-level; outcomes only/);
    expect(d).not.toMatch(/\d+\/\d+|\d%/);
  });
});
